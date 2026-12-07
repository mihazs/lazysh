import {t, useUi, formatNumber} from './i18n/core';
import {captureUiError, LocalUiError, uiErrorText, type UiErrorCause} from './i18n/localError';
import { captureAccess, useProtectedCallback, useProtectedInvoke } from './access';
import { useEffect, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { MAX_VOICE_SECONDS, mono16k } from "./voice";
import { ModelOptions } from './VoiceModelSettingsPanel';
import { validateModels, type Model } from './voiceModels';
import { useDictationHistory } from './voiceHistory';
import VoiceHistoryPanel from './VoiceHistoryPanel';
import ToolHelp from './ToolHelp';
import type { DirectDictation } from './voiceDelivery';
import CloudVoiceSettingsPanel from './CloudVoiceSettingsPanel';
import { CLOUD_LANGUAGES, useCloudConfiguration, validateCloudQuota, type CloudSnapshot, type CloudQuota } from './cloudVoice';

type ParakeetStatus = {
  available: boolean; reason: string; installed: boolean; ready: boolean; busy: boolean;
  stage: 'idle'|'downloading'|'preparing'|'loading'|'transcribing'|'removing'|'finishing';
  requestId: string|null; received: number; total: number;
};
const PARAKEET_BYTES = 487211443;
function parakeetStatus(value: unknown): ParakeetStatus {
  const status = value as ParakeetStatus;
  if (!status || typeof status.available !== 'boolean' || typeof status.reason !== 'string' || status.reason.length > 1024
    || ['installed','ready','busy'].some(key => typeof status[key as 'installed'|'ready'|'busy'] !== 'boolean')
    || !['idle','downloading','preparing','loading','transcribing','removing','finishing'].includes(status.stage)
    || (status.requestId !== null && (typeof status.requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(status.requestId)))
    || !Number.isSafeInteger(status.received) || status.received < 0 || status.total !== PARAKEET_BYTES || status.received > status.total)
    throw new LocalUiError('voiceInvalidParakeet');
  return status;
}
type AppleCapability = {
  available: boolean;
  reason: string;
  supportedLanguages: string[];
  installedLanguages: string[];
  reservedLanguages: string[];
};
type VoiceProgress = 'voiceTranscribingCloud' | 'voiceTranscribingLocal' | 'voiceReleasingApple' | 'voiceDownloadingApple';
export default function VoicePanel({ sessionId, onDirectDictation, onBusyChange, onOpenCloudSettings, onOpenModelSettings, settingsBusy = false }: {
  sessionId?: string;
  onDirectDictation?: (request: DirectDictation) => Promise<void>;
  onBusyChange?: (busy:boolean)=>void;
  onOpenCloudSettings?: ()=>void;
  onOpenModelSettings?: ()=>void;
  settingsBusy?: boolean;
}) {
  useUi();
  const cloudConfiguration=useCloudConfiguration();
  const appleReceived = useRef(false);
  const parakeetReceived = useRef(false);
  const invoke = useProtectedInvoke();
  const guardCallback = useProtectedCallback();
  const access = useRef(captureAccess()).current;
  const [models, setModels] = useState<Model[]>([]);
  const [model, setModel] = useState("");
  const [language, setLanguage] = useState("auto");
  const [engine, setEngine] = useState<"whisper" | "apple" | "cloud" | "parakeet">("whisper");
  const [parakeet, setParakeet] = useState<ParakeetStatus>({available:false, reason:'', installed:false, ready:false, busy:false, stage:'idle', requestId:null, received:0, total:PARAKEET_BYTES});
  const [cloudSnapshotValue, setCloudSnapshotValue] = useState<{revision:number;value:CloudSnapshot}>();
  const cloudSnapshot=cloudSnapshotValue?.revision===cloudConfiguration.revision ? cloudSnapshotValue.value : undefined;
  const setCloudSnapshot=(value:CloudSnapshot|undefined)=>setCloudSnapshotValue(value?{revision:cloudConfiguration.revision,value}:undefined);
  const [cloudLanguage, setCloudLanguage] = useState('auto');
  const [cloudConfigBusy, setCloudConfigBusy] = useState(false);
  const [apple, setApple] = useState<AppleCapability>({
    available: false,
    reason: '',
    supportedLanguages: [],
    installedLanguages: [],
    reservedLanguages: [],
  });
  const [appleLanguage, setAppleLanguage] = useState("en-US");
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraftValue] = useState("");
  // Include edits already queued by the composer, not an inference-start snapshot.
  const latestDraft = useRef("");
  function setDraft(value:string) {latestDraft.current=value;setDraftValue(value);}
  const [direct, setDirect] = useState(false);
  const [autoSend, setAutoSend] = useState(false);
  const [deliveryStatus, setDeliveryStatus] = useState<'' | 'voiceQueuedEnter' | 'voiceQueuedNoEnter'>('');
  const history = useDictationHistory();
  const [errors, updateErrors] = useState<UiErrorCause[]>([]);
  function setError(error:unknown) {const cause=captureUiError(error);updateErrors(cause===''?[]:[cause]);}
  const [progress, setProgress] = useState<VoiceProgress | null>(null);
  const recorder = useRef<MediaRecorder | undefined>(undefined);
  const stream = useRef<MediaStream | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  const appleRequest = useRef("");
  const cloudRequest = useRef("");
  const parakeetRequest = useRef('');
  const parakeetState = useRef(parakeet);
  const parakeetRevision = useRef(0);
  const mounted = useRef(true);
  const working = busy || parakeet.busy;
  useEffect(()=>{onBusyChange?.(working || recording);return()=>onBusyChange?.(false);},[working,recording,onBusyChange]);
  const previousSession = useRef(sessionId);
  const canPublish = () => mounted.current && access.current();
  function applyParakeet(value: ParakeetStatus, received=false) {
    if (!canPublish()) return;
    if(received)parakeetReceived.current=true;
    parakeetState.current = value;
    setParakeet(value);
  }
  async function refreshParakeet() {
    if (!canPublish()) return;
    const revision = ++parakeetRevision.current;
    try {
      const value = await invoke<unknown>('voice_parakeet_status');
      if (canPublish() && revision === parakeetRevision.current) applyParakeet(parakeetStatus(value),true);
    } catch (e) { if (canPublish() && revision === parakeetRevision.current) throw e; }
  }
  function beginParakeet(requestId: string, stage: ParakeetStatus['stage']) {
    parakeetRevision.current++;
    parakeetRequest.current = requestId;
    setProgress(null);
    applyParakeet({...parakeetState.current, busy:true, requestId, stage, received:0});
  }
  async function cancelParakeet(requestId: string) {
    if (!canPublish()) return;
    const current = generation.current;
    parakeetRevision.current++;
    setProgress(null);
    applyParakeet({...parakeetState.current, busy:true, requestId, stage:'finishing'});
    try {
      await invoke('voice_parakeet_cancel', {requestId});
      await refreshParakeet();
    } catch (e) { if (canPublish() && current === generation.current) setError(e); }
  }
  useEffect(() => {
    if (!parakeet.busy && !parakeetRequest.current) return;
    let stopped = false;
    let poll: ReturnType<typeof setTimeout>;
    const update = async () => {
      try { await refreshParakeet(); }
      catch (e) { if (!stopped && canPublish()) setError(e); }
      if (!stopped && canPublish() && (parakeetState.current.busy || parakeetRequest.current)) poll = setTimeout(() => void update(), 1000);
    };
    poll = setTimeout(() => void update(), 1000);
    return () => { stopped = true; clearTimeout(poll); };
  }, [parakeet.busy, busy]);
  async function cancelCloud(requestId: string, current = generation.current) {
    try {
      const result = await invoke<{cancelled: boolean; cleanup: string}>('voice_cloud_cancel', { requestId });
      if (current === generation.current && result?.cleanup === 'unconfirmed')
        updateErrors(previous => [...previous,new LocalUiError('voiceCloudCleanup')]);
    } catch (e) { if (current === generation.current) setError(e); }
  }
  useEffect(() => {
    if (previousSession.current !== sessionId) { previousSession.current = sessionId; cancel(); setDirect(false); setAutoSend(false); }
  }, [sessionId]);
  useEffect(() => {
    if (cloudSnapshot) setCloudLanguage(previous => cloudSnapshot.capabilities.languages.includes(previous) ? previous
      : cloudSnapshot.capabilities.languages.includes('auto') ? 'auto' : cloudSnapshot.capabilities.languages[0]);
  }, [cloudSnapshot]);
  async function refreshApple() {
    const value = await invoke<AppleCapability>("apple_speech_capability");
    if (
      !value ||
      typeof value.available !== "boolean" ||
      typeof value.reason !== "string" ||
      value.reason.length > 1024 ||
      !Array.isArray(value.supportedLanguages) ||
      !Array.isArray(value.installedLanguages) ||
      !Array.isArray(value.reservedLanguages) ||
      value.supportedLanguages.length > 300 ||
      value.installedLanguages.length > 300 ||
      value.reservedLanguages.length > 300 ||
      [
        ...value.supportedLanguages,
        ...value.installedLanguages,
        ...value.reservedLanguages,
      ].some(
        (code) =>
          typeof code !== "string" ||
          code.length > 64 ||
          !/^[a-zA-Z0-9-]+$/.test(code),
      )
    )
      throw new LocalUiError('voiceInvalidApple');
    appleReceived.current=true;
    setApple(value);
    setAppleLanguage((previous) =>
      value.supportedLanguages.includes(previous)
        ? previous
        : value.supportedLanguages[0] || "en-US",
    );
  }
  async function refresh() {
    const value = validateModels(await invoke<Model[]>("voice_models"));
    setModels(value);
    setModel((previous) => value.some((item) => item.id === previous) ? previous : value[0]?.id || "");
  }
  // Models are managed in Settings; reread them once that page closes.
  const settingsWasBusy = useRef(settingsBusy);
  useEffect(() => {
    if (settingsWasBusy.current && !settingsBusy && canPublish()) void refresh().catch(e => setError(e));
    settingsWasBusy.current = settingsBusy;
  }, [settingsBusy]);
  function releaseMicrophone() {
    clearTimeout(timer.current);
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = undefined;
  }
  useEffect(() => {
    mounted.current = true;
    void refresh().catch((e) => { if (canPublish()) setError(e); });
    void refreshApple().catch(() => {});
    void refreshParakeet().catch(() => {});
    const hidden = () => {
      if (document.visibilityState !== "visible") cancel();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", cancel);
    return () => {
      mounted.current = false;
      generation.current++;
      const parakeetId = parakeetRequest.current || parakeetState.current.requestId;
      parakeetRequest.current = '';
      if (parakeetId) void invoke('voice_parakeet_cancel', {requestId:parakeetId}).catch(() => {});
      const cloudId = cloudRequest.current; cloudRequest.current = '';
      if (cloudId) void cancelCloud(cloudId);
      if (recorder.current?.state === "recording") recorder.current.stop();
      releaseMicrophone();
      void invoke("voice_cancel").catch(() => {});
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", cancel);
      if (appleRequest.current)
        void invoke("apple_speech_cancel", {
          requestId: appleRequest.current,
        }).catch(() => {});
    };
  }, []);
  async function parakeetAsset(remove: boolean) {
    if (!canPublish() || working || recording || !parakeet.available) return;
    const current = ++generation.current;
    const requestId = crypto.randomUUID();
    beginParakeet(requestId, remove ? 'removing' : 'downloading');
    setBusy(true); setError(''); setProgress(null);
    try {
      const events = new Channel<ParakeetStatus>();
      events.onmessage = guardCallback(event => {
        if (!canPublish() || current !== generation.current || parakeetRequest.current !== requestId || event?.requestId !== requestId) return;
        try { applyParakeet(parakeetStatus(event),true); } catch (e) { setError(e); }
      });
      await invoke(remove ? 'voice_parakeet_remove' : 'voice_parakeet_install', remove ? {requestId} : {requestId, events});
    } catch (e) { if (canPublish() && current === generation.current) setError(e); }
    finally {
      if (canPublish() && parakeetRequest.current === requestId) {
        parakeetRequest.current = ''; setBusy(false);
        await refreshParakeet().catch(e => { if (canPublish()) setError(e); });
      }
    }
  }
  async function transcribe(blob: Blob, current: number, historyCapture: ReturnType<typeof history.capture>, delivery: {direct:boolean;autoSend:boolean;claimed:boolean}) {
    if (current !== generation.current) return;
    if (!canPublish()) { releaseMicrophone(); return; }
    releaseMicrophone();
    setRecording(false);
    setBusy(true);
    setProgress(engine === 'cloud'?'voiceTranscribingCloud':'voiceTranscribingLocal');
    let context: AudioContext | undefined;
    let requestId = "";
    try {
      context = new AudioContext();
      const audio = await context.decodeAudioData(await blob.arrayBuffer());
      const samples = mono16k(
        Array.from({ length: audio.numberOfChannels }, (_, index) =>
          audio.getChannelData(index),
        ),
        audio.sampleRate,
      );
      if (current !== generation.current || !canPublish()) return;
      if (engine === "apple") {
        requestId = crypto.randomUUID();
        appleRequest.current = requestId;
      }
      let text: string;
      if (engine === 'cloud') {
        requestId = cloudRequest.current;
        if (!requestId) throw new LocalUiError('voiceCloudCancelled');
        const result = await invoke<{requestId: string; text: string; quota: CloudQuota; checkedAt: number}>('voice_cloud_transcribe', {
          requestId, sessionId, samples, language: cloudLanguage,
        });
        if (!result || result.requestId !== requestId || typeof result.text !== 'string'
          || new TextEncoder().encode(result.text).length > 16384 || !Number.isSafeInteger(result.checkedAt) || result.checkedAt < 0)
          throw new LocalUiError('voiceInvalidCloudResult');
        validateCloudQuota(result.quota);
        text = result.text;
        if (current === generation.current) setCloudSnapshotValue(previous => previous?.revision === cloudConfiguration.revision ? {...previous, value:{...previous.value, quota:result.quota, checkedAt:result.checkedAt}} : previous);
      } else if (engine === 'parakeet') {
        requestId = crypto.randomUUID();
        beginParakeet(requestId, 'transcribing');
        const result = await invoke<{requestId:string;text:string}>('voice_parakeet_transcribe', {requestId, samples});
        if (!result || result.requestId !== requestId || typeof result.text !== 'string' || new TextEncoder().encode(result.text).length > 65536)
          throw new LocalUiError('voiceInvalidParakeetResult');
        text = result.text;
      } else text =
        engine === "apple"
          ? await invoke<string>("apple_speech_transcribe", {
              samples,
              language: appleLanguage,
              requestId,
            })
          : await invoke<string>("voice_transcribe", {
              id: model,
              samples,
              language,
            });
      if (typeof text !== "string" || text.length > 65536)
        throw new LocalUiError('voiceInvalidResult');
      if (current === generation.current && canPublish()) {
        void history.add(text,historyCapture);
        if (delivery.direct) setDraft(text);
        else if (text.trim()) {
          const next=latestDraft.current?`${latestDraft.current}\n${text}`:text;
          if(next.length>65536)throw new LocalUiError('voiceComposeTooLong');
          setDraft(next);
        }
        if (delivery.direct && sessionId && onDirectDictation) {
          await onDirectDictation({sessionId,text,autoSend:delivery.autoSend,claim:()=>{
            if (current !== generation.current || !canPublish() || delivery.claimed) return false;
            delivery.claimed=true;
            return true;
          }});
          if (current === generation.current && canPublish()) setDeliveryStatus(delivery.autoSend
            ? 'voiceQueuedEnter' : 'voiceQueuedNoEnter');
        }
      }
    } catch (e) {
      if (current === generation.current && canPublish()) setError(e);
    } finally {
      if (engine === 'cloud') {
        if (current === generation.current) {
          const cloudId = cloudRequest.current; cloudRequest.current = '';
          if (cloudId) void cancelCloud(cloudId);
        }
      }
      if (appleRequest.current === requestId) appleRequest.current = "";
      await context?.close().catch(() => {});
      // Empty IDs are pre-request sentinels, not ownership of another recording.
      // A real cancelled UUID still owns native finishing cleanup across generations.
      if (engine === 'parakeet' && requestId && canPublish() && parakeetRequest.current === requestId) {
        parakeetRequest.current = ''; setBusy(false);
        await refreshParakeet().catch(e => { if (canPublish()) setError(e); });
      }
      if (current === generation.current && canPublish()) {
        setBusy(false);
        setProgress(null);
      }
    }
  }
  async function start() {
    if (!canPublish() || working || recording || settingsBusy || (engine === 'cloud' && cloudConfiguration.changing) || (engine === 'parakeet' && (!parakeet.available || !parakeet.installed))) return;
    const current = ++generation.current;
    const historyCapture = history.capture();
    const delivery = {direct,autoSend:direct && autoSend,claimed:false};
    setDeliveryStatus("");
    setError("");
    setBusy(true);
    try {
      if (
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === "undefined"
      )
        throw new LocalUiError('voiceMicrophoneUnavailable');
      if (engine === 'cloud') {
        if (!cloudSnapshot || cloudSnapshot.quota.deviceRemainingSamples < 1600 || cloudSnapshot.quota.globalRemainingSamples < 1600)
          throw new LocalUiError('voiceVerifyCloud');
        const requestId = await invoke<string>('voice_cloud_begin', { sessionId });
        if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId))
          throw new LocalUiError('voiceInvalidReservation');
        if (current !== generation.current || document.visibilityState !== 'visible') { void cancelCloud(requestId, current); return; }
        cloudRequest.current = requestId;
      }
      const media = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true },
        video: false,
      });
      if (current !== generation.current || !canPublish()) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = media;
      const capture = new MediaRecorder(media);
      recorder.current = capture;
      const parts: Blob[] = [];
      let bytes = 0;
      capture.ondataavailable = (event) => {
        if (current !== generation.current || !canPublish()) return;
        bytes += event.data.size;
        if (bytes > 8 * 1024 * 1024) {
          cancel();
          setError(new LocalUiError('voiceAudioSize'));
        } else parts.push(event.data);
      };
      capture.onerror = () => {
        if (current !== generation.current || !canPublish()) return;
        cancel();
        setError(new LocalUiError('voiceRecordingFailed'));
      };
      capture.onstop = () => {
        void transcribe(new Blob(parts, { type: capture.mimeType }), current, historyCapture, delivery);
      };
      capture.start(1000);
      setRecording(true);
      timer.current = setTimeout(() => {
        if (capture.state === "recording") capture.stop();
      }, MAX_VOICE_SECONDS * 1000);
    } catch (e) {
      if (current === generation.current && canPublish()) {
        releaseMicrophone();
        const cloudId = cloudRequest.current; cloudRequest.current = '';
        if (cloudId) void cancelCloud(cloudId);
        setError(e);
      }
    } finally {
      if (current === generation.current && canPublish()) setBusy(false);
    }
  }
  function cancel() {
    if (!canPublish()) return;
    generation.current++;
    history.invalidate();
    const cloudId = cloudRequest.current; cloudRequest.current = '';
    if (cloudId) void cancelCloud(cloudId);
    const parakeetId = parakeetRequest.current || parakeetState.current.requestId;
    if (parakeetId) {
      if (recorder.current?.state === 'recording') recorder.current.stop();
      releaseMicrophone(); setRecording(false);
      void cancelParakeet(parakeetId);
      return;
    }
    if (recorder.current?.state === "recording") recorder.current.stop();
    releaseMicrophone();
    setRecording(false);
    setBusy(false);
    setProgress(null);
    void invoke("voice_cancel").catch((e) => setError(e));
    if (appleRequest.current) {
      void invoke("apple_speech_cancel", {
        requestId: appleRequest.current,
      }).catch((e) => setError(e));
      appleRequest.current = "";
    }
  }
  async function appleAsset(remove: boolean) {
    const current = ++generation.current;
    const requestId = crypto.randomUUID();
    appleRequest.current = requestId;
    setBusy(true);
    setError("");
    setProgress(
      remove ? 'voiceReleasingApple' : 'voiceDownloadingApple',
    );
    try {
      await invoke(remove ? "apple_speech_remove" : "apple_speech_install", {
        language: appleLanguage,
        requestId,
      });
      if (current === generation.current) await refreshApple();
    } catch (e) {
      if (current === generation.current) setError(e);
    } finally {
      if (appleRequest.current === requestId) appleRequest.current = "";
      if (current === generation.current) {
        setBusy(false);
        setProgress(null);
      }
    }
  }
  return (
    <section className="tool-panel voice-panel" aria-label={t('voiceRegion')}>
      <h3>{t('voiceTitle')}</h3>
      <ToolHelp label={t('voiceAbout')}>{t('voiceIntro')}</ToolHelp>
      {errors.length > 0 && (
        <p role="alert" className="inline-error">
          {errors.map(uiErrorText).join(' ')}
        </p>
      )}
      <label>
        {t('voiceSpeechEngine')}
        <select
          value={engine}
          disabled={working || recording || cloudConfigBusy || settingsBusy}
          onChange={(event) =>
            setEngine(event.target.value as "whisper" | "apple" | "cloud" | "parakeet")
          }
        >
          <option value="whisper">Whisper</option>
          <option value="parakeet" disabled={!parakeet.available}>{parakeet.available?t('voiceParakeetOption'):t('voiceEngineUnavailable',{engine:t('voiceParakeetOption')})}</option>
          <option value="cloud">{t('voiceCloudOption')}{cloudSnapshot ? ` · ${cloudSnapshot.capabilities.model}` : ''}</option>
          <option value="apple" disabled={!apple.available}>
            {apple.available?'Apple SpeechAnalyzer':t('voiceEngineUnavailable',{engine:'Apple SpeechAnalyzer'})}
          </option>
        </select>
      </label>
      {!parakeet.available && <p>{t('voiceEngineReason',{engine:'Parakeet',reason:parakeetReceived.current?parakeet.reason:t('voiceParakeetInitial')})}</p>}
      {engine === "whisper" ? (
        <>
          <p>{t('voiceWhisperHint')}</p>
          <label>
            {t('voiceModel')}
            <select
              value={model}
              disabled={working || recording}
              onChange={(event) => setModel(event.target.value)}
            >
              <ModelOptions models={models}/>
            </select>
          </label>
          {onOpenModelSettings && <button type="button" disabled={working || recording} onClick={onOpenModelSettings}>{t('voiceManageModels')}</button>}
          <label>
            {t('voiceLanguage')}
            <select
              disabled={working || recording}
              value={language}
              onChange={(event) => setLanguage(event.target.value)}
            >
              {[
                ['auto', t('voiceDetectLanguage')],
                ["en", "English"],
                ["pt", "Português"],
                ["es", "Español"],
                ["fr", "Français"],
                ["de", "Deutsch"],
                ["ja", "日本語"],
                ["zh", "中文"],
                ["ko", "한국어"],
                ["hi", "हिन्दी"],
                ["ar", "العربية"],
              ].map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : engine === 'parakeet' ? (
        <>
          <p>{t('voiceParakeetHint')}</p>
          <ToolHelp label={t('voiceParakeetAbout')}>{t('voiceParakeetDetails')}</ToolHelp>
          <p>{t('voiceParakeetWarning',{bytes:formatNumber(PARAKEET_BYTES),mib:formatNumber(PARAKEET_BYTES/1024/1024,{minimumFractionDigits:1,maximumFractionDigits:1}),diskBytes:formatNumber(1644999670),gib:formatNumber(1644999670/1024/1024/1024,{minimumFractionDigits:2,maximumFractionDigits:2})})}</p>
          <p>{parakeetReceived.current?parakeet.reason:t('voiceParakeetInitial')}</p>
          <p>{parakeet.installed ? (parakeet.ready ? t('voiceParakeetReady') : t('voiceParakeetInstalled')) : t('voiceParakeetNeedsModel')}</p>
          <button disabled={working || recording || !parakeet.available || parakeet.installed} onClick={() => void parakeetAsset(false)}>{t('voiceDownloadParakeet')}</button>
          <button disabled={working || recording || !parakeet.installed} onClick={() => void parakeetAsset(true)}>{t('voiceRemoveParakeet')}</button>
          {parakeet.stage === 'downloading' && <progress aria-label={t('voiceParakeetDownloadLabel')} value={parakeet.received} max={PARAKEET_BYTES}/>}
        </>
      ) : engine === 'cloud' ? (
        <>
          <CloudVoiceSettingsPanel key={cloudConfiguration.revision} configure={false} snapshot={cloudSnapshot} onSnapshot={setCloudSnapshot} onBusy={setCloudConfigBusy} disabled={working || recording}/>
          {onOpenCloudSettings && <button type="button" disabled={working || recording} onClick={onOpenCloudSettings}>{t('appPreferences')}</button>}
          <label>{t('voiceCloudLanguage')}<select value={cloudLanguage} disabled={working || recording || cloudConfigBusy || !cloudSnapshot} onChange={event => setCloudLanguage(event.target.value)}>
            {(cloudSnapshot?.capabilities.languages ?? ['auto']).map(code => <option key={code} value={code}>{code==='auto'?t('voiceDetectLanguage'):CLOUD_LANGUAGES[code]}</option>)}
          </select></label>
        </>
      ) : (
        <>
          <p>{appleReceived.current?apple.reason:t('voiceAppleInitial')}</p>
          <label>
            {t('voiceAppleLanguage')}
            <select
              value={appleLanguage}
              disabled={working || recording}
              onChange={(event) => setAppleLanguage(event.target.value)}
            >
              {apple.supportedLanguages.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </label>
          <p>
            {apple.installedLanguages.includes(appleLanguage)
              ? t('voiceAppleAssetsInstalled')
              : t('voiceAppleAssetsNeeded')}
          </p>
          <button
            disabled={working || recording || !appleLanguage}
            onClick={() => void appleAsset(false)}
          >
            {t('voiceDownloadAppleLanguage')}
          </button>
          <button
            disabled={
              working ||
              recording ||
              !apple.reservedLanguages.includes(appleLanguage)
            }
            onClick={() => void appleAsset(true)}
          >
            {t('voiceReleaseAppleLanguage')}
          </button>
        </>
      )}
      {sessionId && onDirectDictation && <fieldset disabled={working || recording}>
        <legend>{t('voiceDelivery')}</legend>
        <label><input type="checkbox" checked={direct} onChange={event=>{
          setDirect(event.target.checked);setAutoSend(false);setDeliveryStatus("");
        }}/>{t('voiceTypeDirect')}</label>
        <label><input type="checkbox" checked={autoSend} disabled={!direct} onChange={event=>setAutoSend(event.target.checked)}/>{t('voiceAutoSend')}</label>
        <p>{t('voiceDeliveryHint')}</p>
      </fieldset>}
      <div className="tool-bar">
        <button
          disabled={
            !recording && (working || cloudConfigBusy || settingsBusy || (engine === 'cloud' && cloudConfiguration.changing) ||
            (engine === 'parakeet' ? !parakeet.available || !parakeet.installed : engine === "cloud" ? !cloudSnapshot || cloudSnapshot.quota.deviceRemainingSamples < 1600 || cloudSnapshot.quota.globalRemainingSamples < 1600 : engine === "whisper"
              ? !model
              : !apple.available ||
                !apple.installedLanguages.includes(appleLanguage)))
          }
          onClick={() => (recording ? recorder.current?.stop() : void start())}
        >
          {recording ? t('voiceStop') : t('voiceRecord')}
        </button>
        {(busy || recording || (parakeet.busy && parakeet.requestId)) && <button disabled={parakeet.stage === 'finishing'} onClick={cancel}>{parakeet.stage === 'finishing' ? t('voiceFinishingCancel') : t('voiceCancel')}</button>}
      </div>
      {(parakeet.busy || progress) && <p role="status">{parakeet.busy && parakeet.requestId ? (
        parakeet.stage === 'finishing' ? t('voiceParakeetFinishing')
        : parakeet.stage === 'downloading' ? t('voiceParakeetProgress',{percent:formatNumber(Math.floor(parakeet.received/PARAKEET_BYTES*100))})
        : parakeet.stage === 'preparing' ? t('voiceParakeetPreparing')
        : parakeet.stage === 'loading' ? t('voiceParakeetLoading')
        : parakeet.stage === 'removing' ? t('voiceParakeetRemoving') : t('voiceParakeetTranscribing')
      ) : progress ? t(progress) : t('voiceEngineBusy')}</p>}
      {deliveryStatus && <p role="status">{t(deliveryStatus)}</p>}
      <label>
        {t('voiceDraft')}
        <textarea
          rows={7}
          value={draft}
          maxLength={65536}
          onChange={(event) => setDraft(event.target.value)}
        />
      </label>
      <div className="tool-bar">
        <button
          disabled={!draft}
          onClick={() => {
            void navigator.clipboard
              .writeText(draft)
              .catch((e) => setError(e));
          }}
        >
          {t('voiceCopyDraft')}
        </button>
        {sessionId && (
          <button
            disabled={!draft}
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent("lazysh-prompt-draft", {
                  detail: { sessionId, text: draft },
                }),
              )
            }
          >
            {t('voiceStageTerminal')}
          </button>
        )}
      </div>
      <VoiceHistoryPanel history={history} onReuse={setDraft} disabled={working || recording}/>
    </section>
  );
}
