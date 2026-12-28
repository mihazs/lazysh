//! A real Direct3D 12 device removal (#1332): `ID3D12Device5::RemoveDevice` takes the path a driver
//! reset takes, on WARP as on hardware. The renderer draws on a window, as in the app: an offscreen
//! target never presents, and a removed device's fences read as complete. One test, because the
//! removal is process-wide.
#![cfg(windows)]

mod common;

use common::*;
use lazysh_terminal_renderer_wgpu::{Policy, Target, WgpuRenderer, Window};
use lazysh_terminal_runtime::{Appearance, RenderError, TerminalRenderer, TerminalRuntime};
use std::num::NonZeroIsize;
use wgpu::rwh::{RawDisplayHandle, RawWindowHandle, Win32WindowHandle, WindowsDisplayHandle};
use windows::core::{w, Interface};
use windows::Win32::Graphics::{
    Direct3D::D3D_FEATURE_LEVEL_11_0,
    Direct3D12::{D3D12CreateDevice, ID3D12Device, ID3D12Device5},
    Dxgi::{CreateDXGIFactory1, IDXGIFactory1},
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, WINDOW_EX_STYLE, WS_POPUP, WS_VISIBLE,
};

/// A renderer on a visible window of its own, which lives until the test process ends.
fn pane(cols: u16, rows: u16) -> Pair {
    let (width, height) = surface(cols, rows, &Appearance::default());
    // SAFETY: a plain popup of the system's STATIC class, never destroyed.
    let hwnd = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            w!("STATIC"),
            None,
            WS_POPUP | WS_VISIBLE,
            0,
            0,
            width as i32,
            height as i32,
            None,
            None,
            None,
            None,
        )
    }
    .unwrap();
    let handle = Win32WindowHandle::new(NonZeroIsize::new(hwnd.0 as isize).unwrap());
    // SAFETY: the window outlives every renderer of this process.
    let window = unsafe {
        Window::new(
            RawDisplayHandle::Windows(WindowsDisplayHandle::new()),
            RawWindowHandle::Win32(handle),
        )
    };
    let target = Target::on_window(window, width, height)
        .with_policy(Policy::for_platform().with_software());
    let gpu = WgpuRenderer::create(target, Appearance::default()).expect("a window adapter");
    Pair::with(gpu, cols, rows)
}

/// Direct3D 12 has one device per adapter per process, so asking for the renderer's adapter again
/// returns the renderers' own device. The reference is dropped before this returns.
fn remove_device(wanted: &str) {
    // SAFETY: plain DXGI and Direct3D 12 calls on interfaces this function owns.
    unsafe {
        let factory: IDXGIFactory1 = CreateDXGIFactory1().unwrap();
        // A hosted runner lists the Basic Render Driver more than once, each with a device of
        // its own: remove them all.
        let mut removed = 0;
        for adapter in (0..).map_while(|i| factory.EnumAdapters1(i).ok()) {
            let desc = adapter.GetDesc1().unwrap();
            let end = desc.Description.iter().position(|&c| c == 0).unwrap();
            let name = String::from_utf16_lossy(&desc.Description[..end]);
            if name != wanted {
                continue;
            }
            let mut device: Option<ID3D12Device> = None;
            D3D12CreateDevice(&adapter, D3D_FEATURE_LEVEL_11_0, &mut device).unwrap();
            let device: ID3D12Device5 = device.unwrap().cast().unwrap();
            device.RemoveDevice();
            assert!(device.GetDeviceRemovedReason().is_err());
            removed += 1;
        }
        assert!(removed > 0, "DXGI does not list the renderer's adapter");
    }
}

/// Keep showing output, as a busy session does, until the renderer reports the removal.
fn expect_loss(pair: &mut Pair, rt: &mut TerminalRuntime) {
    for i in 0..300 {
        support::feed(rt, format!("\rline {i}").as_bytes());
        let applied = match rt.take_frame().unwrap() {
            Some(frame) => pair.gpu.apply(&frame),
            None => Ok(()),
        };
        let shown = applied
            .and_then(|()| pair.gpu.draw())
            .and_then(|_| pair.gpu.present());
        if let Err(error) = shown {
            eprintln!("loss reported at step {i}");
            assert_eq!(error, RenderError::DeviceLost);
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
    panic!("a removed device was never reported as lost");
}

/// The device goes while output arrives, and the renderer is told, resumes and shows the core again.
fn remove_and_recover(pair: &mut Pair, rt: &mut TerminalRuntime, what: &str) {
    remove_device(&pair.gpu.adapter().unwrap().name.clone());
    expect_loss(pair, rt);
    pair.gpu.resume().expect(what);
    pair.show_snapshot(rt);
    pair.assert_same(what);
}

#[test]
fn a_removed_direct3d_12_device_is_reported_and_recovered_from() {
    let mut rt = runtime(20, 3, b"before the removal");
    let mut visible = pane(20, 3);
    visible.show(&rt.snapshot().unwrap());
    visible.assert_same("before the removal");
    remove_and_recover(&mut visible, &mut rt, "after the removal");

    // A second pane whose surface is hidden still holds the removed device.
    let mut hidden = pane(20, 3);
    hidden.show(&rt.snapshot().unwrap());
    hidden.gpu.suspend();
    remove_device(&visible.gpu.adapter().unwrap().name.clone());
    expect_loss(&mut visible, &mut rt);
    assert!(
        visible.gpu.resume().is_err(),
        "the hidden pane holds the removed device"
    );
    // What the host tells every other pane to do then.
    hidden.gpu.release_lost();
    visible.gpu.resume().unwrap();
    visible.show_snapshot(&mut rt);
    visible.assert_same("the visible pane beside a hidden one");
    hidden.gpu.resume().unwrap();
    hidden.show_snapshot(&mut rt);
    hidden.assert_same("the hidden pane once shown again");
}
