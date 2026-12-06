import {type RefObject, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {useProtectedInvoke} from '../access';
import {captureUiError, LocalUiError, type UiErrorCause} from '../i18n/localError';
import type {AttachRequest} from './attach';
import type {FrameMetadata} from './cdp';
import type {InputMessage} from './input';
import {decodeRelayMessage, type BrowserCapabilities, type LoadFailure, type RelayMessage} from './relayMessage';
import {type Blocked, type Navigation, type PageDialog, type View} from './model';
import {isHostBrowserDataSaver,onHostBrowserDataSaver} from '../hostBrowserConfirmation';

export type HostBrowserPhase = 'connecting' | 'awaitingApproval' | 'running' | 'paused' | 'closed' | 'failed';
export type HostBrowserPage = {title: string; url: string};
/** The page that was asked for and did not load, and why; its address is untrusted text. */
export type HostBrowserLoadError = {reason: LoadFailure; url: string};
/** What a decoded frame needs: pixels to draw and a way to release them. */
export type Decoded = CanvasImageSource & {width: number; height: number; close?: () => void};
export type Decode = (jpeg: Uint8Array) => Promise<Decoded>;
/** `paused` is what the view wants; `applied` is whether the relay last confirmed running (true) or paused (false). */
type BrowserState = {id: string; paused: boolean; applied: boolean; booting: boolean; pending: number; inflight?: string; resuming: boolean; writes: Promise<unknown>; fail: (failure: unknown) => void};
const VISIBILITY_LIMIT_MS = 3000;

const decodeJpeg: Decode = jpeg => createImageBitmap(new Blob([jpeg as BlobPart], {type: 'image/jpeg'}));
const clamp = (value: number) => Math.min(2048, Math.max(100, Math.round(value) || 0));

/** The page's size in CSS pixels is the stage's, within the relay's bounds (100 to 2048); scale 1 keeps frames small. */
export function viewportOf(stage: {clientWidth: number; clientHeight: number} | null) {
  return {width: clamp(stage?.clientWidth || 390), height: clamp(stage?.clientHeight || 700), scale: 1};
}

/**
 * Runs one host browser for the session while `run` is above zero: starts it, pulls its messages one at a time,
 * draws each frame on `canvas` and acknowledges it once it is drawn. While `visible` is false it pauses the relay
 * and neither draws nor acknowledges a frame that was already on its way. Leaving stops the browser. With `attach`
 * the relay uses the browser the user already runs instead of starting one, and the phase is `awaitingApproval`
 * until the user decides on the host's screen. Changing `attach` takes effect at the next start.
 */
export function useHostBrowser({sessionId, canvas, stage, visible, attach, decode = decodeJpeg, initialUrl}: {
  sessionId: string; canvas: RefObject<HTMLCanvasElement | null>; stage: RefObject<HTMLElement | null>; visible: boolean; attach?: AttachRequest; decode?: Decode;
  /** The first page; without one the browser starts on `about:blank`. A start after a failure or a stop uses the newest. */
  initialUrl?: string;
}) {
  const attaching = useRef(attach);attaching.current = attach;
  const invoke = useProtectedInvoke();
  const dataSaver=useSyncExternalStore(onHostBrowserDataSaver,isHostBrowserDataSaver,isHostBrowserDataSaver);
  const saver=useRef(dataSaver);saver.current=dataSaver;
  const [quality,setQuality]=useState<Extract<RelayMessage,{kind:'quality'}>>();
  const [idleReleased,setIdleReleased]=useState(false);
  const [run, setRun] = useState(1);
  const [phase, setPhase] = useState<HostBrowserPhase>('connecting');
  const [page, setPage] = useState<HostBrowserPage>();
  const [capabilities, setCapabilities] = useState<BrowserCapabilities>();
  const [view, setView] = useState<View>();
  const [dialog, setDialog] = useState<PageDialog | null>(null);
  const [blocked, setBlocked] = useState<Blocked[]>([]);
  const [drawn, setDrawn] = useState(false);
  const [loadError, setLoadError] = useState<HostBrowserLoadError>();
  const firstUrl = useRef(initialUrl);firstUrl.current = initialUrl;
  const retryUrl = useRef<string | undefined>(undefined);
  const [ended, setEnded] = useState<{reason: string; detail?: string} | {error: UiErrorCause}>();
  const shown = useRef(visible);
  const current = useRef<BrowserState | undefined>(undefined);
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
  /**
   * Writes to one browser in order. A pause or resume that the view no longer wants, or that the relay already has, is
   * dropped. A `strict` one is bounded, and a failure ends the browser instead of leaving it in an unknown state.
   */
  const queue = (browser: BrowserState, command: string, extra?: Record<string, unknown>, strict = false) => {
    const visibility = command === 'host_browser_pause' || command === 'host_browser_resume';
    const visible = command === 'host_browser_resume';
    browser.pending++;
    browser.writes=browser.writes.then(async()=>{
      if (current.current!==browser || (visibility && (browser.paused===visible || browser.applied===visible))) return;
      let timer:ReturnType<typeof setTimeout> | undefined;
      browser.inflight=command;browser.resuming=strict && visible;
      try {
        const sent=invoke(command,{sessionId,browserId:browser.id,...extra});
        await (strict ? Promise.race([sent,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('Host browser visibility change timed out')),VISIBILITY_LIMIT_MS);})]) : sent);
        if (visibility) browser.applied=visible;
      } finally { clearTimeout(timer);browser.inflight=undefined;browser.resuming=false; }
    }).catch(browser.fail).finally(()=>{browser.pending--;});
    return browser.writes;
  };
  const failBrowser = (id: string, failure: unknown) => { const browser = current.current; if (browser?.id === id) browser.fail(failure); };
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
    if (!browser || browser.booting || browser.paused === !visible) return;
    browser.paused = !visible;
    // A resume that is still unanswered cannot be undone safely: end the browser rather than guess where the relay is.
    if (!visible && browser.resuming) { browser.fail(new Error('Host browser resume was interrupted')); return; }
    // Hiding does not wait behind a stalled write, unless that write is already a pause.
    if (!visible && browser.pending && browser.inflight !== 'host_browser_pause') void tell('host_browser_pause',browser.id);
    void queue(browser,visible ? 'host_browser_resume' : 'host_browser_pause',undefined,true);
  }, [visible]);

  useEffect(() => {
    const browser=current.current;
    if (!browser || browser.booting) return;
    void queue(browser,'host_browser_quality',{dataSaver});
  }, [dataSaver]);

  useEffect(() => {
    setPage(undefined);
    setQuality(undefined);
    setCapabilities(undefined);
    setView(undefined); setDialog(null); setBlocked([]);
    setDrawn(false);
    setLoadError(undefined);
    setEnded(undefined);
    if (run === 0) { setIdleReleased(false); setPhase('closed'); setEnded({reason: 'Stopped'}); return; }
    setPhase('connecting');
    let cancelled = false;
    const abort=new AbortController();
    let token: string | undefined;
    let owned: BrowserState | undefined;
    const stop = () => { const id = token; token = undefined; if(current.current===owned)current.current=undefined; if (id) void tell('host_browser_stop', id); };
    void (async () => {
      try {
        const url = retryUrl.current ?? firstUrl.current;
        retryUrl.current = undefined;
        const id = await invoke<string>('host_browser_start', {sessionId, viewport: viewportOf(stage.current), ...url ? {url} : {}, ...attaching.current && {attach: attaching.current}});
        token = id;
        if (cancelled) return;
        const browser={id, paused: !isShown(), applied: true, booting: saver.current, pending: 0, resuming: false, writes: Promise.resolve() as Promise<unknown>, fail:(failure:unknown)=>{
          if(!cancelled && current.current===browser){cancelled=true;controlGeneration.current++;enabling.current=undefined;stop();setPhase('failed');setEnded({error:captureUiError(failure)});}
        }};
        owned=browser;current.current = browser;
        let bootstrap: 'pause' | 'quality' | undefined = browser.booting ? 'pause' : undefined;
        const deadline=performance.now()+150000;
        const withinDeadline=<T,>(promise:Promise<T>):Promise<T>=>{
          let timer:ReturnType<typeof setTimeout> | undefined;
          let onAbort:()=>void=()=>{};
          return Promise.race([promise,new Promise<never>((_,reject)=>{
            onAbort=()=>reject(new Error('Browser stopped'));
            if(abort.signal.aborted)onAbort();else abort.signal.addEventListener('abort',onAbort,{once:true});
            timer=setTimeout(()=>reject(new LocalUiError('hostBrowserQualityUnavailable')),Math.max(1,deadline-performance.now()));
          })]).finally(()=>{clearTimeout(timer);abort.signal.removeEventListener('abort',onAbort);});
        };
        if (bootstrap) { browser.paused=true; await withinDeadline(invoke('host_browser_pause', {sessionId,browserId:id})); browser.applied=false; }
        else if (!isShown()) void queue(browser,'host_browser_pause',undefined,true);
        while (!cancelled) {
          const pull=invoke<ArrayBuffer>('host_browser_next', {sessionId, browserId: id});
          const answer=bootstrap ? await withinDeadline(pull) : await pull;
          const message = decodeRelayMessage(answer);
          if (cancelled) break;
          if (bootstrap === 'pause' && message.kind === 'state' && message.run === 'paused') {
            bootstrap='quality';
            if(cancelled)break;
            await withinDeadline(invoke('host_browser_quality',{sessionId,browserId:id,dataSaver:true}));
          } else if (bootstrap === 'quality' && message.kind === 'quality' && message.rung === 'minimal' && message.pinned) {
            let applied=true;
            while (!cancelled && saver.current!==applied) {
              applied=saver.current;
              await withinDeadline(invoke('host_browser_quality',{sessionId,browserId:id,dataSaver:applied}));
            }
            if (cancelled) break;
            bootstrap=undefined;browser.booting=false;
            if (isShown()) { browser.paused=false; await withinDeadline(queue(browser,'host_browser_resume')); }
          } else if (bootstrap && message.kind === 'refused') throw new LocalUiError('hostBrowserQualityUnavailable');
          if (cancelled) break;
          if (message.kind === 'state') { if (message.capabilities) setCapabilities(message.capabilities); if (!bootstrap || message.run === 'awaitingApproval') setPhase(message.run); }
          else if (message.kind === 'quality') setQuality(message);
          else if (message.kind === 'page') setPage({title: message.title, url: message.url});
          else if (message.kind === 'tabs') setView(message.view);
          else if (message.kind === 'dialog') setDialog(message.dialog);
          else if (message.kind === 'dialogClosed') setDialog(null);
          else if (message.kind === 'notice') setBlocked(previous => previous.includes(message.notice) ? previous : [...previous, message.notice]);
          else if (message.kind === 'loadFailed') setLoadError({reason: message.reason, url: message.url});
          else if (message.kind === 'loaded') setLoadError(undefined);
          else if (message.kind === 'closed') { setIdleReleased(message.reason === 'IdleReleased'); setPhase('closed'); setEnded({reason: message.reason, ...message.detail === undefined ? {} : {detail: message.detail}}); break; }
          else if (message.kind === 'frame' && !bootstrap && isShown()) {
            const started = performance.now();
            const bitmap = await decoder.current(message.jpeg).catch(() => { throw new LocalUiError('hostBrowserInvalidMessage'); });
            // A frame decoded after the view was hidden is dropped without an acknowledgement: resuming forgets it.
            if (cancelled || !isShown() || !canvas.current) { bitmap.close?.(); continue; }
            if (canvas.current.width !== bitmap.width || canvas.current.height !== bitmap.height) { canvas.current.width = bitmap.width; canvas.current.height = bitmap.height; }
            canvas.current.getContext('2d')?.drawImage(bitmap, 0, 0);
            bitmap.close?.();
            setIdleReleased(false);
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
    return () => { cancelled = true; abort.abort(); stop(); };
  }, [sessionId, run]);

  useEffect(() => {
    // An attach is never restarted by itself: each one raises a dialog on the host's screen.
    if (visible && ended && 'reason' in ended && ended.reason === 'IdleReleased' && !attaching.current) setRun(before=>before+1);
  }, [visible, ended]);

  const navigate = async (action: Record<string, unknown>) => {
    const browser = current.current;
    if (!browser) throw new Error('Host browser is not connected');
    // The relay reports a load failure only for a page it was told to load, so a move to other history ends it here.
    if (['back', 'forward', 'activateTab', 'closeTab', 'newTab'].includes(String(action.type))) setLoadError(undefined);
    await invoke('host_browser_navigate', {sessionId, browserId: browser.id, action});
  };
  const navigation: Navigation = {
    navigate: url => navigate({type:'navigate', url}), back: () => navigate({type:'back'}), forward: () => navigate({type:'forward'}),
    reload: () => navigate({type:'reload'}), stop: () => navigate({type:'stop'}), activate: id => navigate({type:'activateTab', id}),
    newTab: () => navigate({type:'newTab'}), closeTab: id => navigate({type:'closeTab', id}),
    answer: (accept, text) => navigate({type:'answerDialog', accept, ...(text === undefined ? {} : {text})}),
  };
  // The relay's `running` is a promise of frames: the view is live once the first one is on the canvas.
  // An attached browser is never connected again from here, by Try again, a link or a failed navigation: each connection raises a dialog on the host's screen. It loads the address in the browser that is attached, or nothing when none is.
  const retry = (url?: string) => {
    if (attaching.current) { if (url && current.current) void navigation.navigate(url).catch(() => {}); return; }
    retryUrl.current = url; setRun(before => before + 1);
  };
  // A page asked for while a browser runs is loaded in it, keeping its tabs and history; with none running, one starts on it.
  const load = (url: string) => { if (current.current) void navigation.navigate(url).catch(() => !attaching.current && retry(url)); else retry(url); };
  return {loadError, retry, load, quality, idleReleased, capabilities, frame: () => frame.current, send, control, phase: phase === 'running' && !drawn ? 'connecting' as const : phase, drawn, page, view, dialog, blocked, navigation, dismiss: (kind: Blocked) => setBlocked(previous => previous.filter(item => item !== kind)), ended, stop: () => setRun(0), restart: () => setRun(before => before + 1)};
}
