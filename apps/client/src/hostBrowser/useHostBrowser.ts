import {type RefObject, useEffect, useRef, useState} from 'react';
import {useProtectedInvoke} from '../access';
import {captureUiError, LocalUiError, type UiErrorCause} from '../i18n/localError';
import type {FrameMetadata} from './cdp';
import type {InputMessage} from './input';
import {decodeRelayMessage, type BrowserCapabilities} from './relayMessage';

export type HostBrowserPhase = 'connecting' | 'running' | 'paused' | 'closed' | 'failed';
export type HostBrowserPage = {title: string; url: string};
/** What a decoded frame needs: pixels to draw and a way to release them. */
export type Decoded = CanvasImageSource & {width: number; height: number; close?: () => void};
export type Decode = (jpeg: Uint8Array) => Promise<Decoded>;

const decodeJpeg: Decode = jpeg => createImageBitmap(new Blob([jpeg as BlobPart], {type: 'image/jpeg'}));
const clamp = (value: number) => Math.min(2048, Math.max(100, Math.round(value) || 0));

/** The page's size in CSS pixels is the stage's, within the relay's bounds (100 to 2048); scale 1 keeps frames small. */
export function viewportOf(stage: {clientWidth: number; clientHeight: number} | null) {
  return {width: clamp(stage?.clientWidth || 390), height: clamp(stage?.clientHeight || 700), scale: 1};
}

/**
 * Runs one host browser for the session while `run` is above zero: starts it, pulls its messages one at a time,
 * draws each frame on `canvas` and acknowledges it once it is drawn. While `visible` is false it pauses the relay
 * and neither draws nor acknowledges a frame that was already on its way. Leaving stops the browser.
 */
export function useHostBrowser({sessionId, canvas, stage, visible, decode = decodeJpeg}: {
  sessionId: string; canvas: RefObject<HTMLCanvasElement | null>; stage: RefObject<HTMLElement | null>; visible: boolean; decode?: Decode;
}) {
  const invoke = useProtectedInvoke();
  const [run, setRun] = useState(1);
  const [phase, setPhase] = useState<HostBrowserPhase>('connecting');
  const [page, setPage] = useState<HostBrowserPage>();
  const [capabilities, setCapabilities] = useState<BrowserCapabilities>();
  const [drawn, setDrawn] = useState(false);
  const [ended, setEnded] = useState<{reason: string; detail?: string} | {error: UiErrorCause}>();
  const shown = useRef(visible);
  const current = useRef<{id: string; paused: boolean; visibility: Promise<void>; appliedVisible: boolean; inFlightVisible?: boolean} | undefined>(undefined);
  const controlGeneration = useRef(0);
  const enabling = useRef<Promise<void> | undefined>(undefined);
  // What the relay said about the frame on screen: the page's size in CSS pixels and where it is scrolled.
  const frame = useRef<FrameMetadata>({deviceWidth: 1, deviceHeight: 1, offsetTop: 0, timestamp: 0});
  const decoder = useRef(decode);
  decoder.current = decode;

  // A frame is judged by the document's own word as well as by the last render: the event that hides it comes first.
  const isShown = () => shown.current && document.visibilityState !== 'hidden';
  const tell = (command: string, id: string, extra?: Record<string, unknown>) =>
    invoke(command, {sessionId, browserId: id, ...extra}).catch(() => {});
  const failBrowser = (id: string, failure: unknown) => {
    if (current.current?.id !== id) return;
    current.current = undefined;
    controlGeneration.current++;
    void tell('host_browser_stop', id);
    setPhase('failed');
    setEnded({error: captureUiError(failure)});
  };
  const changeVisibility = (browser: NonNullable<typeof current.current>, visible: boolean) => {
    if (!visible && browser.inFlightVisible === true) {
      failBrowser(browser.id, new Error('Host browser resume was interrupted'));
      return;
    }
    browser.visibility = browser.visibility.then(async () => {
      if (current.current !== browser || browser.paused === visible || browser.appliedVisible === visible) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      browser.inFlightVisible = visible;
      try {
        await Promise.race([
          invoke(visible ? 'host_browser_resume' : 'host_browser_pause', {sessionId, browserId: browser.id}),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Host browser visibility change timed out')), 3000); }),
        ]);
        browser.appliedVisible = visible;
      } finally { clearTimeout(timer); browser.inFlightVisible = undefined; }
    }).catch(failure => failBrowser(browser.id, failure));
  };
  /** Control and input go to the browser that is running; the relay itself refuses input while Control is off. */
  const control = (on: boolean) => {
    const id = current.current?.id;
    if (!id) return;
    const generation = ++controlGeneration.current;
    const pending = invoke('host_browser_control', {sessionId, browserId: id, on, generation}).then(() => {}, failure => {
      if (controlGeneration.current === generation) failBrowser(id, failure);
    });
    enabling.current = on ? pending : undefined;
    void pending.then(() => { if (enabling.current === pending) enabling.current = undefined; });
  };
  const send = (input: InputMessage) => {
    const id = current.current?.id;
    if (!id) return;
    const generation = controlGeneration.current;
    const deliver = () => {
      if (current.current?.id === id && controlGeneration.current === generation) {
        void invoke('host_browser_input', {sessionId, browserId: id, input, generation}).catch(failure => {
          if (controlGeneration.current === generation) failBrowser(id, failure);
        });
      }
    };
    if (enabling.current) void enabling.current.then(deliver); else deliver();
  };
  useEffect(() => {
    shown.current = visible;
    const browser = current.current;
    if (!browser || browser.paused === !visible) return;
    browser.paused = !visible;
    changeVisibility(browser, visible);
  }, [visible]);

  useEffect(() => {
    setPage(undefined);
    setCapabilities(undefined);
    setDrawn(false);
    setEnded(undefined);
    if (run === 0) { setPhase('closed'); setEnded({reason: 'Stopped'}); return; }
    setPhase('connecting');
    let cancelled = false;
    let token: string | undefined;
    const stop = () => { const id = token; token = undefined; if (current.current?.id === id) current.current = undefined; if (id) void tell('host_browser_stop', id); };
    void (async () => {
      try {
        const id = await invoke<string>('host_browser_start', {sessionId, viewport: viewportOf(stage.current)});
        token = id;
        if (cancelled) return;
        const browser = {id, paused: !isShown(), visibility: Promise.resolve(), appliedVisible: true};
        current.current = browser;
        if (!isShown()) changeVisibility(browser, false);
        while (!cancelled) {
          const message = decodeRelayMessage(await invoke<ArrayBuffer>('host_browser_next', {sessionId, browserId: id}));
          if (cancelled || current.current?.id !== id) break;
          if (message.kind === 'state') { setPhase(message.run); if (message.capabilities) setCapabilities(message.capabilities); }
          else if (message.kind === 'page') setPage({title: message.title, url: message.url});
          else if (message.kind === 'closed') { setPhase('closed'); setEnded({reason: message.reason, ...message.detail === undefined ? {} : {detail: message.detail}}); break; }
          else if (message.kind === 'frame' && isShown()) {
            const started = performance.now();
            const bitmap = await decoder.current(message.jpeg).catch(() => { throw new LocalUiError('hostBrowserInvalidMessage'); });
            // A frame decoded after the view was hidden is dropped without an acknowledgement: resuming forgets it.
            if (cancelled || !isShown() || !canvas.current) { bitmap.close?.(); continue; }
            if (canvas.current.width !== bitmap.width || canvas.current.height !== bitmap.height) { canvas.current.width = bitmap.width; canvas.current.height = bitmap.height; }
            canvas.current.getContext('2d')?.drawImage(bitmap, 0, 0);
            bitmap.close?.();
            frame.current = {deviceWidth: message.width, deviceHeight: message.height, offsetTop: 0, timestamp: message.timestampMs, scrollOffsetY: message.scrollY};
            setDrawn(true);
            void tell('host_browser_ack', id, {sequence: message.sequence, decodeMs: Math.round(performance.now() - started)});
          }
        }
      } catch (failure) {
        if (!cancelled && current.current?.id === token) { setPhase('failed'); setEnded({error: captureUiError(failure)}); }
      } finally {
        stop();
      }
    })();
    return () => { cancelled = true; stop(); };
  }, [sessionId, run]);

  // The relay's `running` is a promise of frames: the view is live once the first one is on the canvas.
  return {phase: phase === 'running' && !drawn ? 'connecting' as const : phase, drawn, page, capabilities, ended, frame: () => frame.current, send, control, stop: () => setRun(0), restart: () => setRun(before => before + 1)};
}
