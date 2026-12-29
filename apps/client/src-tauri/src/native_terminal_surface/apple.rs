use super::desktop::{display, drawing, on_main, Pane, PANES, TURN};
#[cfg(target_os = "ios")]
use super::ios::{self, View};
use super::{panes::look, Anchor, SurfaceState};
use crate::native_renderer::{policy, Host};
use lazysh_terminal_renderer_wgpu::{Target, Window};
use objc2::rc::Retained;
#[cfg(target_os = "macos")]
use objc2::MainThreadOnly;
#[cfg(target_os = "macos")]
use objc2_app_kit::{NSView as View, NSWindowOrderingMode};
use objc2_foundation::{MainThreadMarker, NSPoint, NSRect, NSSize};
use objc2_quartz_core::CAMetalLayer;
use std::{cell::RefCell, ptr::NonNull};
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

thread_local! {
    /// The new pane whose renderer is still starting: [`place`] moves it to `PANES` when the renderer answers.
    static STARTING: RefCell<Option<Pane>> = const { RefCell::new(None) };
}

/// What the UI thread hands back: the surface as it is, or the outcome to wait for off the UI thread.
type Placement = (SurfaceState, Option<oneshot::Receiver<Result<(), String>>>);

pub(super) const DISPLAY_UNAVAILABLE: &str = "The native terminal web view is unavailable";

#[cfg(target_os = "ios")]
pub(super) fn install_ios(app: &tauri::App, window: &tauri::WebviewWindow) -> Result<(), String> {
    window
        .with_webview(|web| {
            // SAFETY: Tauri supplies a live WKWebView on the UIKit main thread.
            if let Some(view) = unsafe { web.inner().cast::<View>().as_ref() } {
                view.setOpaque(false);
            }
        })
        .map_err(|error| error.to_string())?;
    ios::watch_activity(|active| {
        PANES.with_borrow(|panes| {
            for pane in panes.values() {
                pane.set_active(active);
            }
        })
    });
    ios::watch_voice_over(app.handle().clone());
    Ok(())
}

pub(super) struct Surface {
    view: Retained<View>,
    layer: Retained<CAMetalLayer>,
}

impl Drop for Surface {
    fn drop(&mut self) {
        self.view.removeFromSuperview();
    }
}

fn webview_rect(anchor: Anchor, bounds: NSRect, flipped: bool, scale: f64) -> NSRect {
    let points = anchor.dpr / scale;
    let y = if flipped {
        bounds.origin.y + anchor.y * points
    } else {
        bounds.origin.y + bounds.size.height - (anchor.y + anchor.height) * points
    };
    NSRect::new(
        NSPoint::new(bounds.origin.x + anchor.x * points, y),
        NSSize::new(anchor.width * points, anchor.height * points),
    )
}

fn place_in_webview(
    web: &View,
    session: String,
    anchor: Anchor,
    background: u32,
) -> Result<Placement, String> {
    display()?;
    let mtm = MainThreadMarker::new().ok_or("Apple views require the main thread")?;
    if crate::screen_reader::apple_voice_over_active() {
        // The client matches this text to tell it from a broken engine (`terminalBackends.ts`).
        return Err("VoiceOver requires the accessible terminal backend".into());
    }
    #[cfg(target_os = "ios")]
    if !ios::active(mtm) {
        let state =
            PANES.with_borrow(|panes| panes.get(&session).map(Pane::state).unwrap_or_default());
        return Ok((state, None));
    }
    #[cfg(target_os = "macos")]
    let (parent, scale, flipped, viewport) = {
        // SAFETY: The main-thread WebView callback keeps its view hierarchy alive.
        let parent = unsafe { web.superview() }.ok_or("The web view has no parent")?;
        let scale = parent
            .window()
            .ok_or("The web view has no window")?
            .backingScaleFactor();
        // macOS lays out the CSS viewport below the title bar.
        (parent, scale, web.isFlipped(), web.safeAreaRect())
    };
    #[cfg(target_os = "ios")]
    let (parent, scale, flipped, viewport) = {
        let (parent, scale, flipped) = ios::geometry(web)?;
        (parent, scale, flipped, web.bounds())
    };
    let frame = web.convertRect_toView(
        webview_rect(anchor, viewport, flipped, scale),
        Some(&parent),
    );
    let width = (anchor.width * anchor.dpr).round().max(1.0) as u32;
    let height = (anchor.height * anchor.dpr).round().max(1.0) as u32;
    let wanted = look(&session, anchor.dpr as f32, background);
    PANES.with_borrow_mut(|panes| {
        if let Some(pane) = panes.get_mut(&session) {
            pane.surface.view.setFrame(frame);
            pane.surface.layer.setContentsScale(scale);
            #[cfg(target_os = "ios")]
            ios::resize_layer(&pane.surface.view, &pane.surface.layer);
            let state = pane.update(width, height, wanted, anchor, background)?;
            return Ok((state, None));
        }

        let (core, inbox) = drawing(&session)?;
        let layer = CAMetalLayer::new();
        layer.setOpaque(true);
        layer.setContentsScale(scale);
        #[cfg(target_os = "macos")]
        let view = {
            let view = View::initWithFrame(View::alloc(mtm), frame);
            view.setLayer(Some(&layer));
            view.setWantsLayer(true);
            parent.addSubview_positioned_relativeTo(&view, NSWindowOrderingMode::Below, Some(web));
            view
        };
        #[cfg(target_os = "ios")]
        let view = ios::new_view(web, &parent, frame, &layer, mtm);
        let surface = Surface { view, layer };
        let pointer = NonNull::from(&*surface.layer).cast();
        // SAFETY: Pane keeps the layer alive until its renderer worker is joined.
        let window = unsafe { Window::metal_layer(pointer) };
        let target = Target::on_window(window, width, height).with_policy(policy());
        let (answer, started) = oneshot::channel();
        let renderer = Host::start(core, inbox, target, 1, wanted.clone(), move |drawn| {
            let _ = answer.send(drawn);
        })?;
        let pane = Pane::new(renderer, surface, width, height, wanted, anchor, background);
        STARTING.set(Some(pane));
        Ok((SurfaceState::default(), Some(started)))
    })
}

/// Back on the UI thread with the renderer's answer: a pane it refused is dropped here, with its view.
fn finish(
    app: &AppHandle,
    session: String,
    drawn: Result<(), String>,
) -> Result<SurfaceState, String> {
    let pane = STARTING.take();
    drawn?;
    let mut pane = pane.ok_or("The terminal surface is gone")?;
    app.get_webview_window("main")
        .ok_or("The app window is gone")?;
    // The app may have left the foreground, or the page sent another look, while the renderer started.
    #[cfg(target_os = "ios")]
    if !ios::active(MainThreadMarker::new().ok_or("Apple views require the main thread")?) {
        pane.set_active(false);
    }
    pane.relook(&session)?;
    let state = pane.state();
    PANES.with_borrow_mut(|panes| panes.insert(session, pane));
    Ok(state)
}

pub(crate) async fn place(
    app: &AppHandle,
    session: String,
    anchor: Anchor,
    background: u32,
) -> Result<SurfaceState, String> {
    let _turn = TURN.lock().await;
    let window = app
        .get_webview_window("main")
        .ok_or("The app window is gone")?;
    let (answer, asked) = oneshot::channel();
    let placed = session.clone();
    window
        .with_webview(move |web| {
            // SAFETY: Tauri calls on the UI thread with a live WKWebView, a platform view subclass.
            let view = unsafe { web.inner().cast::<View>().as_ref() };
            let result = view
                .ok_or_else(|| "The native web view is gone".to_string())
                .and_then(|view| place_in_webview(view, placed, anchor, background));
            let _ = answer.send(result);
        })
        .map_err(|error| error.to_string())?;
    let (state, started) = asked.await.map_err(|error| error.to_string())??;
    let Some(started) = started else {
        return Ok(state);
    };
    // Waited for here: the device and its pipelines must not hold the UI thread (#3435).
    let drawn = started
        .await
        .unwrap_or_else(|_| Err("The terminal renderer stopped".into()));
    let handle = app.clone();
    on_main(app, move || finish(&handle, session, drawn)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn css_anchor_respects_backing_scale_zoom_and_flipped_coordinates() {
        let bounds = NSRect::new(NSPoint::new(10.0, 20.0), NSSize::new(400.0, 300.0));
        let anchor = Anchor {
            x: 20.0,
            y: 30.0,
            width: 100.0,
            height: 80.0,
            dpr: 2.0,
        };
        let flipped = webview_rect(anchor, bounds, true, 2.0);
        assert_eq!(
            flipped,
            NSRect::new(NSPoint::new(30.0, 50.0), NSSize::new(100.0, 80.0))
        );
        let unflipped = webview_rect(Anchor { dpr: 1.5, ..anchor }, bounds, false, 1.0);
        assert_eq!(
            unflipped,
            NSRect::new(NSPoint::new(40.0, 155.0), NSSize::new(150.0, 120.0))
        );
    }
}
