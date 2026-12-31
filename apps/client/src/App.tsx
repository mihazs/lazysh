import './WorkspaceHierarchy.css';
import type {DeviceOpen} from './hostBrowser/address';
import {rememberedToolsPage, rememberToolsPage, WorkspaceToolsCarousel, type WorkspaceToolPage} from './WorkspaceToolsCarousel';
import {cycleFocus, focusableWithin} from './focus';
import {announceAuthHint, onAuthHint, type AuthHint} from './authHints';
import {signIn} from './authSignIn';
import {AuthSignInSettings} from './AuthSignInSettings';
import {useRepairAfterCompanionUpdate} from './hostSetupRepair';
import {setHostAuthChoice,useAuthPolicy} from './authPolicy';
import {hostsChangedEvent} from './hostHerdr';
import {browserWatches} from './browserWatch';
import {SideMenuChoices} from './SideMenuChoices';
import {useSideMenuGestures} from './useSideMenuGestures';
import {useShowActionBar, useShowTopBar, useSideMenuMode, useTouchScreen} from './sideMenuMode';
import WorkspaceSessions from './WorkspaceSessions';
import {createPortal} from 'react-dom';
import PhoneActiveSessions from './PhoneActiveSessions';
import SessionThumbnail from './SessionThumbnail';
import ConnectedSheet from './ConnectedSheet';
import {captureUiError, LocalUiError, uiErrorText, type UiErrorCause} from './i18n/localError';
import {formatNumber, t, useUi} from './i18n/core';
import {appVersion} from './version';
import {companionSourceOf,localHostKey,localHostLabel} from './localHost';
import {watchAndroidBack} from './androidBack';
import bedModeMark from '../../../brand/lazysh/svg/icon-gradient.svg';
import {useClientLocale} from './i18n/useClientLocale';
import {nativeLocale} from './i18n/nativeLocale';
import HostBrowserDataSaver from './HostBrowserDataSaver';
import {NativeLocaleNotice} from './i18n/NativeLocaleNotice';
import {
  Suspense,
  lazy,
  useEffect,
  useLayoutEffect,
  useCallback,
  Fragment,
  useMemo,
  useRef,
  useId,
  useState,
  type ReactNode,
} from "react";
import { bindProtectedApi, bindProtectedInvoke, captureAccess, useProtectedInvoke, type AccessLease } from './access';
import {connectionGuidanceKeys, connectionProblem, type ConnectionProblem} from './connectionGuidance';
import AccessShell, { type SessionRegistry } from './AccessShell';
import ThemeLinkPanel from './ThemeLinkPanel';
import {isAndroidApp} from './isAndroidApp';
import {captureLaunchError, ownedLaunchError, useDesktopLaunch, type DesktopHostLaunch, type DesktopLocalMux, type DesktopMuxRequest} from './useDesktopLaunch';
import AccessPanel from './AccessPanel';
import { forgetSession, PendingSessions, retainSession } from './pendingSessions';
import {
  Bot,
  Activity,
  ChevronRight,
  Columns2,
  ArrowLeft,
  Command,
  FolderOpen,
  GitCompareArrows,
  KeyRound,
  Layers,
  Info,
  Menu,
  MessageSquare,
  Settings,
  Globe,
  Paperclip,
  Mic,
  Cloud,
  Share2,
  Ellipsis,
  Bell,
  Smartphone,
  AppWindow,
  Pencil,
  Plus,
  Search,
  Server,
  ShieldCheck,
  TerminalSquare,
  Trash2,
  Unplug,
  X,
} from "lucide-react";
import {
  api as nativeApi,
  native,
  type MultiplexerKind,
  type Credentials,
  type Host,
  type SshError,
  type SshEvent,
  type TransportMode,
  type AutoOptions,
  type MultiplexerEntry,
  type HerdrNavigationTarget,
  type MultiplexerTool,
} from "./bridge";
import type { LiveSession } from "./terminal";
import { isTmuxFamily } from "./multiplexerFamily";
import { carryKeyboard } from "./softKeyboard";
import {attachmentTerminalInput,type AttachmentPathPaste} from './attachmentPaste';
import type { AppleUsageReport } from "./UsagePanel";
import {useAccountUsage} from "./useAccountUsage";
import {AccountUsageBar,AccountUsageDetails} from "./AccountUsage";
import {useCurrentPaneAgent} from "./useCurrentPaneAgent";
import {useHostBrowserOffered} from "./useHostBrowserOffered";
import {onHostBrowserOpenRequest} from "./hostBrowser/openRequest";
import {usageTarget} from "./usageAgentProvider";
import { FilesPanel, MuxPanel, errorMessage } from "./SessionTools";
import HerdrNavigation,{type HerdrContentReceipt} from "./HerdrNavigation";
import type {ReportedSessionSource} from './HerdrSessionDetails';
import type {HerdrTree} from "./useHerdrNavigation";
import {herdrFocusAction} from "./multiplexerTabs";
import PullToRefresh from './PullToRefresh';
import AgentPanel, {type ReportedHistorySource} from "./AgentPanel";
import CompanionInstallPanel from "./CompanionInstallPanel";
import PreferencesPanel from "./PreferencesPanel";
import TerminalEngineNotice from "./TerminalEngineNotice";
import {describeTerminalEngine, terminalEngineName} from "./terminalEngineReason";
import TerminalFeedbackLink from "./TerminalFeedbackLink";
import {reportOfSession} from "./terminalFeedback";
import {gestureTourNotes, gestureTourUseful, useGestureTour} from "./gestureTourModel";
import { useClientAppearance } from "./appearance";
import { getPreferences, usePreferences } from "./preferences";
import {agentNames, saveAgentImages, storedImages} from "./agentImagePreferences";
import {YoloDefaults} from "./AgentLaunchOptionsFields";
import { usePrivateKeyboard } from "./privateKeyboard";
import CredentialsPanel from "./CredentialsPanel";
import { readWorkspace, saveWorkspace, sessionIntent, type SessionIntent } from "./workspace";
import { ConnectionRecovery, useNetworkOnline, type RecoveryOutcome } from "./connectionRecovery";
import { ConnectionRecoveryBanner, NetworkOfflineNotice } from "./ConnectionBanner";
import NotificationPanel, { NotificationMonitor } from "./NotificationPanel";
import RemoteTapMonitor from "./RemoteTapMonitor";
import { focusInboxPane, inboxPaneSession, isUnread, useInbox } from "./notificationStore";
import FirstRunGate from "./FirstRunGate";
import { attachedPaneServer } from "./agentPaneIdentity";
import {agentViewShortcut, appShortcut, navigationShortcut, shiftedChordHint, useCapturedShortcut} from './keyboard';
import {navigationShortcutKeys, type NavigationShortcut} from './navigationShortcuts';
import CommandPalette, {usePaletteShortcut} from './CommandPalette';
import {paletteCommands} from './paletteCommands';
import { dictationInput, type DirectDictation } from './voiceDelivery';
import type {UploadedAttachment} from "./AttachmentPanel";
import type {AgentLaunchRequest} from "./HerdrWorkspaceCreateDialog";
import {stageComposerAttachment} from "./composerTokens";
import {bothMinWidth,readAgentFull,readSessionViews,saveAgentFull,saveSessionView,sessionViewKey,type SessionView} from "./sessionView";
import {useEdgeGestureMode} from "./edgeGestures";
import {useViewSwipe} from "./useViewSwipe";
import CloudVoicePreferences from "./CloudVoicePreferences";
import VoiceModelSettingsPanel from "./VoiceModelSettingsPanel";

const TerminalPane = lazy(() => import("./TerminalPane"));
const ChatPanel = lazy(() => import("./ChatPanel"));
const AgentView = lazy(() => import("./AgentView"));
const UsagePanel = lazy(() => import("./UsagePanel"));
const UsageCollectorPanel = lazy(() => import("./UsageCollectorPanel"));
const PreviewPanel = lazy(() => import("./PreviewPanel"));
const RepositoryPanel = lazy(() => import("./RepositoryPanel"));
const AttachmentPanel = lazy(() => import("./AttachmentPanel"));
const VoicePanel = lazy(() => import("./VoicePanel"));
const SyncPanel = lazy(() => import("./SyncPanel"));
const SharePanel = lazy(() => import("./SharePanel"));
const GestureTour = lazy(() => import("./GestureTour"));
const GestureTourHelp = lazy(() => import("./GestureTour").then(({GestureTourHelp}) => ({default: GestureTourHelp})));
const AboutPanel = lazy(() => import("./AboutPanel"));
const DevicePanel = lazy(() => import("./DevicePanel"));
const HostBrowserPanel = lazy(() => import('./HostBrowserPanel'));
const PushSettingsPanel = lazy(() => import('./PushSettingsPanel'));
const RemoteNotificationsPanel = lazy(() => import('./RemoteNotificationsPanel'));
const AppleStatusPanel = lazy(() => import('./AppleStatusPanel'));
const TmuxJumpPanel = lazy(() => import('./TmuxJumpPanel'));

function disposeTerminal(session?: LiveSession) {
  if (!session || session.disposed) return;
  session.disposed = true; session.connected = false; forgetSession(session.id); void session.adapter.dispose();
}

async function prepareSession(
  hostId: string,
  name: string,
  destination: string,
  lease: AccessLease,
  mosh = false,
) {
  const { createTerminalAdapter, recordNativeFailure } = await import("./terminalBackends");
  const { adapter, selection } = await createTerminalAdapter({ preference: getPreferences().terminalEngine, mosh });
  lease.assert();
  const session: LiveSession = {
    id: "",
    hostId,
    name,
    destination,
    adapter,
    selection,
    connected: true,
  };
  let pendingBytes = 0;
  let displayFailed = false, transportClosed = false;
  const failDisplay = () => {
    if (session.disposed || displayFailed) return;
    displayFailed = true; session.connected = false;
    session.message = t("appConnectionClosed");
    window.dispatchEvent(new Event("lazysh-session-change"));
    // Before establishment the existing pending-session catch owns teardown.
    // Never replace this session's lease to obtain disconnect authority.
    if (session.id && !transportClosed) void bindProtectedApi(nativeApi, lease)
      .disconnect(session.id).catch(error => {
        if (!session.disposed) window.dispatchEvent(new CustomEvent("lazysh-error", {detail: errorMessage(error)}));
      });
    void session.moshResize?.close();
  };
  const acknowledge = (bytes: number) => {
    if (!session.connected) return;
    if (!session.id) {
      pendingBytes += bytes;
      return;
    }
    void nativeApi
      .ackOutput(session.id, bytes)
      .catch((error) => {
        if (!session.disposed) window.dispatchEvent(
          new CustomEvent("lazysh-error", { detail: errorMessage(error) }),
        );
      });
  };
  // A hint can arrive before the session has its id; it is announced with the id once there is one.
  const earlyHints: AuthHint[] = [];
  const onEvent = (event: SshEvent) => {
    if (session.disposed) return;
    if (event.type === "hosttoolsrestored" || event.type === "hosttoolsstatus") {
      if (session.id) window.dispatchEvent(new CustomEvent(event.type === "hosttoolsrestored" ? "lazysh-host-tools-restored" : "lazysh-host-tools-status", {detail: session.id}));
    } else if (event.type === "panefocuschanged") {
      if (session.id) window.dispatchEvent(new CustomEvent("lazysh-pane-focus-changed", {detail: session.id}));
    } else if (event.type === "authHint") {
      if (session.id) announceAuthHint({sessionId: session.id, hint: event.hint});
      else if (earlyHints.length < 8) earlyHints.push(event.hint);
    } else if (event.type === "data")
      session.adapter.write!(new Uint8Array(event.data), () => {
        acknowledge(event.data.length);
        if (session.moshResize?.failure) failDisplay();
      }).catch(() => { if (!session.disposed) failDisplay(); });
    else {
      transportClosed = true;
      session.connected = false;
      // Only a transport that vanished invites a reconnect; an exit or a local close does not.
      if (event.lost === true) session.lost = true;
      void session.moshResize?.close().then(() => {
        if (session.moshResize?.failure) failDisplay();
      });
      session.message = event.message || t("appConnectionClosed");
      window.dispatchEvent(new Event("lazysh-session-change"));
    }
  };
  const establish = (id: string) => {
    session.id = id;
    for (const hint of earlyHints.splice(0)) announceAuthHint({sessionId: id, hint});
    if (pendingBytes) {
      acknowledge(pendingBytes);
      pendingBytes = 0;
    }
  };
  // On the native data path the transport starts on the core's Channel, so no output reaches onEvent and none is acknowledged here.
  if (adapter.transport) {
    Object.assign(onEvent, {link: adapter.transport}), adapter.transport.onEvent = onEvent;
    // The core applies Mosh's frames itself, so the data handler's failure check never runs: its refusal of one arrives as the adapter's event.
    adapter.subscribe(failDisplay, ['failure']);
    let leaving: Promise<boolean> | undefined;
    session.leaveNative = failure => leaving ??= (async () => {
      // The device remembers a failure whether or not this session could move.
      const recorded = failure === undefined ? undefined : recordNativeFailure(failure);
      const { handBackToXterm } = await import("./nativeHandback");
      return handBackToXterm(session, {onEvent, createXterm: async () => (await createTerminalAdapter({override: "xterm"})).adapter, failure: recorded});
    })().catch(error => { leaving = undefined; throw error; });
  }
  return { session, onEvent, establish };
}

const defaultMosh = {serverPath: 'mosh-server', portMin: 60000, portMax: 61000};
const defaultEt = {serverPath: 'etterminal', port: 2022};
const fallbackErrors = new Set([
  'mosh_bootstrap', 'mosh_locale', 'mosh_udp_unreachable', 'mosh_closed',
  'mosh_unsupported', 'mosh_unsupported_route', 'mosh_unsupported_forwarding',
  'et_bootstrap', 'et_unreachable', 'et_closed', 'et_unsupported_handshake',
  'et_unsupported_route', 'et_agent_forwarding',
]);
type Prepared = Awaited<ReturnType<typeof prepareSession>>;
/** The optional `-L` label of an rmux attach; Herdr and Zellij calls keep their exact argument list. */
const serverArgument=(tmuxServer?:string)=>tmuxServer===undefined ? [] as const : [tmuxServer] as const;
async function selectTransport(
  shell: Prepared, host: Host, mode: TransportMode, options: AutoOptions,
  capabilities: {mosh: boolean; et: boolean; reason?: string},
  lease: AccessLease,
  alive: () => boolean,
  track: (id: string) => void = () => {},
  untrack: (id: string) => void = () => {},
  entry?: MultiplexerEntry,
): Promise<Prepared> {
  const api = bindProtectedApi(nativeApi, lease);
  const pending = new PendingSessions(); pending.add(shell.session.id);
  const reasons: string[] = [];
  if(entry?.backend) await api.selectHerdrBackend(shell.session.id,entry.backend);
  const ensureAlive = () => { if (!alive()) throw {kind:'cancelled', message:t("appConnectionCancelled")}; };
  const attempts=mode==='auto'?(entry?['mosh','ssh'] as const:['mosh','et'] as const):mode==='ssh'?(entry?['ssh'] as const:[]):[mode];
  for (const kind of attempts) {
    ensureAlive();
    const name = kind === 'mosh' ? 'Mosh' : kind==='et'?'Eternal Terminal':'SSH';
    if (mode === 'auto' && kind!=='ssh') {
      const skip = host.jumpHostId ? t("appBastionRoutesUseSSH") : host.forwardAgent ? t("appSelectedIdentityForwardingRequiresSSH") : !capabilities[kind] ? capabilities.reason || t("appUnavailableInThisAppBuild") : '';
      if (skip) { reasons.push(`${name}: ${skip}`); continue; }
    }
    const child = await prepareSession(host.id, entry?`${host.name} / ${entry.name}`:host.name, kind==='ssh'?shell.session.destination:`${host.username}@${host.hostname} · ${kind === 'mosh' ? 'Mosh' : 'ET'}`, lease, kind === 'mosh');
    try {
      ensureAlive();
      if (kind === 'mosh') {
        try { child.session.moshResize = child.session.adapter.enableCanonicalResize!(); }
        catch { throw {kind: 'mosh_unsupported', message: t('appUnavailableInThisAppBuild')}; }
      }
      const result = kind==='ssh' && entry
        ? entry.createIfMissing
          ? await api.attachDefaultMultiplexer(shell.session.id,{kind:entry.kind,name:entry.name,...(entry.tmuxServer===undefined?{}:{tmuxServer:entry.tmuxServer})},child.onEvent)
          : entry.kind==='tmux'
            ? await api.attachTmux(shell.session.id,entry.name,child.onEvent,entry.tmuxServer)
            : await api.attachMultiplexer(shell.session.id,entry.kind,entry.name,child.onEvent,true,...serverArgument(entry.tmuxServer))
        : kind === 'mosh'
          ? await api.connectMosh(shell.session.id, options.mosh, child.onEvent,...(entry?[entry] as const:[]))
          : await api.connectEt(shell.session.id, options.et, child.onEvent);
      child.establish(result.sessionId);
      pending.add(result.sessionId);
      track(result.sessionId);
      ensureAlive();
      if (!child.session.connected) throw {kind:'disconnected', message:t("appClosedBeforeConnection", {name})};
      if (kind === 'mosh') child.session.mosh = options.mosh;
      else if(kind==='et') child.session.et = options.et;
      if(entry)child.session.attached={kind:entry.kind,name:entry.name,...(entry.tmuxServer===undefined?{}:{tmuxServer:entry.tmuxServer}),...(entry.backend?{backend:entry.backend}:{})};
      if (mode === 'auto') {
        child.session.auto = options;
        child.session.transportNotice = t('appAutoSelected', {name, details: reasons.length ? ` ${reasons.join('; ')}.` : ''});
      }
      await pending.close(shell.session.id);
      untrack(shell.session.id);
      disposeTerminal(shell.session);
      pending.delete(child.session.id);
      return child;
    } catch (error) {
      if (child.session.id) {
        await pending.close(child.session.id).catch(() => {});
        untrack(child.session.id);
      }
      disposeTerminal(child.session);
      ensureAlive();
      if (mode !== 'auto' || !fallbackErrors.has((error as SshError)?.kind)) throw error;
      reasons.push(`${name}: ${errorMessage(error)}`);
    }
  }
  ensureAlive();
  if (!shell.session.connected) throw {kind:'disconnected', message:t("appVerifiedSSHControlConnectionHasEnded")};
  if (mode === 'auto') {
    shell.session.auto = options;
    shell.session.transportNotice = t('appAutoSsh', {details:reasons.join('; ')});
  }
  return shell;
}

type NavigationMode = 'connections'|'workspaces'|'agents';
type View =
  | "terminal"
  | "agents"
  | "files"
  | "diff"
  | "sessions"
  | "chat"
  | "usage"
  | "preview"
  | "attachments"
  | "voice"
  | "devices"
  | "hostBrowser"
  | "apple";
type LocalTool='files'|'repository'|'attachments'|'previews'|'companion'|'devices'|'tmux'|'rmux'|'herdr'|'zellij';
type LocalCapability={available:boolean;reason:string;platform?:string;targets?:{id:string;label?:string;tools?:Partial<Record<LocalTool,boolean>>&{companionSource?:string|null}}[]};
const localViewTools:Partial<Record<View,LocalTool>>={files:'files',diff:'repository',attachments:'attachments',preview:'previews',agents:'companion',chat:'companion',apple:'companion',devices:'devices'};
/** Linux's own shell or a WSL distribution: Sessions installs the managed Herdr there, with or without a multiplexer yet. */
function localManagedHerdr(capability:LocalCapability,target='default') {return target.startsWith('wsl:') || (capability.platform==='linux' && target==='default');}
/** A local session offers its terminal tools plus the host tools its own target reports. */
function localTools(capability:LocalCapability,target='default') {return capability.targets?.find(item=>item.id===target)?.tools;}
function localTool(capability:LocalCapability,tool:LocalTool,target='default') {return localTools(capability,target)?.[tool];}
/** Whether the target offers a multiplexer to list, attach and navigate; a multiplexer attaches only on this device's own shell. */
function localMultiplexers(capability:LocalCapability,target='default') {return (['tmux','rmux','herdr','zellij'] as const).some(tool=>localTool(capability,tool,target)===true);}
function localView(capability:LocalCapability,id:View,target='default') {
  if(id==='terminal' || id==='voice' || id==='usage')return true;
  if(id==='sessions')return localMultiplexers(capability,target) || localManagedHerdr(capability,target);
  const tool=localViewTools[id];
  return !!tool && localTool(capability,tool,target)===true;
}
function localDestination(capability:LocalCapability,id:string) {
  const label=capability.targets?.find(item=>item.id===id)?.label;
  return id==='default' || !label ? t("appThisDeviceLocalShell") : t("appThisDeviceTarget",{target:label});
}
const views = () => [
  { id: "terminal" as const, label: t("appTerminal"), Icon: TerminalSquare },
  { id: "apple" as const, label: t("appAppleStatus"), Icon: Activity },
  { id: "agents" as const, label: t("appAgents"), Icon: Bot },
  { id: "chat" as const, label: t("appTranscript"), Icon: MessageSquare },
  { id: "usage" as const, label: t("appUsage"), Icon: Activity },
  { id: "files" as const, label: t("appFiles"), Icon: FolderOpen },
  { id: "diff" as const, label: t("appDiff"), Icon: GitCompareArrows },
  { id: "sessions" as const, label: t("appSessions"), Icon: Layers },
  { id: "preview" as const, label: t("appPreview"), Icon: Globe },
  { id: "attachments" as const, label: t("appAttach"), Icon: Paperclip },
  { id: "voice" as const, label: t("appDictate"), Icon: Mic },
  { id: "devices" as const, label: t("appDevices"), Icon: Smartphone },
  { id: "hostBrowser" as const, label: t("appHostBrowser"), Icon: AppWindow },
];

/** Confirmed input is offered for native tmux and Herdr terminals, and for Zellij, bound rmux and a terminal New agent launched without a
 * multiplexer only to the Agent view, which names the pane or the agent's process. */
function terminalInputFor(session:LiveSession, tools?:MultiplexerTool[], agentView=false) {
  const kind=session.attached?.kind;
  if(native && agentView && !session.attached && session.launchedTerminal)return {backend:'pty' as const,hostLabel:session.destination,terminalLabel:session.name};
  return native && (kind==='tmux' || kind==='herdr' || (agentView && (kind==='zellij' || kind==='rmux'))) && tools?.some(tool=>tool.kind===kind && !tool.missing.includes('confirmedInput')) ? {backend:kind,hostLabel:session.destination,terminalLabel:session.name,...(kind==='herdr'?{herdrSession:session.attached!.name}:{})} : undefined;
}
function Dialog({
  title,
  children,
  close,
  mobilePresentation = "sheet",
  initialFocus,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  mobilePresentation?: "page" | "sheet";
  initialFocus?: () => HTMLElement | null;
}) {
  useUi();
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () => focusableWithin(ref.current);
    const controls = focusable();
    (
      initialFocus?.() ?? controls.find((control) => control.matches('input:not([data-initial-focus="skip"]), textarea')) ??
      controls[0]
    )?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeRef.current();
      }
      cycleFocus(event,focusable());
    };
    const current = ref.current;
    const back = (event: Event) => {
      if (Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).at(-1) !== current) return;
      event.preventDefault();closeRef.current();
    };
    window.addEventListener('lazysh-workspace-back', back);
    current?.addEventListener("keydown", keydown);
    return () => {
      window.removeEventListener('lazysh-workspace-back', back);
      current?.removeEventListener("keydown", keydown);
      previous?.focus();
    };
  }, []);
  return (
    <div className="dialog-backdrop" data-mobile-presentation={mobilePresentation}>
      <div
        ref={ref}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="dialog-heading">
          <h2>{title}</h2>
          <button
            className="icon-button"
            aria-label={t("appCloseValue1", {value1: title})}
            onClick={close}
          >
            <X size={19} />
          </button>
        </div>
        {mobilePresentation === "page" ? <div className="dialog-content">{children}</div> : children}
      </div>
    </div>
  );
}

/** A deterministic avatar tone so saved hosts stay recognisable at a glance. */
function hostTone(name:string) {
  let hash=0;for(const char of name)hash=(hash*31+char.codePointAt(0)!)>>>0;
  return hash%6;
}

export function validateHost(
  host: Pick<Host, "hostname" | "username" | "port" | "name" | "defaultMultiplexer">,
) {
  if (!host.name.trim()) return t("appGiveThisHostAName");
  if (!host.hostname.trim() || /[\s/@\x00-\x1f]/.test(host.hostname))
    return t("appEnterAHostnameOrIPAddressWithoutAUsername");
  if (!host.username.trim() || /[\s\x00-\x1f]/.test(host.username))
    return t("appEnterAUsernameWithoutSpaces");
  if (!Number.isInteger(host.port) || host.port < 1 || host.port > 65535)
    return t("appPortMustBeBetween1And65535");
  const mux=host.defaultMultiplexer;
  if(mux && ((mux.backend!==undefined && (mux.kind!=='herdr' || !['system','managed'].includes(mux.backend))) || !['tmux','herdr','zellij'].includes(mux.kind) || !mux.name.trim() || new TextEncoder().encode(mux.name).length>200 || /[\x00-\x1f\x7f-\x9f]/.test(mux.name) || (mux.kind==='zellij' && mux.name.startsWith('-')) || (mux.kind==='tmux' && /[:.]/.test(mux.name)) || (mux.kind==='herdr' && (!/^[a-zA-Z0-9._-]{1,64}$/.test(mux.name) || /^\.{1,2}$/.test(mux.name)))))return t('defaultMuxInvalid');
  return "";
}

function TransportOptions({mode, options, change, busy = false}: {mode:TransportMode; options:AutoOptions; change:(value:AutoOptions)=>void; busy?:boolean}) {
  useUi();
  const {mosh, et} = options;
  return <>
    {(mode === 'auto' || mode === 'mosh') && <fieldset disabled={busy}>
      <legend>{t("appMoshOverUDP")}</legend>
      <p>{t("appSSHVerifiesTheHostAndStartsItsMoshServer")}</p>
      <label>{t("appMoshServerPath")}<input required maxLength={4096} value={mosh.serverPath} onChange={e=>change({...options,mosh:{...mosh,serverPath:e.target.value}})} /></label>
      <label>{t("appFirstUDPPort")}<input required type="number" min={1} max={65535} value={mosh.portMin} onChange={e=>change({...options,mosh:{...mosh,portMin:Number(e.target.value)}})} /></label>
      <label>{t("appLastUDPPort")}<input required type="number" min={mosh.portMin} max={Math.min(65535,mosh.portMin+1000)} value={mosh.portMax} onChange={e=>change({...options,mosh:{...mosh,portMax:Number(e.target.value)}})} /></label>
    </fieldset>}
    {(mode === 'auto' || mode === 'et') && <fieldset disabled={busy}>
      <legend>{t("appEternalTerminalOverTCP")}</legend>
      <p>{t("appTheHostMustRunEtserverForcedETNeverFalls")}</p>
      <label>{t("appETTerminalPath")}<input required maxLength={4096} value={et.serverPath} onChange={e=>change({...options,et:{...et,serverPath:e.target.value}})} /></label>
      <label>{t("appETServerPort")}<input required type="number" min={1} max={65535} value={et.port} onChange={e=>change({...options,et:{...et,port:Number(e.target.value)}})} /></label>
    </fieldset>}
    {mode === 'auto' && <p className="security-note">{t("appAutoTriesMoshThenEternalTerminalThenSSHAfter")}</p>}
  </>;
}

function HostEditor({
  initial,
  hosts,
  save,
  close,
  focusMultiplexer = false,
}: {
  initial: Host | null;
  hosts: Host[];
  save: (host: Host) => Promise<void>;
  close: () => void;
  focusMultiplexer?: boolean;
}) {
  useUi();
  const multiplexerControl=useRef<HTMLSelectElement>(null);
  useEffect(()=>{if(focusMultiplexer)multiplexerControl.current?.focus();},[focusMultiplexer]);
  const invoke = useProtectedInvoke();
  const [editorLease] = useState(captureAccess);
  const [idCopy, setIdCopy] = useState<'copied'|'failed'|null>(null);
  const copyGeneration=useRef(0);
  useEffect(()=>()=>{copyGeneration.current++;},[]);
  async function copyHostId() {
    if(!initial || !editorLease.current())return;
    const current=++copyGeneration.current;
    try {
      await navigator.clipboard.writeText(initial.id);
      if(current===copyGeneration.current && editorLease.current())setIdCopy('copied');
    } catch {
      if(current===copyGeneration.current && editorLease.current())setIdCopy('failed');
    }
  }
  const [host, setHost] = useState<Host>(
    initial ?? {
      id: crypto.randomUUID(),
      name: "",
      hostname: "",
      port: 22,
      username: "",
      transport: "auto",
    },
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [transportOpen, setTransportOpen] = useState(false);
  const [transportError, setTransportError] = useState("");
  const transportButton = useRef<HTMLButtonElement>(null);
  const transportSelect = useRef<HTMLSelectElement>(null);
  function showTransport() { setTransportOpen(true); requestAnimationFrame(()=>transportSelect.current?.focus()); }
  function backFromTransport() { setTransportOpen(false); requestAnimationFrame(()=>transportButton.current?.focus()); }
  const [protection, setProtection] = useState({
    available: false,
    reason: t("appCheckingDeviceSupport"),
  });
  useEffect(() => {
    let alive = true;
    void invoke<{ available: boolean; reason: string }>("credential_protection")
      .then((value) => {
        if (alive)
          setProtection({
            available: value.available === true,
            reason: value.reason,
          });
      })
      .catch(() => {
        if (alive)
          setProtection({
            available: false,
            reason: t("appBiometricProtectionIsUnavailableOnThisDevice"),
          });
      });
    return () => {
      alive = false;
    };
  }, []);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const next = {
      ...host,
      name: host.name.trim(),
      hostname: host.hostname.trim(),
      username: host.username.trim(),
    };
    const invalid = validateHost(next);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await save(next);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      mobilePresentation="page"
      title={transportOpen ? t("appTransport") : initial ? t("appEditHost") : t("appAddAHost")}
      close={() => {
        if (!busy) { if (transportOpen) backFromTransport(); else close(); }
      }}
    >
      <form onSubmit={(event) => { if (transportOpen) event.preventDefault(); else void submit(event); }} className="form-stack">
        <div className="form-stack host-editor-page" hidden={transportOpen}>
        <p className="muted">{t("appConnectDirectlyToAMachineYouControlNoRelay")}</p>
        {initial && <><label>{t('desktopLaunchHostId')}<input readOnly value={initial.id}/></label>
          <button type="button" className="subtle-button" onClick={()=>{void copyHostId();}}>{t('desktopLaunchCopyHostId')}</button>
          {idCopy && <p role="status">{t(idCopy==='copied'?'desktopLaunchHostIdCopied':'desktopLaunchHostIdCopyFailed')}</p>}</>}
        <label>{t("appName")}<input
            value={host.name}
            onChange={(e) => setHost({ ...host, name: e.target.value })}
            placeholder={t("appHomeWorkstation")}
            required
            maxLength={80}
          />
        </label>
        <div className="form-columns">
          <label>{t("appHostnameOrIP")}<input
              value={host.hostname}
              onChange={(e) => setHost({ ...host, hostname: e.target.value })}
              placeholder="workstation.local"
              required
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
          </label>
          <label className="port-field">{t("appPort")}<input
              type="number"
              min="1"
              max="65535"
              value={host.port || ""}
              onChange={(e) =>
                setHost({ ...host, port: Number(e.target.value) })
              }
              required
            />
          </label>
        </div>
        <label>{t("appUsername")}<input
            value={host.username}
            onChange={(e) => setHost({ ...host, username: e.target.value })}
            placeholder={t("appYourSSHUsername")}
            required
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
        </label>
        <label>{t('defaultMuxLabel')}<select ref={multiplexerControl} value={host.defaultMultiplexer?.kind ?? ''} disabled={busy} onChange={event=>setHost({...host,defaultMultiplexer:event.target.value ? {kind:event.target.value as 'tmux'|'herdr'|'zellij',name:host.defaultMultiplexer?.name ?? ''} : undefined})}>
          <option value="">{t('defaultMuxNone')}</option><option value="tmux">tmux</option><option value="herdr">Herdr</option><option value="zellij">Zellij</option>
        </select></label>
        {host.defaultMultiplexer && <>
          {host.defaultMultiplexer.kind==='herdr' && <label>{t('defaultMuxHerdrBackend')}<select value={host.defaultMultiplexer.backend ?? 'system'} disabled={busy} onChange={event=>setHost({...host,defaultMultiplexer:{...host.defaultMultiplexer!,backend:event.target.value==='managed'?'managed':undefined}})}>
            <option value="system">{t('defaultMuxHerdrSystem')}</option>
            <option value="managed">{t('defaultMuxHerdrManaged')}</option>
          </select></label>}
          <label>{t('defaultMuxName')}<input required maxLength={200} value={host.defaultMultiplexer.name} disabled={busy} onChange={event=>setHost({...host,defaultMultiplexer:{...host.defaultMultiplexer!,name:event.target.value}})} autoCapitalize="none" autoCorrect="off" spellCheck={false}/></label>
          <p className="security-note">{t('defaultMuxSsh')}</p><p className="muted">{t('defaultMuxCreate')}</p>
        </>}
        <button ref={transportButton} type="button" data-testid="host-transport-open" className="subtle-button" onClick={showTransport}>{t('appTransport')}: {host.transport === 'auto' ? t('appAutoMoshThenETThenSSH') : host.transport === 'mosh' ? t('appMoshForced') : host.transport === 'et' ? t('appEternalTerminalForced') : 'SSH'}</button>
        {initial?.fingerprint && (
          <p className="security-note">
            <ShieldCheck size={15} />{" "}{t("appHostKeyIsPinnedChangingTheDestinationRequiresVerification")}</p>
        )}
        <label>{t("appSSHBastion")}<select
            value={host.jumpHostId || ""}
            onChange={(event) =>
              setHost({ ...host, jumpHostId: event.target.value || null })
            }
          >
            <option value="">{t("appConnectDirectly")}</option>
            {hosts
              .filter(
                (candidate) =>
                  candidate.id !== host.id && !candidate.jumpHostId,
              )
              .map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name} ({candidate.username}@{candidate.hostname})
                </option>
              ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={host.forwardAgent === true}
            onChange={(event) =>
              setHost({ ...host, forwardAgent: event.target.checked })
            }
          />{t("appForwardThisConnectionSPrivateKeyIdentity")}</label>
        <label>
          <input
            type="checkbox"
            checked={host.biometricUnlock === true}
            disabled={!protection.available && !host.biometricUnlock}
            onChange={(event) =>
              setHost({ ...host, biometricUnlock: event.target.checked })
            }
          />{t("appRequireBiometricsForSavedCredentials")}</label>
        <label>
          <input
            type="checkbox"
            checked={host.clientEnvironment === true}
            onChange={(event) =>
              setHost({ ...host, clientEnvironment: event.target.checked })
            }
          />{t("appSendClientEnvironment")}</label>
        {host.clientEnvironment && <p className="security-note">{t("appClientEnvironmentNote")}</p>}
        <p className="security-note">{protection.reason}</p>
        {host.forwardAgent && (
          <p className="security-note">{t("appProgramsOnThisHostCanRequestSignaturesWithYour")}</p>
        )}
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="subtle-button"
            onClick={close}
            disabled={busy}
          >{t("appCancel")}</button>
          <button className="primary-button" disabled={busy}>
            {busy ? t("appSaving") : t("appSaveHost")}
          </button>
        </div>
        </div>
        <div className="form-stack host-editor-page" hidden={!transportOpen} onInvalidCapture={event=>{
          event.preventDefault();
          const invalid=event.target as HTMLInputElement;
          setTransportOpen(true);
          setTransportError(invalid.validationMessage);
          requestAnimationFrame(()=>invalid.focus());
        }}>
          <button type="button" data-testid="host-transport-back" className="subtle-button" onClick={backFromTransport}>{t('navigationBack')}</button>
          {transportError && <p className="inline-error" role="alert">{transportError}</p>}
        <label>{t("appPreferredTransport")}<select ref={transportSelect} data-testid="host-transport" value={host.transport ?? 'ssh'} disabled={busy} onChange={event=>{setTransportError("");setHost({...host, transport:event.target.value as TransportMode});}}>
            <option value="auto">{t("appAutoMoshThenETThenSSH")}</option>
            <option value="ssh">SSH</option><option value="mosh">{t("appMoshForced")}</option><option value="et">{t("appEternalTerminalForced")}</option>
          </select>
        </label>
        <TransportOptions mode={host.transport ?? 'ssh'} busy={busy}
          options={{mosh:host.mosh ?? defaultMosh, et:host.et ?? defaultEt}}
          change={options=>{setTransportError("");setHost({...host,...options});}} />
        </div>
      </form>
    </Dialog>
  );
}

export function ConnectDialog({
  host,
  hosts,
  connected,
  close,
  launch,
  recovery,
  reconnect,
  editHost,
  row,
}: {
  host: Host;
  hosts: Host[];
  /** `chooseSession` asks for Sessions to open on the new connection, instead of its terminal. */
  connected: (session: LiveSession, chooseSession?: boolean) => void;
  close: () => void;
  launch?: DesktopHostLaunch;
  recovery?: {sessionId:string;current?:()=>boolean;restored:()=>void};
  /** The saved intent of a lost tab: its transport and multiplexer attachment come back after sign-in. */
  reconnect?: SessionIntent;
  editHost?: (id: string) => void;
  /** Started from a host row: saved credentials connect without the dialog, with the progress drawn in `slot`. */
  row?: {slot: HTMLElement | null};
}) {
  useUi();
  const [quiet,setQuiet]=useState(!!row);
  const [lease] = useState(() => launch?.lease ?? captureAccess());
  const invoke = useMemo(() => bindProtectedInvoke(lease), [lease]);
  const api = useMemo(() => bindProtectedApi(nativeApi, lease), [lease]);
  const [method, setMethod] = useState<"password" | "key">("password");
  const [password, setPassword] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [rememberCredentials, setRememberCredentials] = useState(false);
  const [savedCredentials, setSavedCredentials] = useState(false);
  const [credentialsReady, setCredentialsReady] = useState(false);
  const destination = useRef<HTMLParagraphElement>(null);
  const [storedCredentials, setStoredCredentials] = useState(
    host.credentialsStored === true,
  );
  const [savedCredentialChoice, setUseSavedCredentials] = useState<boolean|null>(null);
  const useSavedCredentials=savedCredentialChoice ?? savedCredentials;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiErrorCause>("");
  const [failure, setFailure] = useState<{id: number; problem: ConnectionProblem; detail: string; fingerprint?: string; hostId?: string}>();
  const failureSequence = useRef(0);
  const [trust, setTrust] = useState<string | null>(null);
  const [trustHostId, setTrustHostId] = useState(host.id);
  const [savedJump, setSavedJump] = useState(true);
  const [jumpPassword, setJumpPassword] = useState("");
  const [exportedIdentity, setExportedIdentity] = useState("");
  // Explicit launch receipts keep their original directory/multiplexer semantics.
  const defaultMultiplexer=launch || recovery || reconnect ? undefined : host.defaultMultiplexer;
  // A saved default, an explicit desktop launch, a sign-in recovery and a reconnect each already say where the connection goes.
  const offerSessionChoice=!launch && !recovery && !reconnect && !host.defaultMultiplexer;
  const [chooseSession,setChooseSession]=useState(false);
  const entry:MultiplexerEntry|undefined=reconnect ? reconnect.attached : defaultMultiplexer ? {...defaultMultiplexer,createIfMissing:true} : undefined;
  const preset=reconnect?.auto ?? {mosh:reconnect?.mosh,et:reconnect?.et};
  const [transport, setTransport] = useState<TransportMode>(reconnect ? (reconnect.auto ? 'auto' : reconnect.et ? 'et' : reconnect.mosh ? 'mosh' : 'ssh')
    : recovery || launch?.mux || (defaultMultiplexer && host.transport==='et') ? "ssh" : host.transport ?? "ssh");
  const [moshAvailable, setMoshAvailable] = useState(false);
  const [etAvailable, setEtAvailable] = useState(false);
  const [capabilitiesReady, setCapabilitiesReady] = useState(false);
  const [capabilityReason, setCapabilityReason] = useState('');
  const [etServer, setEtServer] = useState((preset.et ?? host.et)?.serverPath ?? defaultEt.serverPath);
  const [etPort, setEtPort] = useState((preset.et ?? host.et)?.port ?? defaultEt.port);
  const [moshServer, setMoshServer] = useState((preset.mosh ?? host.mosh)?.serverPath ?? defaultMosh.serverPath);
  const [moshPortMin, setMoshPortMin] = useState((preset.mosh ?? host.mosh)?.portMin ?? defaultMosh.portMin);
  const [moshPortMax, setMoshPortMax] = useState((preset.mosh ?? host.mosh)?.portMax ?? defaultMosh.portMax);
  const transportLabel = transport === 'auto' ? t(entry ? 'defaultMuxAuto' : 'appAutoMoshThenETThenSSH') : transport === 'et' ? 'Eternal Terminal' : transport === 'mosh' ? 'Mosh' : 'SSH';
  const exportGeneration = useRef(0);
  const trustHost = hosts.find((item) => item.id === trustHostId) || host;
  const connecting = useRef(false);
  const connectingSessions = useRef(new PendingSessions());
  const alive = useRef(true);
  useEffect(() => {
    const hide = () => {
      exportGeneration.current += 1;
      setExportedIdentity("");
      if (!connecting.current) setBusy(false);
      void invoke("cancel_credential_auth").catch(() => {});
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") hide();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    return () => {
      exportGeneration.current += 1;
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
    };
  }, []);
  useEffect(() => {
    alive.current = true;
    void invoke<{ mosh: boolean; et: boolean }>("transport_capabilities")
      .then((value) => {
        if (alive.current)
          setMoshAvailable(
            value?.mosh === true && !host.jumpHostId && !host.forwardAgent,
          );
        if (alive.current)
          setEtAvailable(
            value?.et === true && !host.jumpHostId && !host.forwardAgent,
          );
      })
      .catch(() => { if (alive.current) setCapabilityReason(t("appTransportCapabilityCheckFailed")); })
      .finally(() => { if (alive.current) setCapabilitiesReady(true); });
    void invoke<boolean>("has_credentials", { hostId: host.id })
      .then((saved) => {
        if (alive.current) setSavedCredentials(saved === true);
      })
      .catch(() => {})
      .finally(() => { if (alive.current) setCredentialsReady(true); });
    return () => {
      alive.current = false;
      void invoke("cancel_credential_auth").catch(() => {});
      for (const id of connectingSessions.current)
        void connectingSessions.current.close(id).catch(() => {});
      connectingSessions.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!credentialsReady || document.activeElement !== destination.current) return;
    const form = destination.current?.closest('form');
    (focusableWithin(form ?? null).find(control => control.matches('input[required], textarea[required]'))
      ?? form?.querySelector<HTMLButtonElement>('button[type="submit"]'))?.focus();
  }, [credentialsReady, capabilitiesReady]);

  useEffect(() => {
    if (!quiet || !credentialsReady || !capabilitiesReady) return;
    if (savedCredentials) void connect();
    else setQuiet(false);
  }, [credentialsReady, capabilitiesReady]);

  async function connect(accept = false) {
    if (connecting.current || (transport === 'auto' && !capabilitiesReady)) return;
    connecting.current = true;
    setBusy(true);
    setError("");
    setFailure(undefined);
    let session: LiveSession | undefined;
    try {
      if (accept && trust) {
        await (launch ? api.trustHostKey(trustHostId, trust, launch.receipt).catch(error=>{throw ownedLaunchError(error) ?? error;})
          : api.trustHostKey(trustHostId, trust));
        setTrust(null);
      }
      const credentials: Credentials = useSavedCredentials
        ? {}
        : method === "password"
          ? { password }
          : { privateKey, ...(passphrase ? { passphrase } : {}) };
      if(recovery) {
        if(recovery.current && !recovery.current())return;
        const generation=exportGeneration.current;
        const result=await api.restoreFileTransfer(recovery.sessionId,credentials,{useSavedCredentials});
        if(!result || typeof result!=='object' || result.schemaVersion!==1 || result.status!=='restored' || Object.keys(result).some(key=>!['schemaVersion','status'].includes(key)))throw new LocalUiError('attachmentRestoreInvalid');
        if(alive.current && lease.current() && generation===exportGeneration.current && !document.hidden && (!recovery.current || recovery.current())) {setPassword('');setPrivateKey('');setPassphrase('');recovery.restored();}
        return;
      }
      const pending = await prepareSession(
        host.id,
        host.name,
        `${host.username}@${host.hostname}`,
        lease,
      );
      session = pending.session;
      const result =
        rememberCredentials ||
        useSavedCredentials ||
        (host.jumpHostId && !savedJump) || launch
          ? await api.connect(host.id, credentials, pending.onEvent, {
              ...((rememberCredentials || useSavedCredentials || (host.jumpHostId && !savedJump)) ? {rememberCredentials,useSavedCredentials} : {}),
              ...(launch ? {launchReceipt:launch.receipt} : {}),
              ...(host.jumpHostId && !savedJump
                ? { jumpCredentials: { password: jumpPassword } }
                : {}),
            }).catch(error=>{throw launch ? ownedLaunchError(error) ?? error : error;})
          : await api.connect(host.id, credentials, pending.onEvent);
      pending.establish(result.sessionId);
      connectingSessions.current.add(result.sessionId);
      if (!alive.current || !lease.current()) {
        await connectingSessions.current.close(result.sessionId);
        disposeTerminal(session);
        return;
      }
      const selected = await selectTransport(pending, host, transport, {
        mosh: {serverPath: moshServer, portMin: moshPortMin, portMax: moshPortMax},
        et: {serverPath: etServer, port: etPort},
      }, {mosh: moshAvailable, et: etAvailable, reason:capabilityReason}, lease, () => alive.current && lease.current(),
      (id) => connectingSessions.current.add(id),
      (id) => connectingSessions.current.delete(id),entry);
      session = selected.session;
      if (!alive.current || !lease.current()) {
        await connectingSessions.current.close(session.id);
        disposeTerminal(session);
        return;
      }
      setPassword("");
      setPrivateKey("");
      setPassphrase("");
      connectingSessions.current.clear();
      connected(session, offerSessionChoice && chooseSession);
    } catch (e) {
      await connectingSessions.current.closeAll().catch(() => {});
      disposeTerminal(session);
      if (!alive.current || !lease.current()) return;
      // Anything that needs the person (an error, a host key) opens the full dialog.
      setQuiet(false);
      const detail = e as SshError;
      if (!recovery && detail?.kind === "unknown_host_key" && detail.fingerprint) {
        setTrustHostId(detail.hostId || host.id);
        setTrust(detail.fingerprint);
      } else {
        setTrust(null);
        const problem = connectionProblem(e);
        const raw = typeof detail?.message === 'string' ? detail.message : typeof e === 'string' ? e : '';
        const sensitive = useSavedCredentials || !!host.jumpHostId && savedJump || [password, privateKey, passphrase, jumpPassword, exportedIdentity].some(secret=>secret && raw.includes(secret));
        if (problem) setFailure({id: ++failureSequence.current, problem, detail: sensitive ? '' : raw.slice(0, 4096),
          ...(typeof detail.fingerprint === 'string' ? {fingerprint: detail.fingerprint.slice(0, 256)} : {}),
          ...(typeof detail.hostId === 'string' ? {hostId: detail.hostId} : {})});
        const uiError = captureUiError(e);
        const detailsHidden = !problem && sensitive && !(uiError instanceof LocalUiError);
        setError(detail?.kind === "host_key_changed" ? t("appHostKeyChanged") : detailsHidden ? t("connectionUnknownTitle") : uiError);
      }
    } finally {
      connectingSessions.current.clear();
      connecting.current = false;
      if (alive.current && lease.current()) setBusy(false);
    }
  }

  async function cancel() {
    void invoke("cancel_credential_auth").catch(() => {});
    try {
      if(launch)await invoke('desktop_launch_cancel',{receipt:launch.receipt}).catch(error=>{throw captureLaunchError(error);});
      if(alive.current && lease.current())close();
    } catch(error) { if(alive.current && lease.current()){setFailure(undefined);setError(captureUiError(error));} }
  }
  const failureHost = failure && hosts.find(item=>item.id===(failure.hostId ?? host.id));
  if (quiet) return row?.slot ? createPortal(<div className="row-connect">
    <p role="status">{t("appConnecting")}</p>
    <button type="button" className="subtle-button" onClick={()=>{void cancel();}}>{t("appCancel")}</button>
  </div>, row.slot) : null;
  return (
    <Dialog
      mobilePresentation={trust ? "sheet" : "page"}
      initialFocus={() => destination.current}
      title={recovery ? t("attachmentRestoreTitle",{value1:host.name}) : trust ? t("appVerifyThisHost") : t("appConnectToValue1", {value1: host.name})}
      close={() => {void cancel();}}
    >
      {trust ? (
        <div className="form-stack">
          <div className="host-key-icon">
            <ShieldCheck size={27} />
          </div>
          <p>{t("appThisIsYourFirstConnectionTo")}{" "}
            <strong>
              {trustHost.hostname}:{trustHost.port}
            </strong>{t("appCheckThisFingerprintAgainstTheServerThroughATrusted")}</p>
          <div className="fingerprint">
            <span>{t("appServerPublicKeySHA256")}</span>
            <code data-testid="host-key-fingerprint">{trust}</code>
          </div>
          <p className="muted">{t("appLazyshWillPinThisKeyAndRejectFutureConnections")}</p>
          {error && (
            <p className="inline-error" role="alert">
              {uiErrorText(error)}
            </p>
          )}
          <div className="dialog-actions">
            <button className="subtle-button" disabled={busy} onClick={()=>{void cancel();}}>{t("appCancel")}</button>
            <button
              className="primary-button"
              disabled={busy}
              onClick={() => void connect(true)}
            >
              {busy ? t("appConnecting") : t("appTrustKeyAndConnect")}
            </button>
          </div>
        </div>
      ) : (
        <form
          className="form-stack"
          onSubmit={(e) => {
            e.preventDefault();
            void connect();
          }}
        >
          <p ref={destination} tabIndex={-1} className="destination">
            <Server size={15} />
            {host.username}@{host.hostname}:{host.port}
          </p>
          {!recovery && <details className="connection-options" onInvalidCapture={event => { event.currentTarget.open = true; }}>
            <summary>{t('appConnectionOptions')} · {transportLabel}</summary>
            <label>{t("appTransport")}<select
              value={transport}
              disabled={busy || !!launch?.mux}
              onChange={(event) =>
                setTransport(event.target.value as TransportMode)
              }
            >
              <option value="auto">{t(entry?'defaultMuxAuto':'appAutoMoshThenETThenSSH')}</option>
              <option value="ssh">SSH</option>
              <option value="mosh" disabled={!moshAvailable}>
                Mosh{!moshAvailable ? t("appUnavailableForThisConnection") : ""}
              </option>
              <option value="et" disabled={!etAvailable || !!defaultMultiplexer}>
                Eternal Terminal
                {!etAvailable || defaultMultiplexer ? t("appUnavailableForThisConnection") : ""}
              </option>
            </select>
          </label>
            <TransportOptions mode={transport} busy={busy}
              options={{mosh:{serverPath:moshServer,portMin:moshPortMin,portMax:moshPortMax},et:{serverPath:etServer,port:etPort}}}
              change={({mosh,et}) => {setMoshServer(mosh.serverPath);setMoshPortMin(mosh.portMin);setMoshPortMax(mosh.portMax);setEtServer(et.serverPath);setEtPort(et.port);}} />
          </details>}
          {launch?.mux && <p className="security-note">{t('desktopLaunchMuxSsh')}</p>}
          {defaultMultiplexer && <p className="security-note">{t('defaultMuxConnecting',{kind:defaultMultiplexer.kind,name:defaultMultiplexer.name})} {t('defaultMuxSsh')}</p>}
          {!recovery && host.jumpHostId && (
            <fieldset>
              <legend>{t("appBastion")}{" "}
                {hosts.find((item) => item.id === host.jumpHostId)?.name ||
                  host.jumpHostId}
              </legend>
              <label>
                <input
                  type="checkbox"
                  checked={savedJump}
                  onChange={(event) => setSavedJump(event.target.checked)}
                />{t("appUseBastionSSavedCredentials")}</label>
              {savedJump ? (
                <p>{t("appConnectToTheBastionDirectlyAndSaveItsCredentials")}</p>
              ) : (
                <label>{t("appBastionPassword")}<input
                    type="password"
                    required
                    autoComplete="off"
                    value={jumpPassword}
                    onChange={(event) => setJumpPassword(event.target.value)}
                  />
                </label>
              )}
            </fieldset>
          )}
          <div
            className="segmented"
            role="group"
            aria-label={t("appAuthenticationMethod")}
          >
            <button
              type="button"
              aria-pressed={method === "password"}
              onClick={() => {setUseSavedCredentials(false);setMethod("password");}}
            >{t("appPassword")}</button>
            <button
              type="button"
              aria-pressed={method === "key"}
              onClick={() => {setUseSavedCredentials(false);setMethod("key");}}
            >{t("appPrivateKey")}</button>
          </div>
          {(savedCredentials || storedCredentials) && (
            <div>
              {savedCredentials && (
                <label>
                  <input
                    type="checkbox"
                    checked={useSavedCredentials}
                    onChange={(event) =>
                      setUseSavedCredentials(event.target.checked)
                    }
                  />{t("appUseSavedCredentials")}</label>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void invoke("forget_credentials", { hostId: host.id })
                    .then(() => {
                      setSavedCredentials(false);
                      setStoredCredentials(false);
                      setUseSavedCredentials(false);
                      setExportedIdentity("");
                    })
                    .catch((e) => {setFailure(undefined);setError(errorMessage(e));});
                }}
              >{t("appForgetSavedCredentials")}</button>
            </div>
          )}
          {host.biometricUnlock && storedCredentials && (
            <div>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  setError("");
                  setFailure(undefined);
                  const generation = ++exportGeneration.current;
                  void invoke<{ privateKey: string }>("export_saved_identity", {
                    hostId: host.id,
                  })
                    .then((result) => {
                      if (
                        alive.current &&
                        generation === exportGeneration.current
                      )
                        setExportedIdentity(result.privateKey);
                    })
                    .catch((error) => {
                      if (
                        alive.current &&
                        generation === exportGeneration.current
                      )
                        setError(errorMessage(error));
                    })
                    .finally(() => {
                      if (
                        alive.current &&
                        generation === exportGeneration.current
                      )
                        setBusy(false);
                    });
                }}
              >{t("appExportPrivateKeyWithBiometrics")}</button>
              {exportedIdentity && (
                <>
                  <label>{t("appExportedPrivateKey")}<textarea
                      readOnly
                      autoComplete="off"
                      spellCheck={false}
                      value={exportedIdentity}
                    />
                  </label>
                  <button type="button" onClick={() => setExportedIdentity("")}>{t("appHideExportedKey")}</button>
                </>
              )}
            </div>
          )}
          {useSavedCredentials ? (
            <p>{t("appCredentialsWillBeReadFromThisDeviceSSecure")}</p>
          ) : method === "password" ? (
            <label>{t("appPassword")}<input
                type="password"
                value={password}
                onChange={(e) => {setUseSavedCredentials(false);setPassword(e.target.value);}}
                autoComplete="off"
                required
              />
            </label>
          ) : (
            <>
              <label>{t("appPrivateKeyOpenSSHOrPEM")}<textarea
                  value={privateKey}
                  onChange={(e) => setPrivateKey(e.target.value)}
                  rows={7}
                  spellCheck={false}
                  autoComplete="off"
                  required
                  placeholder={t("appBEGINOPENSSHPRIVATEKEY")}
                />
              </label>
              <label>{t("appKeyPassphraseIfEncrypted")}<input
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  autoComplete="off"
                />
              </label>
              <details>
                <summary>{t("appGenerateOrInspectAnIdentity")}</summary>
                <CredentialsPanel
                  onUse={(credentials) => {
                    setPrivateKey(credentials.privateKey || "");
                    setPassphrase(credentials.passphrase || "");
                    setMethod("key");
                  }}
                />
              </details>
            </>
          )}
          <p className="security-note">
            <KeyRound size={15} />{" "}{t("appCredentialsStayInMemoryUnlessYouChooseToSave")}</p>
          {!recovery && !useSavedCredentials && (
            <label>
              <input
                type="checkbox"
                checked={rememberCredentials}
                onChange={(event) =>
                  setRememberCredentials(event.target.checked)
                }
              />{t("appSaveCredentialsOnThisDeviceAfterConnecting")}</label>
          )}
          {offerSessionChoice && <>
            <label>
              <input type="checkbox" checked={chooseSession} disabled={busy} onChange={event=>setChooseSession(event.target.checked)}/>
              {t('connectChooseMultiplexer')}</label>
            <p className="muted">{t('connectChooseMultiplexerHint')}</p>
          </>}
          {error && (
            <p className="inline-error" role="alert" data-connection-problem={failure?.problem ?? 'unclassified'}>
              {failure && failure.problem !== 'hostKey' ? <><strong>{t(connectionGuidanceKeys[failure.problem][0])}</strong>{' '}{t(connectionGuidanceKeys[failure.problem][1])}</> : uiErrorText(error)}
            </p>
          )}
          {failure?.problem === 'hostKey' && failure.fingerprint && <details key={`key-${failure.id}`}><summary>{t('connectionReviewKey')}</summary><p>{t('connectionReviewKeyHint')}</p>{failureHost?.fingerprint && <p>{t('connectionSavedKey')}: <code>{failureHost.fingerprint}</code></p>}<p>{t('connectionOfferedKey')}: <code>{failure.fingerprint}</code></p></details>}
          {failure?.detail && <details key={`detail-${failure.id}`}><summary>{t('connectionTechnicalDetails')}</summary><code>{failure.detail}</code></details>}
          <div className="dialog-actions">
            <button type="button" className="subtle-button" onClick={()=>{void cancel();}}>{t("appCancel")}</button>
            {failure && editHost && failureHost && <button type="button" className="subtle-button" disabled={busy} onClick={()=>editHost(failure.hostId ?? host.id)}>{t('appEditHost')}</button>}
            <button type="submit" className="primary-button" disabled={busy || (transport === 'auto' && !capabilitiesReady)}>
              {busy ? t("appConnecting") : t(failure ? "connectionRetry" : recovery ? "attachmentRestore" : "appConnect")}
              <ChevronRight size={16} />
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function InboxHeaderButton({open}:{open:()=>void}) {
  useUi();
  const description=useId();
  const inbox=useInbox();
  const attention=native && inbox.rows.some(row=>row.state==='needs_attention' && isUnread(row));
  return <button className="icon-button inbox-header" data-prominent={attention||!native||undefined} aria-label={t('appNotificationInbox')} aria-describedby={attention||!native?description:undefined}
    title={!native?t('settingsNativeOnly'):undefined} disabled={!native} onClick={open}>
    <Bell size={16}/>{attention && <span className="inbox-header-dot" aria-hidden="true"/>}
    {(attention || !native) && <span className="sr-only" id={description}>{t(attention?'inboxNeedsYou':'settingsNativeOnly')}</span>}
  </button>;
}

export default function App() {
  useUi();
  const locale=useClientLocale();
  return <div className="app-viewport">
    <NativeLocaleNotice state={locale} retry={()=>void nativeLocale.refresh().catch(()=>{})}/>
    <AccessShell native={native}>{registry => <WorkspaceApp registry={registry} />}</AccessShell>
  </div>;
}

function WorkspaceApp({ registry }: { registry: SessionRegistry }) {
  const herdrStatusGroups=useState<Set<string>>(()=>new Set());
  useUi();
  const hostListId = useId();
  const invoke = useProtectedInvoke();
  const [lease] = useState(captureAccess);
  const api = useMemo(() => bindProtectedApi(nativeApi, lease), [lease]);
  useClientAppearance();
  const preferencesState = usePreferences();
  const {sessionLayout,defaultSessionView='terminal',usageItem='follow',usageProvider='',gestureChords} = preferencesState;
  const navigationKeys=navigationShortcutKeys(gestureChords);
  usePrivateKeyboard();
  const shell=useRef<HTMLDivElement>(null);
  const [hosts, setHosts] = useState<Host[]>([]);
  const [browserPreview, setBrowserPreview] = useState<{sessionId:string; target:Extract<DeviceOpen,{kind:'preview'}>} | null>(null);
  const [firstRun,setFirstRun]=useState<"new"|"active"|"done">(()=>{try {const saved=localStorage.getItem("lazysh:first-run");return saved==="active" || saved==="done" ? saved : "new";} catch {return "new";}});
  const [firstRunHost,setFirstRunHost]=useState<string>();
  const [localCapability, setLocalCapability] = useState<LocalCapability>({available:false,reason:t("appCheckingLocalTerminalSupport")});
  const [localTarget, setLocalTarget] = useState('default');
  const [openingLocal, setOpeningLocal] = useState(false);
  const localOpening = useRef(false);
  const [appleUsage, setAppleUsage] = useState<Record<string,AppleUsageReport>>({});
  const [sessions, updateSessions] = useState<LiveSession[]>(() => registry.sessions);
  const [activeId, updateActiveId] = useState<string | null>(() => registry.activeId);
  function setSessions(value: LiveSession[] | ((current: LiveSession[]) => LiveSession[])) {
    registry.sessions = typeof value === 'function' ? value(registry.sessions) : value;
    updateSessions(registry.sessions);
  }
  function setActiveId(value: string | null) { registry.activeId = value; updateActiveId(value); }
  const [view, setView] = useState<View>("terminal");
  // The session whose terminal composer opened the attachment tool, so the upload returns to its draft.
  const [composerAttachment, setComposerAttachment] = useState<string | null>(null);
  useEffect(() => {if (view !== 'attachments') setComposerAttachment(null);}, [view]);
  const trail = useRef<{sessionId:string;view:View;sidebar:boolean;mode:NavigationMode}[]>([]);
  const [backCount,setBackCount] = useState(0);
  const terminalBack = useRef<{sessionId:string;close:()=>boolean}|null>(null);
  const [terminalHasBack,setTerminalHasBack] = useState(false);
  const bindTerminalBack = useCallback((sessionId:string,close:(()=>boolean)|null)=>{
    if(close)terminalBack.current={sessionId,close};
    else if(terminalBack.current?.sessionId===sessionId)terminalBack.current=null;
    setTerminalHasBack(terminalBack.current!==null);
  },[]);

  const [editor, setEditor] = useState<Host | "new" | null>(null);
  const [editorMux,setEditorMux]=useState(false);
  const [connectingHost, setConnectingHost] = useState<Host | null>(null);
  // A connection started from a phone home row shows its progress there, then offers what runs on the host.
  const [rowHost,setRowHost]=useState<Host|null>(null);
  const [rowSlot,setRowSlot]=useState<HTMLElement|null>(null);
  const [connectedOffer,setConnectedOffer]=useState<string|null>(null);
  const fromRow=!!connectingHost && rowHost===connectingHost;
  const [fileRecovery,setFileRecovery]=useState<{sessionId:string;host:Host;current?:()=>boolean;restored:()=>void}|null>(null);
  const [hostLaunch, setHostLaunch] = useState<DesktopHostLaunch>();
  const [muxLaunch, setMuxLaunch] = useState<DesktopMuxRequest>();
  // Capabilities belong to the connection that performed discovery.
  const [muxTools, setMuxTools] = useState<Record<string, MultiplexerTool[]>>({});
  const [deleting, setDeleting] = useState<Host | null>(null);
  const [error, setError] = useState<UiErrorCause>("");
  const [search, setSearch] = useState("");
  const [palette, setPalette] = useState(false);
  const [switcher, setSwitcher] = useState(false);
  // The terminal the user just opened to type in, by connecting to it or attaching it: the one activation that may raise the soft keyboard, until another terminal or view takes over.
  const [typingTerminal, setTypingTerminal] = useState<string|null>(null);
  usePaletteShortcut(() => setPalette(true));
  const [pushSettings, setPushSettings] = useState(false);
  const [preferences, setPreferencesOpen] = useState(false);
  const [voiceBusy,setVoiceBusy] = useState(false);
  const [cloudSettingsBusy,setCloudSettingsBusy] = useState(false);
  const [preferencesInitialPage,setPreferencesInitialPage]=useState<string>();
  const [companionInstallRequest,setCompanionInstallRequest]=useState<{sessionId:string;sequence:number}>();
  function setPreferences(open:boolean) {if(!open){setPreferencesInitialPage(undefined);setCompanionInstallRequest(undefined);setAgentSettingsActive(false);}setPreferencesOpen(open);}
  const [agentSettingsTarget]=useState(()=>document.createElement('div'));
  const setAgentSettingsTarget=useCallback((parent:HTMLDivElement|null)=>{if(parent)parent.appendChild(agentSettingsTarget);else agentSettingsTarget.remove();},[agentSettingsTarget]);
  const [agentSettingsActive,setAgentSettingsActive]=useState(false);
  const agentSettingsChanged=useCallback((page:string|undefined)=>setAgentSettingsActive(page==='agents'),[]);
  const [agentImages, setAgentImages] = useState(storedImages);
  const [terminalControlsTarget,setTerminalControlsTarget] = useState<HTMLDivElement|null>(null);
  const [bottomMenuTarget,setBottomMenuTarget] = useState<HTMLDivElement|null>(null);
  const [consentTarget,setConsentTarget] = useState<HTMLDivElement|null>(null);
  const [themeLinkTarget,setThemeLinkTarget] = useState<HTMLDivElement|null>(null);
  const [sync, setSync] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [mobileTools, setMobileTools] = useState(false);
  const [about, setAbout] = useState(false);
  const [inbox, setInbox] = useState<"inbox"|"usage"|false>(false);
  const [previousWorkspace, setPreviousWorkspace] = useState(() => registry.sessions.length ? [] : readWorkspace());
  const [restoring, setRestoring] = useState(false);
  /** Saved rmux sessions that are gone from their host, each waiting for the person to recreate it or let it go. */
  const [recreateOffers, setRecreateOffers] = useState<{intent: SessionIntent; host: Host}[]>([]);
  const [restoreDetails, setRestoreDetails] = useState(false);
  const restoringRef = useRef(false);
  const mounted = useRef(true);
  const restoringSessions = useRef(new PendingSessions());
  const [sidebar, setSidebar] = useState(false);
  const [wideSidebar,setWideSidebar]=useState(()=>typeof window.matchMedia==='function'?!window.matchMedia('(max-width: 600px)').matches:true);
  const [wideBoard,setWideBoard]=useState(()=>typeof window.matchMedia==='function' && window.matchMedia('(min-width: 1100px)').matches);
  const [navigation,setNavigation]=useState<Record<string,{mode:NavigationMode;agents:boolean}>>({});
  const [filesTarget,setFilesTarget]=useState<{sessionId:string;path:string;view:'files'|'diff'}>();
  const navigationOwner=useRef({sessionId:null as string|null,agents:false,activity:false});
  const historyNavigationIntent=useRef(0);
  const historyNavigationGeneration=historyNavigationIntent.current;
  const agentDrawerReceipt=useRef<HerdrContentReceipt|undefined>(undefined);
  const agentDrawerOffset=useRef<Readonly<{source:LiveSession;mode:NavigationMode;entry:object;context:typeof trail.current[number];returning:boolean;server:string;receipt:object;top:number}>|undefined>(undefined);
  const herdrNavigationIntent=useRef<{source:string;destination?:string;navigation:{mode:NavigationMode;agents:boolean}|undefined}|null>(null);
  useEffect(()=>{const changed=()=>{if(document.hidden)herdrNavigationIntent.current=null;};document.addEventListener('visibilitychange',changed);return()=>document.removeEventListener('visibilitychange',changed);},[]);
  const pickerOwner=useRef({source:'',visible:false,revision:0});
  const [pickerState,setPickerState]=useState<{owner:object;busy:boolean}>();
  const navigationRef=useRef<HTMLElement>(null),navigationTrigger=useRef<HTMLButtonElement>(null);
  const agentScroll=useRef<HTMLDivElement>(null),liveAgentContent=useRef<HTMLDivElement>(null),reportedAgentContent=useRef<HTMLDivElement>(null);
  const agentContentId=useId();
  const [agentSections,setAgentSections]=useState<Record<string,'live'|'activity'>>({});
  const agentSectionPositions=useRef(new WeakMap<LiveSession,{entry:object;receipt:object|undefined;live:number;activity:number}>());
  const agentSectionFocus=useRef<{source:LiveSession;entry:object;section:'live'|'activity'}|undefined>(undefined);
  useEffect(()=>{
    if(typeof window.matchMedia!=='function')return;
    const media=window.matchMedia('(max-width: 600px)');
    const changed=()=>setWideSidebar(!media.matches);changed();media.addEventListener('change',changed);
    return()=>media.removeEventListener('change',changed);
  },[]);
  useEffect(()=>{
    if(typeof window.matchMedia!=='function')return;
    const media=window.matchMedia('(min-width: 1100px)');
    const changed=()=>setWideBoard(media.matches);changed();media.addEventListener('change',changed);
    return()=>media.removeEventListener('change',changed);
  },[]);
  useEffect(()=>{
    if(wideSidebar || !sidebar)return;
    navigationRef.current?.querySelector<HTMLButtonElement>('.workspace-destination-heading > button, .brand:not([hidden]) .sidebar-close')?.focus();
    const openedOn=currentView.current.activeId;
    const keydown=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setSidebar(false);}
      else cycleFocus(event,focusableWithin(navigationRef.current));
    };
    const node=navigationRef.current;node?.addEventListener('keydown',keydown);
    return()=>{node?.removeEventListener('keydown',keydown);/* Choosing another session closes the menu too; its terminal keeps the focus then. */if(currentView.current.activeId===openedOn && window.matchMedia?.('(max-width: 600px)').matches)navigationTrigger.current?.focus();};
  },[sidebar,wideSidebar]);
  const [loaded, setLoaded] = useState(!native);
  useEffect(()=>{
    const live=new Set(sessions.filter(session=>session.connected).map(session=>session.id));
    setNavigation(previous=>Object.keys(previous).every(id=>id==='' || live.has(id))?previous:Object.fromEntries(Object.entries(previous).filter(([id])=>id==='' || live.has(id))));
  },[sessions]);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const hostsRef = useRef(hosts);
  hostsRef.current = hosts;
  // A sign-in the host started asks here; its tunnels end with their session, so its requests go too.
  useEffect(() => onAuthHint(({sessionId, hint}) => {
    const session = sessionsRef.current.find(item => item.id === sessionId);
    if (session && !session.local) signIn.hint({sessionId, hostId: session.hostId, hostName: hostsRef.current.find(host => host.id === session.hostId)?.name ?? session.destination}, hint);
  }), []);
  useEffect(() => signIn.retain(new Set(sessions.filter(session => session.connected && !session.disposed).map(session => session.id))), [sessions]);
  // The host's browser requests are read for each remote session whose host is not set to Never (also when its choice changes).
  const authPolicy = useAuthPolicy();
  useEffect(() => browserWatches.sync(sessions.filter(session => !session.disposed).map(session => ({id: session.id, hostId: session.hostId, hostName: hostsRef.current.find(host => host.id === session.hostId)?.name ?? session.destination, connected: session.connected, ...session.local ? {local: true as const} : {}}))), [sessions, authPolicy]);
  useEffect(() => () => browserWatches.stopAll(), []);
  useRepairAfterCompanionUpdate();
  const [reportedHistory,setReportedHistory]=useState<ReportedHistorySource>();
  const currentView = useRef({activeId,view});
  currentView.current = {activeId,view};
  const closingSessions=useRef(new Set<string>());
  const [closingIds,setClosingIds]=useState<string[]>([]);
  useEffect(()=>{
    setReportedHistory(source=>source && (source.sessionId!==activeId || view!=='chat' || !source.lease.current())?undefined:source);
  },[activeId,view]);
  useEffect(()=>{setTypingTerminal(id=>id!==activeId || view!=='terminal'?null:id);},[activeId,view]);
  // Keep the last opened Chat reader mounted behind other views of its session, so returning
  // from the terminal or a tool keeps its messages, reading position and unsent draft.
  // A reader opened from reported history still retires when its view is left.
  const [keptChat,setKeptChat]=useState<{sessionId:string;generation:number;reported:boolean}>();
  // Terminal | Agent | Both per session. Both views stay mounted once shown; the choice only changes visibility.
  const [viewChoices,setViewChoices]=useState(readSessionViews);
  const [agentMounted,setAgentMounted]=useState<string[]>([]);
  const [wideSession,setWideSession]=useState(false);
  const sessionBodyObserver=useRef<ResizeObserver|null>(null);
  const sessionBody=useRef<HTMLDivElement|null>(null);
  const gestureSurface=useRef<HTMLDivElement|null>(null);
  const measureSessionBody=useCallback((element:HTMLDivElement|null)=>{
    sessionBodyObserver.current?.disconnect();sessionBodyObserver.current=null;
    sessionBody.current=element;
    if(!element)return;
    const measure=()=>setWideSession(element.clientWidth>=bothMinWidth);
    measure();
    if(typeof ResizeObserver!=='undefined')(sessionBodyObserver.current=new ResizeObserver(measure)).observe(element);
  },[]);
  function canStartNativeCodex(session:LiveSession) {
    return native&&session.id.startsWith('local:')&&(session.target??'default')==='default'
      && /Linux/i.test(navigator.userAgent)&&!/Android/i.test(navigator.userAgent);
  }
  /** A local session shows Agent view once its target runs the companion. Its launch options are scoped separately. */
  function agentViewOffered(session:LiveSession) {return !!session.launchDraft?.text || (session.connected && (!session.local || localView(localCapability,'agents',session.target)));}
  function sessionViewOf(session:LiveSession):SessionView {
    if(!agentViewOffered(session))return 'terminal';
    const chosen=viewChoices[sessionViewKey(session)] ?? defaultSessionView;
    return chosen==='both' && !wideSession ? 'agent' : chosen;
  }
  const sessionViewOfRef=useRef(sessionViewOf);sessionViewOfRef.current=sessionViewOf;
  function chooseSessionView(session:LiveSession,next:SessionView) {
    // Showing the terminal again is not a request to type: no soft keyboard, so the remote pane keeps its size.
    setTypingTerminal(null);
    setViewChoices(choices=>saveSessionView(choices,sessionViewKey(session),next));
  }
  useEffect(()=>{
    setKeptChat(kept=>view==='chat' && activeId ? kept?.sessionId===activeId ? kept : {sessionId:activeId,generation:(kept?.generation??0)+1,reported:false}
      : kept?.reported ? {...kept,sessionId:''} : kept);
  },[activeId,view]);
  function openReportedHistory(source:ReportedHistorySource,expectedNavigation:number) {
    if(!mounted.current || expectedNavigation!==historyNavigationIntent.current || !source.lease.current() || currentView.current.activeId!==source.sessionId || !navigationOwner.current.activity
      || !sessionsRef.current.some(session=>session.id===source.sessionId && session.connected && !session.local))return;
    // Entering Chat with reported history opens a fresh reader for it, as before.
    if(currentView.current.view!=='chat')setKeptChat(kept=>({sessionId:source.sessionId,generation:(kept?.generation??0)+1,reported:true}));
    setReportedHistory(source);visitView('chat');
  }
  const directContext = useRef({sessionId:activeId,generation:0});
  if(directContext.current.sessionId!==activeId)
    directContext.current={sessionId:activeId,generation:directContext.current.generation+1};
  const directGeneration=directContext.current.generation;
  const directBlocked=closingSessions.current.has(activeId ?? "");
  function deliverDictation(request: DirectDictation): Promise<void> {
    const data = dictationInput(request.text,request.autoSend);
    const live = sessionsRef.current.find(session=>session.id===request.sessionId && session.connected);
    if (!mounted.current || !live || currentView.current.activeId!==request.sessionId
      || currentView.current.view!=='voice' || document.visibilityState!=='visible'
      || directBlocked || closingSessions.current.has(request.sessionId)
      || directContext.current.generation!==directGeneration || !request.claim())
      return Promise.reject(new LocalUiError("appDirectDictationCancelledBecauseThisSessionIsNoLonger"));
    return api.write(live.id,data);
  }
  function pasteAttachmentPath(request:AttachmentPathPaste):Promise<void>{
    const live=sessionsRef.current.find(session=>session.id===request.sessionId&&session.connected&&!session.disposed);
    if(!mounted.current||!lease.current()||!live||live!==active||currentView.current.activeId!==request.sessionId
      ||currentView.current.view!=='attachments'||document.visibilityState!=='visible'||closingSessions.current.has(request.sessionId))
      return Promise.reject(new LocalUiError('attachmentPasteUnavailable'));
    const data=attachmentTerminalInput(request.path,live.adapter.modes().bracketedPaste);
    if(!request.claim())return Promise.reject(new LocalUiError('attachmentPasteUnavailable'));
    return api.write(live.id,data);
  }
  /** The user's choice to move a native session to xterm.js; the engine line and the pane follow the session. */
  function leaveNativeEngine(session: LiveSession) {
    session.leaveNative?.().then(carried => { if (!carried) setError(t('terminalEngineSwitchLost')); }, error => setError(errorMessage(error)));
  }
  function openTerminalAttachments(session: LiveSession, target?: 'composer') {
    if(!mounted.current || !lease.current() || currentView.current.activeId!==session.id
      || currentView.current.view!=='terminal' || document.visibilityState!=='visible'
      || (session.local && !localView(localCapability,'attachments',session.target)) || !session.connected || session.disposed || closingSessions.current.has(session.id)
      || !sessionsRef.current.includes(session))return;
    visitView('attachments');
    setComposerAttachment(target==='composer' ? session.id : null);
  }
  function addComposerAttachment(path: string, uploaded: UploadedAttachment) {
    const sessionId=composerAttachment;
    const live=sessionsRef.current.find(session=>session.id===sessionId&&session.connected&&!session.disposed);
    if(!sessionId||!mounted.current||!lease.current()||!live||live!==active||currentView.current.activeId!==sessionId
      ||currentView.current.view!=='attachments'||closingSessions.current.has(sessionId))return;
    stageComposerAttachment(sessionId,{path,...uploaded});
    returnToContext(true);
  }
  // A returning or switched network may leave plain SSH routes dead without an EOF; ask them to answer now.
  const online = useNetworkOnline(()=>{
    const ids=sessionsRef.current.filter(session=>session.connected && !session.local && !session.disposed && !session.mosh && !session.et).map(session=>session.id);
    if(ids.length)void api.probeConnections(ids).catch(()=>{});
  });
  const [,setRecoveryRevision] = useState(0);
  const recoveryAttempt = useRef<(id:string)=>Promise<RecoveryOutcome>>(async()=>({retry:false}));
  const [recovery] = useState(()=>new ConnectionRecovery({
    attempt:id=>recoveryAttempt.current(id),
    changed:()=>setRecoveryRevision(value=>value+1),
    online:()=>navigator.onLine!==false,
  }));
  const [signInRecovery,setSignInRecovery]=useState<{sessionId:string;host:Host;intent:SessionIntent}|null>(null);
  useEffect(()=>()=>recovery.dispose(),[recovery]);
  useEffect(()=>recovery.networkChanged(online),[online,recovery]);
  // Saved credentials reconnect silently; a host that needs a prompt waits for Retry now.
  const silentReconnect=(host:Host)=>!!host.credentialsStored && !host.biometricUnlock;
  useEffect(()=>{
    for(const session of sessions) {
      if(session.connected || !session.lost || session.local || session.disposed || recovery.has(session.id) || closingSessions.current.has(session.id))continue;
      const host=hosts.find(item=>item.id===session.hostId);
      if(!host)continue;
      recovery.start(session.id,silentReconnect(host),host.credentialsStored?'recoveryConfirmToReconnect':'recoverySignInToReconnect');
    }
  },[sessions,hosts,recovery]);
  /** Puts a fresh connection in the lost tab's place, keeping its position, focus and navigation; false once that tab is gone. */
  function replaceLostSession(lost: LiveSession, fresh: LiveSession) {
    if(!mounted.current || closingSessions.current.has(lost.id) || !sessionsRef.current.includes(lost))return false;
    const next=sessionsRef.current.map(session=>session===lost?fresh:session);
    // The lost terminal's input disappears with it: its keyboard, if open, passes to the reconnected one.
    carryKeyboard();
    sessionsRef.current=next;setSessions(next);
    adoptRetained(fresh);
    setNavigation(previous=>previous[lost.id]?{...previous,[fresh.id]:previous[lost.id]}:previous);
    if(currentView.current.activeId===lost.id)setActiveId(fresh.id);
    recovery.cancel(lost.id);
    disposeTerminal(lost);
    persistWorkspace(next);
    return true;
  }
  recoveryAttempt.current=async id=>{
    const lost=sessionsRef.current.find(session=>session.id===id);
    const host=hosts.find(item=>item.id===lost?.hostId);
    if(!lost || !host || !mounted.current || !lease.current())return {retry:false,hint:'appConnectionClosed'};
    const intent=sessionIntent(lost);
    if(!host.credentialsStored){setSignInRecovery({sessionId:id,host,intent});return {retry:false,hint:'recoverySignInToReconnect'};}
    const owned=new PendingSessions();
    const fresh=await openSavedIntent(intent,host,owned);
    if(!replaceLostSession(lost,fresh)) {
      await owned.closeAll().catch(()=>{});disposeTerminal(fresh);
      return {retry:false,hint:'appConnectionClosed'};
    }
    owned.clear();
    return 'reconnected';
  };
  /** A sign-in from the lost banner replaces that tab; if it was closed meanwhile the session opens as a new tab. */
  function signedInAfterLoss(id: string, fresh: LiveSession) {
    setSignInRecovery(null);
    const lost=sessionsRef.current.find(session=>session.id===id);
    if(lost && replaceLostSession(lost,fresh))void loadHosts();
    else sessionConnected(fresh);
  }
  const active = sessions.find((session) => session.id === activeId);
  // The approval a Watch review asked for; dropped on a session change so returning does not replay it.
  const [reviewFocus, setReviewFocus] = useState<{id:string}>();
  useEffect(()=>setReviewFocus(undefined),[activeId]);
  useEffect(() => {
    if (browserPreview && (browserPreview.sessionId !== active?.id || view !== 'preview' || !active.connected)) setBrowserPreview(null);
  }, [browserPreview, active?.id, active?.connected, view]);
  const saveFirstRun=useCallback((next:"active"|"done")=>{setFirstRun(next);try {localStorage.setItem("lazysh:first-run",next);} catch { /* Keep progress for this session. */ }},[]);
  useEffect(()=>{if(native && loaded && firstRun==="new" && hosts.length===0)saveFirstRun("active");},[native,loaded,hosts.length,firstRun,saveFirstRun]);
  const finishFirstRun=useCallback(()=>saveFirstRun("done"),[saveFirstRun]);
  const firstRunCard=firstRun==="active" && <FirstRunGate hosts={hosts} companionHostId={firstRunHost} connected={!!active?.connected && !active.local} native={native} done={finishFirstRun} addHost={()=>setEditor("new")} connectHost={()=>setPalette(true)} openCompanion={()=>{if(active)showAgentSetup(active);}} openInbox={()=>setInbox("inbox")}/>;
  /** Sessions, Jump To and the multiplexer tools: every connected SSH session, and a local one whose target reports a multiplexer. */
  const hostMultiplexers=!!active?.connected && (!active.local || localMultiplexers(localCapability,active.target) || (view==='sessions' && muxLaunch?.sessionId===active.id));
  useEffect(()=>{
    if(!native || !active?.connected || !hostMultiplexers)return;
    let current=true;
    const sessionId=active.id;
    const tmuxServer=isTmuxFamily(active.attached?.kind) ? active.attached.tmuxServer : undefined;
    void invoke<{tools?:MultiplexerTool[]}>('multiplexer_tree',{sessionId,...(tmuxServer && tmuxServer!=='default'?{tmuxServer}:{})}).then(tree=>{
      if(current && lease.current() && Array.isArray(tree?.tools))setMuxTools(value=>({...value,[sessionId]:tree.tools!}));
    }).catch(()=>{});
    return()=>{current=false;};
  },[active?.id,active?.connected,hostMultiplexers,invoke,lease]);
  // Phones in a session trade the top bar for the side menu: the navigation page, which `sidebar` opens full screen.
  // Switching the gesture off in Preferences, or screen-reader mode, keeps the top bar: no gesture-only access.
  const leftMenuGesture=useEdgeGestureMode('leftMenu')==='gesture';
  const sideMenuMode=useSideMenuMode(!!active,!wideSidebar) && leftMenuGesture;
  // The action bar is opt-in; a gesture that is off, or screen-reader mode, brings it back so no action is left unreachable.
  const viewSwitchMode=useEdgeGestureMode('viewSwitch'), bottomMenuMode=useEdgeGestureMode('bottomMenu'), showActionBar=useShowActionBar();
  const actionBarWanted=showActionBar || !leftMenuGesture || viewSwitchMode==='buttons' || bottomMenuMode==='buttons';
  const activeSessionView = active ? sessionViewOf(active) : 'terminal';
  const [agentFull,setAgentFull]=useState(readAgentFull);
  const fullAgent=agentFull && view==='terminal' && activeSessionView==='agent';
  const toggleAgentFull=()=>{const next=!agentFull;saveAgentFull(next);setAgentFull(next);};
  useEffect(()=>{if(active && activeSessionView!=='terminal')setAgentMounted(ids=>ids.includes(active.id)?ids:[...ids,active.id]);},[active,activeSessionView]);
  // A closed session's id never comes back.
  useEffect(()=>{setAgentMounted(ids=>ids.every(id=>sessions.some(session=>session.id===id))?ids:ids.filter(id=>sessions.some(session=>session.id===id)));},[sessions]);
  const navigationState=useRef(navigation);navigationState.current=navigation;
  const remoteActive=!!active?.connected && !active.local;
  const managedHerdrHere=!!active?.connected && !!active.local && localManagedHerdr(localCapability,active.target);
  const localHerdr=!!active?.connected && !!active.local && (active.target??'default')==='default' && localTool(localCapability,'herdr',active.target)===true;
  /** The Agents board, transcripts and usage run through the companion: the host's for a remote session, this device's for a local one that has it. */
  const companionActive=!!active?.connected && (!active.local || localView(localCapability,'agents',active.target));
  // The status bar's usage item follows the agent in the current pane unless Preferences pin an account or hide it; the pane is read only while the item has a box on screen.
  const [usageBarShown,setUsageBarShown]=useState(false);
  const paneAgent=useCurrentPaneAgent(active?.id??null,native&&companionActive?active?.attached:undefined,usageBarShown&&usageItem==='follow');
  const accountUsage=useAccountUsage(active?.connected ? active.id : null,usageItem!=='hidden'||view==='usage'||inbox==='usage',usageTarget(usageItem,usageProvider,paneAgent));
  /** The inbox follows every connected session that has a companion; one poll serves all sessions of a host key. */
  const inboxSessions=sessions.filter(session=>!session.local || localView(localCapability,'agents',session.target));
  const inboxSessionsRef=useRef(inboxSessions);inboxSessionsRef.current=inboxSessions;
  /** Every connected remote host, for the Agents board that merges them. */
  const boardHosts=sessions.filter(session=>session.connected && !session.local).map(session=>({sessionId:session.id,hostKey:session.hostId,hostLabel:hosts.find(host=>host.id===session.hostId)?.name ?? session.destination}));
  // A connected remote session on a phone lists Agents, Workspaces, Connections and opens on Agents; with no such connection Connections leads.
  const agentsFirst=companionActive && !wideSidebar;
  const navigationEntry=navigation[activeId??'']??{mode:agentsFirst?'agents' as const:'connections' as const,agents:false};
  const pendingMuxRequest=view==='sessions' && muxLaunch?.sessionId===activeId;
  const agentsNavigationUnavailable=pendingMuxRequest || !companionActive;
  const compactTerminal=!!active && !wideSidebar && view==='terminal';
  const hostBrowserOffered=useHostBrowserOffered(remoteActive ? active.id : undefined,active?.hostId);
  const sessionViews=active ? views().filter(({id})=>(!active.local || localView(localCapability,id,active.target)) && (id!=='hostBrowser' || (remoteActive && hostBrowserOffered))) : [];
  // Once opened, the Host browser keeps running, paused while another tool shows, until the session changes or the switch goes off.
  const [hostBrowserKept,setHostBrowserKept]=useState<string>();
  useEffect(()=>{setHostBrowserKept(kept=>view==='hostBrowser' && active ? active.id : kept===active?.id ? kept : undefined);},[view,active?.id]);
  useEffect(()=>{if(view==='hostBrowser' && !(remoteActive && hostBrowserOffered))setView('terminal');},[view,remoteActive,hostBrowserOffered]);
  // A tap on "Open in host browser" shows the Host browser, which loads that page: a new start, or a restart of a running one.
  const [hostBrowserOpen,setHostBrowserOpen]=useState<{sessionId:string;url:string;id:number}>();
  useEffect(()=>onHostBrowserOpenRequest(request=>{
    if(request.sessionId!==active?.id || !remoteActive || !hostBrowserOffered)return false;
    setHostBrowserOpen(before=>({...request,id:(before?.id??0)+1}));setView('hostBrowser');return true;
  }),[active?.id,remoteActive,hostBrowserOffered]);
  const voiceReady=sessionViews.some(tool=>tool.id==='voice');
  const primaryToolIds:View[]=['terminal','agents','files','sessions','usage','attachments'];
  const primaryTools=primaryToolIds.flatMap(id=>sessionViews.filter(tool=>tool.id===id));
  const secondaryTools=sessionViews.filter(tool=>!primaryToolIds.includes(tool.id));
  /** A choice in a tools surface ends the visit: the sheet and the side menu page both close. */
  const closeTools=()=>{setMobileTools(false);setSidebar(false);};
  const toolButton=(className?:string)=>({id,label,Icon}:ReturnType<typeof views>[number])=>{
    return <button type="button" key={id} className={className} title={label} aria-current={(id==='agents'?agentsVisible:view===id)?'page':undefined} disabled={id==='agents'&&agentsNavigationUnavailable} onClick={()=>{closeTools();if(id==='agents')showNavigation('agents');else visitView(id);}}><Icon size={16}/><span>{label}</span></button>;
  };
  const mobileToolButton=toolButton();

  const sidebarShown=wideSidebar || sidebar;
  const otherDialogOpen=!!fileRecovery || !!editor || !!connectingHost || !!deleting || palette || switcher || pushSettings || preferences || sync || sharing || mobileTools || about || !!inbox;
  // The first-run tour opens over the first connected phone session only (remote, like the Agent view swipe): never on desktop, the connection list, over another dialog or with every gesture off.
  const touchScreen=useTouchScreen(),gesturePhone=!wideSidebar && touchScreen;
  const tourNotes=gestureTourNotes(preferencesState,useShowTopBar());
  const gestureTour=useGestureTour(!!active?.connected && !active.local && gesturePhone && !otherDialogOpen && gestureTourUseful(tourNotes));
  // The tour is a dialog like the others: no edge swipe acts behind it.
  const navigationCovered=otherDialogOpen || gestureTour.open;
  // Phones in a connected session swipe between the terminal and the Agent view; the Terminal|Agent buttons stay.
  const swipeEnabled=useEdgeGestureMode('viewSwitch')==='gesture' && !!active && agentViewOffered(active) && view==='terminal' && !wideSidebar && !sidebar && !navigationCovered;
  const swipeFrom=useViewSwipe({enabled:swipeEnabled,scope:active?.id??'',page:activeSessionView==='terminal'?'terminal':'agent',body:sessionBody,target:gestureSurface,onSwitch:page=>{if(active)chooseSessionView(active,page);}});
  // The Agent view is fetched before the first swipe, so it arrives with the finger.
  useEffect(()=>{if(swipeEnabled)void import("./AgentView");},[swipeEnabled]);
  useEffect(()=>{if(active && swipeFrom)setAgentMounted(ids=>ids.includes(active.id)?ids:[...ids,active.id]);},[active,swipeFrom]);
  // A dialog over the page takes the swipes, so a drag never moves the page under it.
  useSideMenuGestures({shell,menu:navigationRef,enabled:sideMenuMode && !navigationCovered,open:sidebar,onOpen:openNavigation,onClose:()=>setSidebar(false)});
  const agentSection=agentSections[activeId??'']??'live';
  const agentsVisible=sidebarShown && !navigationCovered && companionActive && navigationEntry.mode==='agents';
  const boardFocusReturn=useRef<HTMLElement|null>(null);
  useEffect(()=>{
    const agentsMode=navigationRef.current?.querySelector<HTMLButtonElement>('[data-workspace-mode=agents]');
    if(wideBoard && agentsVisible && view==='terminal'){
      const focused=document.activeElement;
      if(shell.current?.querySelector('main')?.contains(focused)){boardFocusReturn.current=focused as HTMLElement;agentsMode?.focus();}
      return;
    }
    // A toggle (chord, swipe) leaves focus on the Agents button the board took it to: hand it back to the terminal.
    const previous=boardFocusReturn.current;boardFocusReturn.current=null;
    if(previous?.isConnected && agentsMode && document.activeElement===agentsMode)previous.focus();
  },[wideBoard,agentsVisible,view]);
  const herdrNavigationVisible=sidebarShown && !navigationCovered && (remoteActive || localHerdr) && navigationEntry.mode!=='connections' && !pendingMuxRequest;
  const savedAgentOffset=agentDrawerOffset.current;
  if(savedAgentOffset && (!lease.current() || savedAgentOffset.source!==active || savedAgentOffset.mode!==navigationEntry.mode || (!savedAgentOffset.returning && savedAgentOffset.entry!==navigationEntry)
    || wideSidebar || !(remoteActive || localHerdr) || closingSessions.current.has(savedAgentOffset.source.id) || (view==='terminal' && !sidebar)))agentDrawerOffset.current=undefined;
  useLayoutEffect(()=>{
    const saved=agentDrawerOffset.current;
    if(saved?.returning && agentsVisible && !wideSidebar && lease.current() && !document.hidden
      && saved.source===active && saved.mode===navigationEntry.mode && navigationState.current[active.id]===navigationEntry)
      agentDrawerOffset.current={...saved,entry:navigationEntry,returning:false};
  },[active,agentsVisible,wideSidebar,lease,navigationEntry]);
  function agentContentSettled(receipt:HerdrContentReceipt) {
    if(!active || !agentsVisible || wideSidebar || !lease.current() || document.hidden
      || receipt.host!==active.id || receipt.mode!==navigationEntry.mode || navigationState.current[active.id]!==navigationEntry)return;
    agentDrawerReceipt.current=receipt;
    const saved=agentDrawerOffset.current;
    if(!saved)return;
    if(saved.returning){agentDrawerOffset.current={...saved,entry:navigationEntry,returning:false};}
    if(saved.source!==active || (!saved.returning && saved.entry!==navigationEntry) || saved.mode!==receipt.mode || saved.server!==receipt.server){agentDrawerOffset.current=undefined;return;}
    if(receipt.failed){agentDrawerOffset.current=undefined;return;}
    if(saved.receipt===receipt.identity)return;
    agentDrawerOffset.current=undefined;
    const scroller=agentScroll.current;
    if(scroller)scroller.scrollTop=saved.top;
  }
  const herdrIntent=herdrNavigationIntent.current;
  if(herdrIntent && (view!=='terminal' || !herdrNavigationVisible || (activeId!==herdrIntent.source && activeId!==herdrIntent.destination) || navigation[activeId??'']!==herdrIntent.navigation))herdrNavigationIntent.current=null;
  navigationOwner.current={sessionId:activeId,agents:agentsVisible,activity:agentsVisible&&agentSection==='activity'};
  // Jump To lists windows for tmux and bound RMUX displays, or tabs for Zellij.
  const jumpKind=active?.attached?.kind;
  const jumpSupported=!!muxTools[active?.id ?? '']?.some(tool=>tool.kind===jumpKind && (jumpKind==='zellij' ? !tool.missing.includes('tree') : isTmuxFamily(jumpKind) && !tool.missing.includes('jump')));
  const pickerVisible=sidebarShown && !navigationCovered && hostMultiplexers && navigationEntry.mode==='workspaces' && jumpSupported && view!=='sessions';
  if(pickerOwner.current.source!==(activeId??'') || pickerOwner.current.visible!==pickerVisible)
    pickerOwner.current={source:activeId??'',visible:pickerVisible,revision:pickerOwner.current.revision+1};
  const currentPickerOwner=pickerOwner.current;
  const pickerInFlight=pickerVisible && (pickerState?.owner!==currentPickerOwner || pickerState.busy);
  /** Returns false when the current connection cannot show `mode`. */
  function showNavigation(mode:NavigationMode):boolean {
    agentDrawerOffset.current=undefined;
    if(mode==='agents'?agentsNavigationUnavailable:mode==='workspaces'&&pendingMuxRequest)return false;
    const id=activeId??'';
    setNavigation(previous=>({...previous,[id]:{mode,agents:mode==='agents'||previous[id]?.agents===true}}));
    if(mode!=='connections'){if(view!=='terminal')rememberContext();setView('terminal');}
    setSidebar(true);
    return true;
  }
  /** The menu button's first visit to a live remote session starts on Agents; later visits keep the tab the last one left. */
  function openNavigation() {if(!(agentsFirst && !navigation[activeId??''] && showNavigation('agents')))setSidebar(true);}
  /** Leaves Agents or Workspaces for the terminal, as the destination heading's back control does. */
  function returnToTerminal(focusConnections:boolean) {
    if(wideSidebar){showNavigation('connections');if(focusConnections)navigationRef.current?.querySelector<HTMLButtonElement>('[data-workspace-mode=connections]')?.focus();}
    else setSidebar(false);
    setView('terminal');
  }
  /**
   * Shortcuts, gestures and toolbar keys open a view for the current connection, or return to the terminal when it is open.
   * Returns false when nothing changed, so an unclaimed chord still reaches the shell.
   */
  function toggleNavigation(mode:NavigationShortcut):boolean {
    if(!active || navigationCovered)return false;
    if(sidebarShown && view==='terminal' && navigationEntry.mode===mode){returnToTerminal(false);return true;}
    return showNavigation(mode);
  }
  const latestNavigationToggle=useRef(toggleNavigation);latestNavigationToggle.current=toggleNavigation;
  useCapturedShortcut(event=>navigationShortcut(event,navigationKeys),toggleNavigation);
  const toggleAgentView=()=>{
    if(!active || !agentViewOffered(active) || view!=='terminal' || navigationCovered)return false;
    chooseSessionView(active,activeSessionView==='terminal'?'agent':'terminal');
    return true;
  };
  const latestAgentViewToggle=useRef(toggleAgentView);latestAgentViewToggle.current=toggleAgentView;
  // An Agent view file card asks for its file in the Files view, or its change in the Diff view; only a host whose tool is available can show it.
  const latestOpenFile=useRef((_path:string,_view:'files'|'diff')=>{});
  latestOpenFile.current=(path,view)=>{
    if(!active?.connected || (active.local && !localView(localCapability,view,active.target)))return;
    setFilesTarget({sessionId:active.id,path,view});visitView(view);
  };
  useCapturedShortcut(agentViewShortcut,toggleAgentView);
  function showAgentSetup(source:LiveSession, install=false) {
    if(!mounted.current || !lease.current() || document.hidden || source.disposed || !source.connected || closingSessions.current.has(source.id)
      || sessionsRef.current.find(session=>session.id===currentView.current.activeId)!==source)return;
    if(install)setCompanionInstallRequest(previous=>({sessionId:source.id,sequence:(previous?.sequence??0)+1}));
    setPreferencesInitialPage('agents');
    setPreferences(true);
  }
  function jumpAgentContent(section:'live'|'activity') {
    const scroller=agentScroll.current,target=section==='live'?liveAgentContent.current:reportedAgentContent.current;
    if(!active || !agentsVisible || !lease.current() || !scroller || !target)return;
    agentDrawerOffset.current=undefined;
    const receipt=agentDrawerReceipt.current?.identity;
    const previous=agentSectionPositions.current.get(active);
    const positions=previous?.entry===navigationEntry && previous.receipt===receipt ? previous : {entry:navigationEntry,receipt,live:0,activity:0};
    positions[agentSection]=scroller.scrollTop;
    agentSectionPositions.current.set(active,positions);
    if(section===agentSection){target.focus({preventScroll:true});return;}
    historyNavigationIntent.current++;navigationOwner.current.activity=false;
    agentSectionFocus.current={source:active,entry:navigationEntry,section};
    setAgentSections(previous=>({...previous,[active.id]:section}));
  }
  useLayoutEffect(()=>{
    const intent=agentSectionFocus.current;agentSectionFocus.current=undefined;
    if(!intent || intent.source!==active || intent.entry!==navigationEntry || intent.section!==agentSection || !agentsVisible || !lease.current())return;
    const saved=agentSectionPositions.current.get(active),scroller=agentScroll.current;
    if(scroller)scroller.scrollTop=saved?.entry===navigationEntry && saved.receipt===agentDrawerReceipt.current?.identity ? saved[agentSection] : 0;
    (agentSection==='live'?liveAgentContent.current:reportedAgentContent.current)?.focus({preventScroll:true});
  },[agentSection,active,agentsVisible,navigationEntry,lease]);

  function rememberContext(){
    if(!active)return;
    trail.current=[...trail.current,{sessionId:active.id,view,sidebar,mode:navigationEntry.mode}].slice(-32);
    setBackCount(trail.current.length);
  }
  function visitView(next:View) {
    if(!active || (view===next && !sidebar))return;
    agentDrawerOffset.current=undefined;
    const receipt=agentDrawerReceipt.current;
    const scroller=agentScroll.current;
    const capture=!wideSidebar && agentsVisible && lease.current() && !document.hidden
      && navigationState.current[active.id]===navigationEntry && receipt?.host===active.id && receipt.mode===navigationEntry.mode && !receipt.failed;
    const top=scroller?.scrollTop;
    rememberContext();
    const context=trail.current.at(-1);
    if(capture && top!==undefined && context)agentDrawerOffset.current={source:active,mode:navigationEntry.mode,entry:navigationEntry,context,returning:false,server:receipt.server,receipt:receipt.identity,top};
    setView(next);setSidebar(false);
  }
  function openHostBrowserOnDevice(target: DeviceOpen) {
    if (!active || !lease.current()) return;
    if (target.kind === 'external') void api.openWebUrl(target.url).catch(error => setError(captureUiError(error)));
    else if (target.kind === 'preview') { setBrowserPreview({sessionId:active.id, target}); visitView('preview'); }
  }
  function returnToContext(terminal=false) {
    if(!lease.current() || pendingMuxRequest)return;
    let destination:typeof trail.current[number]|undefined;
    while(trail.current.length){
      const candidate=trail.current.pop()!;
      if(sessionsRef.current.some(session=>session.id===candidate.sessionId && session.connected && !session.disposed) && (!terminal || candidate.view==='terminal')){destination=candidate;break;}
    }
    setBackCount(trail.current.length);
    const saved=agentDrawerOffset.current;
    if(saved)agentDrawerOffset.current=!saved.returning && !terminal && destination===saved.context
      && destination.sessionId===saved.source.id && destination.mode===saved.mode && destination.sidebar
      && active===saved.source && navigationState.current[saved.source.id]===saved.entry
      ?{...saved,returning:true}:undefined;
    if(destination){
      setActiveId(destination.sessionId);setView(terminal?'terminal':destination.view);setSidebar(!terminal && destination.sidebar);
      setNavigation(previous=>({...previous,[destination.sessionId]:{mode:destination.mode,agents:destination.mode==='agents'||previous[destination.sessionId]?.agents===true}}));
    }else{setView('terminal');setSidebar(false);}
  }
  const agentViewBack=!!active && view==='terminal' && activeSessionView==='agent';
  const canHandleBack=navigationCovered || (!wideSidebar && sidebar) || terminalHasBack || backCount>0 || (!!active && view!=='terminal') || agentViewBack;
  const handleBack = useRef(()=>{});
  handleBack.current=()=>{
    if(!lease.current())return;
    if(!window.dispatchEvent(new Event('lazysh-workspace-back',{cancelable:true})))return;
    if(!wideSidebar && sidebar){if(navigationEntry.mode!=='connections' && trail.current.length)returnToContext();else setSidebar(false);return;}
    if(fullAgent){toggleAgentFull();return;}
    if(agentViewBack && active){chooseSessionView(active,'terminal');return;}
    if(terminalBack.current?.sessionId===activeId && terminalBack.current.close())return;
    returnToContext();
  };
  const backOpen = useRef(false);
  backOpen.current=canHandleBack;
  // Registered for the whole session: a Back with no listener finishes the app before a just-opened page can register one (#1578).
  useEffect(()=>{
    if(!native)return;
    return watchAndroidBack(() => backOpen.current ? (handleBack.current(), true) : false);
  },[]);
  // Leaving the home cancels a row connect instead of letting it take over the screen later.
  useEffect(()=>{
    if(fromRow && activeId){setConnectingHost(null);setRowHost(null);}
    if(connectedOffer && activeId!==connectedOffer)setConnectedOffer(null);
  },[activeId]);
  function chooseLiveSession(id:string) {
    agentDrawerOffset.current=undefined;
    if(pendingMuxRequest || !sessionsRef.current.some(session=>session.id===id && session.connected))return;
    const from=active,target=sessionsRef.current.find(session=>session.id===id);
    setActiveId(id);setView('terminal');setSidebar(false);
    // Another session picked in the left menu while the Agent view is shown opens in the Agent view too.
    if(from && target && sessionViewOf(from)!=='terminal' && sessionViewOf(target)==='terminal' && viewChoices[sessionViewKey(target)]===undefined)chooseSessionView(target,'agent');
  }
  function tmuxJumped(sessionId: string, snapshot: import('./bridge').TmuxJumpSnapshot) {
    if (!mounted.current || currentView.current.activeId !== sessionId) return;
    const session = sessionsRef.current.find(item => item.id === sessionId && item.connected && isTmuxFamily(item.attached?.kind));
    const destination = snapshot.sessions.find(item => item.id === snapshot.current.sessionId);
    if (!session?.attached || !destination) return;
    const suffix = ` / ${session.attached.name}`;
    if (session.name.endsWith(suffix)) session.name = `${session.name.slice(0, -suffix.length)} / ${destination.name}`;
    session.attached = {...session.attached, name:destination.name, restoreName:destination.restoreName};
    persistWorkspace(sessionsRef.current);
    setSessions([...sessionsRef.current]);
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void restoringSessions.current.closeAll().catch(()=>{});
      restoringSessions.current.clear();
    };
  }, []);

  /** Asks again what each local target offers, after the companion was installed into a distribution. */
  const refreshLocalCapability=()=>{if(native)void invoke<LocalCapability>('local_capability').then(value=>{if(mounted.current && value && typeof value.available==='boolean')setLocalCapability(value);}).catch(()=>{});};
  useEffect(()=>{
    let alive=true;
    if(native) void invoke<LocalCapability>('local_capability').then(value=>{
      if(alive && value && typeof value.available==='boolean') setLocalCapability(value);
    }).catch(()=>{if(alive)setLocalCapability({available:false,reason:t("appLocalTerminalCapabilityIsUnavailable")});});
    else setLocalCapability({available:false,reason:t("appLocalTerminalsRequireTheNativeDesktopApp")});
    return()=>{alive=false;};
  },[]);
  useEffect(()=>{if(active?.local && !pendingMuxRequest && !localView(localCapability,view,active.target))setView('terminal');},[active?.id,active?.local,active?.target,view,localCapability,pendingMuxRequest]);
  const launchBusy=!!fileRecovery || openingLocal || !!connectingHost || !!editor || !!deleting || palette || switcher || pickerInFlight || (!wideSidebar && sidebar)
    || pushSettings || preferences || sync || sharing || mobileTools || about || !!inbox || restoring
    || (view==='sessions' && muxLaunch?.sessionId===activeId);
  useDesktopLaunch(native,localCapability.available,launchBusy,
    (receipt,mux)=>openLocalTerminal(receipt,mux),setError,async launch=>{
      launch.lease.assert();
      setHostLaunch(launch);setConnectingHost(launch.hosts[0]);setPalette(false);setSidebar(false);
    });
  async function openLocalTerminal(launchReceipt?:string, launchMux?:DesktopLocalMux) {
    if(localOpening.current || !localCapability.available)return;
    localOpening.current=true;setOpeningLocal(true);setError('');
    let pending:Prepared|undefined;
    const ownership = new PendingSessions();
    // A launch from the command line always opens the default shell.
    const target=launchReceipt ? 'default' : localTarget;
    try {
      pending=await prepareSession(localHostKey(target), t("appLocalTerminal"), localDestination(localCapability,target),lease);
      pending.session.local=true;pending.session.target=target;
      const result=await (launchReceipt ? api.connectLocal(pending.onEvent,launchReceipt).catch(error=>{throw captureLaunchError(error);}) : api.connectLocal(pending.onEvent,undefined,target));
      pending.establish(result.sessionId);
      ownership.add(result.sessionId);
      if(!mounted.current){await ownership.close(result.sessionId);disposeTerminal(pending.session);return;}
      launchMux?.lease.assert();
      sessionConnected(pending.session,undefined,true);
      if(launchMux){setMuxLaunch(Object.freeze({sessionId:pending.session.id,...launchMux}));setView('sessions');}
      setPalette(false);setSidebar(false);
      ownership.delete(result.sessionId);
    }catch(error){
      await ownership.closeAll().catch(()=>{});
      disposeTerminal(pending?.session);
      if(mounted.current)setError(launchReceipt ? captureUiError(error) : errorMessage(error));
    }finally{localOpening.current=false;if(mounted.current)setOpeningLocal(false);}
  }

  function persistWorkspace(next: SessionIntent[]) {
    try {
      saveWorkspace(next);
    } catch {
      setError(t("appWorkspaceRestorationCouldNotBeSavedOnThisDevice"));
    }
  }
  /** Opens one saved remote intent with saved credentials, reattaching tmux or Herdr the way restore does.
   * `owned` tracks every native session it opens; a failure closes and forgets them before rethrowing. */
  async function openSavedIntent(intent: SessionIntent, host: Host, owned: PendingSessions, recreate = false): Promise<LiveSession> {
    let shell: Prepared | undefined;
    let child: Prepared | undefined;
    try {
      shell = await prepareSession(host.id, host.name, `${host.username}@${host.hostname}`, lease);
      const connected = await api.connect(host.id, {}, shell.onEvent, {useSavedCredentials: true});
      shell.establish(connected.sessionId);
      owned.add(connected.sessionId);
      if (!mounted.current) throw {kind:'cancelled',message:t("appWorkspaceRestorationCancelled")};
      if (intent.attached?.kind === 'herdr') {
        if(intent.attached.backend)await api.selectHerdrBackend(shell.session.id,intent.attached.backend);
        const discovery = await invoke<{tools:MultiplexerTool[]}>('multiplexer_tree', {sessionId:shell.session.id});
        if (!discovery.tools?.some(tool=>tool.kind==='herdr' && !tool.missing.includes('restore'))) throw new LocalUiError('muxLimitedHerdr');
      }
      if (intent.auto || intent.et || intent.mosh) {
        const capabilities = await invoke<{mosh:boolean;et:boolean}>('transport_capabilities').catch(()=>({mosh:false,et:false,reason:t("appTransportCapabilityCheckFailed")}));
        child = await selectTransport(shell, host, intent.auto ? 'auto' : intent.et ? 'et' : 'mosh',
          intent.auto ?? {mosh:intent.mosh ?? defaultMosh,et:intent.et ?? defaultEt}, capabilities, lease, ()=>mounted.current && lease.current(),
          id=>owned.add(id),id=>owned.delete(id),recreate&&intent.attached?{...intent.attached,createIfMissing:true}:intent.attached);
        return child.session;
      }
      if (!intent.attached) return shell.session;
      child = await prepareSession(host.id, `${host.name} / ${intent.attached.name}`, shell.session.destination, lease);
      const attached = recreate
        ? await api.attachDefaultMultiplexer(shell.session.id, {kind: intent.attached.kind, name: intent.attached.name, ...(intent.attached.tmuxServer === undefined ? {} : {tmuxServer: intent.attached.tmuxServer})}, child.onEvent)
        : intent.attached.kind === "tmux"
        ? await api.attachTmux(shell.session.id, intent.attached.name, child.onEvent, intent.attached.tmuxServer)
        : await api.attachMultiplexer(shell.session.id, intent.attached.kind, intent.attached.name, child.onEvent, true, ...serverArgument(intent.attached.tmuxServer));
      child.establish(attached.sessionId);
      owned.add(attached.sessionId);
      if (!mounted.current) throw {kind:'cancelled',message:t("appWorkspaceRestorationCancelled")};
      child.session.attached = intent.attached;
      await owned.close(shell.session.id);
      owned.delete(shell.session.id);
      disposeTerminal(shell.session);
      return child.session;
    } catch (error) {
      for (const pending of [child, shell])
        if (pending) {
          if (pending.session.id) await owned.close(pending.session.id).catch(() => {});
          owned.delete(pending.session.id);
          disposeTerminal(pending.session);
        }
      throw error;
    }
  }
  async function restoreWorkspace() {
    if (restoringRef.current) return;
    restoringRef.current = true;
    setRestoring(true);
    setError("");
    const restored: LiveSession[] = [];
    const remaining: SessionIntent[] = [];
    const failures: string[] = [];
    const vanished: {intent: SessionIntent; host: Host}[] = [];
    for (const intent of previousWorkspace) {
      if (!mounted.current) break;
      if(intent.local) {
        let pending:Prepared|undefined;
        try {
          if(!localCapability.available)throw new Error(localCapability.reason);
          const target=intent.target??'default';
          const attach=intent.attached && {...intent.attached,createIfMissing:false};
          pending=await prepareSession(localHostKey(target), attach ? `${t("appLocalTerminal")} / ${attach.name}` : t("appLocalTerminal"), localDestination(localCapability,target),lease);pending.session.local=true;pending.session.target=target;
          const result=await api.connectLocal(pending.onEvent,undefined,target,attach);pending.establish(result.sessionId);
          if(intent.attached)pending.session.attached=intent.attached;
          restoringSessions.current.add(result.sessionId);
          if(!mounted.current)throw new Error(t("appLocalRestorationCancelled"));
          restored.push(pending.session);
        }catch(error){
          if(pending?.session.id){await restoringSessions.current.close(pending.session.id).catch(()=>{});}
          disposeTerminal(pending?.session);remaining.push(intent);failures.push(t("appLocalFailure", {details:errorMessage(error)}));
        }
        continue;
      }
      const host = hosts.find((item) => item.id === intent.hostId);
      if (!host) {
        remaining.push(intent);
        continue;
      }
      try {
        restored.push(await openSavedIntent(intent, host, restoringSessions.current));
      } catch (error) {
        remaining.push(intent);
        if (intent.attached?.kind === "rmux" && (error as {kind?: unknown} | null)?.kind === "multiplexer_session_missing") vanished.push({intent, host});
        else failures.push(`${host.name}: ${errorMessage(error)}`);
      }
    }
    if (!mounted.current) {
      for (const pending of restored) {
        await restoringSessions.current.close(pending.id).catch(()=>{});
        disposeTerminal(pending);
      }
      restoringSessions.current.clear();
      return;
    }
    restoringSessions.current.clear();
    const next = [...sessionsRef.current, ...restored];
    setSessions(next);
    for (const session of restored) adoptRetained(session);
    if (restored.length) {
      setActiveId(restored[0].id);
      setView("terminal");
    }
    setPreviousWorkspace(remaining);
    setRecreateOffers(vanished);
    setRestoring(false);
    restoringRef.current = false;
    if (restored.length) persistWorkspace([...next, ...remaining]);
    if (failures.length) setError(failures.join("\n"));
  }
  /** Creates the vanished session under its saved name and server, then opens it in place of the failed restore. */
  async function recreateSession(offer: {intent: SessionIntent; host: Host}) {
    if (restoringRef.current) return;
    restoringRef.current = true;
    setRestoring(true);
    setError("");
    try {
      const fresh = await openSavedIntent(offer.intent, offer.host, restoringSessions.current, true);
      if (!mounted.current) {
        await restoringSessions.current.close(fresh.id).catch(()=>{});
        disposeTerminal(fresh);
        restoringSessions.current.clear();
        return;
      }
      restoringSessions.current.clear();
      const next = [...sessionsRef.current, fresh];
      const remaining = previousWorkspace.filter(intent => intent !== offer.intent);
      setSessions(next);
      adoptRetained(fresh);
      setActiveId(fresh.id);
      setView("terminal");
      setPreviousWorkspace(remaining);
      setRecreateOffers(offers => offers.filter(item => item !== offer));
      persistWorkspace([...next, ...remaining]);
    } catch (error) {
      if (mounted.current) setError(errorMessage(error));
    } finally {
      if (mounted.current) setRestoring(false);
      restoringRef.current = false;
    }
  }
  function forgetSavedSession(offer: {intent: SessionIntent; host: Host}) {
    const remaining = previousWorkspace.filter(intent => intent !== offer.intent);
    setPreviousWorkspace(remaining);
    setRecreateOffers(offers => offers.filter(item => item !== offer));
    persistWorkspace([...sessionsRef.current, ...remaining]);
  }

  async function openNotificationTarget(detail: unknown): Promise<boolean> {
    if (
      !detail ||
      typeof detail !== "object" ||
      !("sessionId" in detail) ||
      typeof detail.sessionId !== "string"
    )
      return false;
    const reachable = (id: string) => inboxSessionsRef.current.find((session) => session.id === id && session.connected);
    const reported = reachable(detail.sessionId);
    if (!reported) return false;
    // The pane comes first so the Agent view that opens next follows the agent that raised the event.
    const strict = 'openTerminal' in detail && detail.openTerminal === true;
    const paneId = "paneId" in detail && typeof detail.paneId === "string" ? detail.paneId : undefined;
    const paneServer = 'paneServer' in detail && typeof detail.paneServer === 'string' ? detail.paneServer : undefined;
    const source = inboxPaneSession(inboxSessionsRef.current, reported, paneId, paneServer);
    const paneFocused = paneId !== undefined ? await focusInboxPane(invoke, source, paneId, paneServer, strict) : false;
    if ((strict && paneId !== undefined && !paneFocused) || !mounted.current || (native && !lease.current()) || !reachable(source.id)) return false;
    const target=source.id;
    setActiveId(target);
    setView('terminal');setInbox(false);setPreferences(false);
    // A needs-you notification leads to the pending card in the Agent view; other events open the agents list.
    const opened=sessionsRef.current.find(session=>session.id===target);
    if('openTerminal' in detail && detail.openTerminal===true)setSidebar(false);
    if('waiting' in detail && detail.waiting===true && (!strict || paneFocused) && opened && agentViewOffered(opened)) {setViewChoices(choices=>saveSessionView(choices,sessionViewKey(opened),'agent'));return true;}
    // The merged Agents board opens a host on its reported activity, where the row it opened is.
    if('section' in detail && detail.section==='activity')setAgentSections(previous=>({...previous,[target]:'activity'}));
    if('openTerminal' in detail && detail.openTerminal===true) {if(opened)setViewChoices(choices=>saveSessionView(choices,sessionViewKey(opened),'terminal'));setSidebar(false);return true;}
    setNavigation(previous=>({...previous,[target]:{mode:'agents',agents:true}}));
    setSidebar(true);
    return true;
  }

  useEffect(() => {
    const stage = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (
        !detail ||
        typeof detail !== "object" ||
        !("sessionId" in detail) ||
        !("text" in detail) ||
        typeof detail.sessionId !== "string" ||
        typeof detail.text !== "string" ||
        detail.text.length > 65536 ||
        !detail.text.trim()
      )
        return;
      if (
        !sessionsRef.current.some(
          (session) => session.id === detail.sessionId && session.connected,
        )
      )
        return;
      // Stage fills the terminal composer, so a session shown only as its Agent view shows its terminal.
      const staged=sessionsRef.current.find(session=>session.id===detail.sessionId);
      if(staged && sessionViewOfRef.current(staged)==='agent')setViewChoices(choices=>saveSessionView(choices,sessionViewKey(staged),'terminal'));
      setActiveId(detail.sessionId);
      setView("terminal");
    };
    window.addEventListener("lazysh-prompt-draft", stage);
    const openInbox = (event: Event) => { void openNotificationTarget((event as CustomEvent<unknown>).detail); };
    window.addEventListener("lazysh-inbox-open", openInbox);
    return () => {
      window.removeEventListener("lazysh-prompt-draft", stage);
      window.removeEventListener("lazysh-inbox-open", openInbox);
    };
  }, []);

  async function loadHosts() {
    if (!native) return;
    try {
      setHosts(await api.listHosts());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoaded(true);
    }
  }
  useEffect(() => {
    void loadHosts();
    const reread = () => void loadHosts();
    window.addEventListener(hostsChangedEvent, reread);
    return () => window.removeEventListener(hostsChangedEvent, reread);
  }, []);
  useEffect(() => {
    const rerender = () => setSessions((previous) => [...previous]);
    const displayError = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      setError(detail instanceof LocalUiError ? detail : String(detail));
    };
    window.addEventListener("lazysh-session-change", rerender);
    window.addEventListener("lazysh-error", displayError);
    return () => {
      window.removeEventListener("lazysh-session-change", rerender);
      window.removeEventListener("lazysh-error", displayError);
    };
  }, []);
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      const shortcut = appShortcut(event);
      if (!shortcut) return;
      if (shortcut.action === 'session') {
        const target = sessionsRef.current[shortcut.index];
        if (!target) return;
        setActiveId(target.id);
      } else if (shortcut.action === 'palette') setPalette(true);
      else if (shortcut.action === 'switcher') setSwitcher(true);
      else if (shortcut.action === 'newConnection') {
        if (!native) return;
        if (hosts.length) setPalette(true); else setEditor('new');
      } else {
        const current = sessionsRef.current.find(session=>session.id===activeId);
        if (!current) return;
        void closeSession(current);
      }
      event.preventDefault();
    };
    const terminalAction = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!detail || typeof detail !== 'object' || !('sessionId' in detail) || !('action' in detail) || detail.sessionId !== activeId) return;
      if (detail.action === 'openAgents' || detail.action === 'openWorkspaces') {latestNavigationToggle.current(detail.action === 'openAgents' ? 'agents' : 'workspaces'); return;}
      if (detail.action === 'agentView') {latestAgentViewToggle.current(); return;}
      if (detail.action !== 'nextSession' && detail.action !== 'previousSession') return;
      const current = sessionsRef.current.findIndex(session=>session.id===activeId && session.connected);
      if (current < 0 || !sessionsRef.current.length) return;
      const offset = detail.action === 'nextSession' ? 1 : -1;
      setActiveId(sessionsRef.current[(current+offset+sessionsRef.current.length)%sessionsRef.current.length].id);
      setView('terminal');
    };
    window.addEventListener("keydown", keyboard);
    window.addEventListener('lazysh-terminal-action', terminalAction);
    const openFile = (event: Event) => {const path = (event as CustomEvent<unknown>).detail; if (typeof path === 'string') latestOpenFile.current(path,'files');};
    const openDiff = (event: Event) => {const path = (event as CustomEvent<unknown>).detail; if (typeof path === 'string') latestOpenFile.current(path,'diff');};
    window.addEventListener('lazysh-open-host-file', openFile);
    window.addEventListener('lazysh-open-host-diff', openDiff);
    return () => {
      window.removeEventListener('lazysh-open-host-file', openFile);
      window.removeEventListener('lazysh-open-host-diff', openDiff);
      window.removeEventListener("keydown", keyboard);
      window.removeEventListener('lazysh-terminal-action', terminalAction);
    };
  }, [activeId, hosts.length]);

  async function saveHost(host: Host) {
    await api.saveHost(host);
    await loadHosts();
    setEditor(null);
    setEditorMux(false);
  }
  async function deleteHost() {
    if (!deleting) return;
    try {
      await api.deleteHost(deleting.id);
      setHostAuthChoice(deleting.id, 'tunnel', undefined);
      await loadHosts();
      setDeleting(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  async function closeSession(session: LiveSession) {
    if(closingSessions.current.has(session.id))return;
    closingSessions.current.add(session.id);
    setClosingIds([...closingSessions.current]);
    const context=directContext.current;
    if(context.sessionId===session.id)context.generation++;
    try {
      await api.disconnect(session.id);
      recovery.cancel(session.id);
      session.connected=false;
      disposeTerminal(session);
      setAppleUsage(previous=>{const next={...previous};delete next[session.id];return next;});
      persistWorkspace(
        sessionsRef.current.filter((item) => item.id !== session.id),
      );
      setSessions((previous) =>
        previous.filter((item) => item.id !== session.id),
      );
      if (activeId === session.id)
        setActiveId(
          sessions.find((item) => item.id !== session.id)?.id ?? null,
        );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      closingSessions.current.delete(session.id);
      if(mounted.current)setClosingIds([...closingSessions.current]);
    }
  }
  function connectionNotice(session: LiveSession) {
    const state=recovery.state(session.id);
    if(state) {
      const host=hosts.find(item=>item.id===session.hostId);
      return <ConnectionRecoveryBanner state={state} name={session.name} closing={closingIds.includes(session.id)}
        retryLabel={host && !host.credentialsStored ? t('recoverySignIn') : undefined}
        onRetry={()=>recovery.retryNow(session.id)} onClose={()=>void closeSession(session)}/>;
    }
    if(!online && session.connected && !session.local) {
      const host=hosts.find(item=>item.id===session.hostId);
      return <NetworkOfflineNotice recovery={session.mosh ? 'mosh' : host && silentReconnect(host) ? 'automatic' : 'manual'}/>;
    }
    return undefined;
  }
  function closePalette() { setPalette(false); setSearch(""); }
  function chooseHost(host: Host) {
    setHostLaunch(undefined);
    setRowHost(null);
    setConnectingHost(host);
    setPalette(false);
    setSidebar(false);
  }
  /** `typing` marks a terminal the user just opened to type in; switching to one, restoring and reconnecting are navigation and never raise the soft keyboard. */
  function sessionConnected(session: LiveSession, launch?:DesktopHostLaunch, typing=false, chooseSession=false) {
    launch?.lease.assert();
    persistWorkspace([...sessionsRef.current, session]);
    setSessions((previous) => [...previous, session]);
    adoptRetained(session);
    setActiveId(session.id);if(typing)setTypingTerminal(session.id);
    if(launch?.mux)setMuxLaunch(Object.freeze({sessionId:session.id,lease:launch.lease,mux:launch.mux}));
    setView(launch?.mux || chooseSession ? "sessions" : "terminal");
    setConnectingHost(null);setHostLaunch(undefined);setRowHost(null);
    if(!session.local)void loadHosts();
  }
  function adoptRetained(session: LiveSession) {
    // The persistent registry owns the terminal before native adoption can succeed or become stale.
    retainSession(session.id);
    void api.adoptSession(session.id).then(() => {
      // Android's one-time prompt pauses the WebView, so it waits until no connect can be cancelled by it.
      if (isAndroidApp()) void invoke('request_notification_permission').catch(() => {});
    }, () => {
      // Native revokes pending sessions itself. Never tear down an already-adopted terminal on a stale acknowledgement.
      if (mounted.current) setError(t("appCouldNotConfirmTheConnectionCheckThisTerminalBefore"));
    });
  }
  /** Opens a new terminal beside `source` on its connection and makes it the active session. */
  async function openChildSession(
    source: LiveSession,
    title: string,
    open: (api: typeof nativeApi, onEvent: (event: SshEvent) => void) => Promise<{sessionId: string}>,
    target: LiveSession["attached"],
    owner:AccessLease=lease,
    beforePublish?:(session:LiveSession)=>void,
    attached?:(session:LiveSession)=>void,
    /** False when a switch from navigation, not the user opening this terminal to type, attaches it. */
    typing=true,
  ) {
    const sourceApi=bindProtectedApi(nativeApi,owner);
    const pending = await prepareSession(
      source.hostId,
      `${source.name} / ${title}`,
      source.destination,
      owner,
    );
    if(source.local){pending.session.local=true;pending.session.target=source.target;}
    const ownership = new PendingSessions();
    try {
      const result = await open(sourceApi, pending.onEvent);
      pending.establish(result.sessionId);
      ownership.add(result.sessionId);
      if (target) pending.session.attached = target;
      owner.assert();
      beforePublish?.(pending.session);
      sessionConnected(pending.session,undefined,typing);
      attached?.(pending.session);
      ownership.delete(result.sessionId);
    } catch (error) {
      await ownership.closeAll().catch(()=>{});
      disposeTerminal(pending.session);
      throw error;
    }
  }
  async function attachTmux(
    source: LiveSession,
    name: string,
    kind: MultiplexerKind = "tmux",
    tmuxServer?: string,
    owner:AccessLease=lease,
    beforePublish?:()=>void,
    attached?:(session:LiveSession)=>void,
    typing=true,
    existing=false,
  ) {
    if (kind === 'herdr' && !muxTools[source.id]?.some(tool=>tool.kind==='herdr' && tool.support==='full')) throw new LocalUiError('muxLimitedHerdr');
    // A WSL target's multiplexers run inside its distribution, so the attach names the target.
    const localTarget=source.local&&source.target&&source.target!=='default'?source.target:undefined;
    // A Rex block id is opaque and long; its tab keeps the random end of it.
    const title = kind === 'rex' ? `Rex ${name.slice(-8)}` : name;
    await openChildSession(source, title, (api, onEvent) => kind === "tmux"
      ? api.attachTmux(source.id, name, onEvent, tmuxServer, ...serverArgument(localTarget))
      : localTarget!==undefined
      ? api.attachMultiplexer(source.id, kind, name, onEvent, existing, tmuxServer, localTarget)
      : tmuxServer === undefined
        ? api.attachMultiplexer(source.id, kind, name, onEvent, existing)
        : api.attachMultiplexer(source.id, kind, name, onEvent, existing, tmuxServer),
    { kind, name, ...(tmuxServer === undefined ? {} : {tmuxServer}), ...(kind==='herdr' && source.attached?.backend ? {backend:source.attached.backend} : {}) }, owner, beforePublish, attached, typing);
  }
  /** After a confirmed launch in a session with no multiplexer: a new terminal on the same connection runs the agent, opens as a session tab and shows its Agent view. */
  const openAgentTerminal=(source:LiveSession,request:AgentLaunchRequest,draft?:string)=>openChildSession(source,request.target.type==='worktree'?request.target.branch:request.target.label,
    (api,onEvent)=>api.agentTerminal(source.id,request,onEvent),undefined,lease,session=>{
      session.launchedTerminal=request.terminalId;
      if(draft!==undefined)session.launchDraft={text:draft};
    },session=>chooseSessionView(session,'agent'),false);
  async function openHerdrTarget(source:LiveSession,name:string,target:HerdrNavigationTarget|undefined,owner:AccessLease,visible:()=>boolean,fromAgent=false) {
    const keepAgentView=sessionViewOf(source)!=='terminal';
    const selectedNavigation=navigationState.current[source.id];
    if(!selectedNavigation && !fromAgent)throw new LocalUiError('herdrNavigationChanged');
    if(fromAgent && (source.attached?.kind!=='herdr' || source.attached.name!==name || !target))throw new LocalUiError('herdrNavigationChanged');
    const matchingDisplay=(session:LiveSession)=>session.connected && !session.disposed && !closingSessions.current.has(session.id)
      && session.hostId===source.hostId && session.destination===source.destination && !!session.local===!!source.local
      && (!source.local || (session.target??'default')===(source.target??'default')) && session.attached?.kind==='herdr' && session.attached.name===name;
    let destination=matchingDisplay(source)?source:sessionsRef.current.find(matchingDisplay);
    let adopted=false;
    const intent={source:source.id,destination:undefined as string|undefined,navigation:selectedNavigation};
    herdrNavigationIntent.current=intent;
    const current=()=>mounted.current && herdrNavigationIntent.current===intent && owner.current() && !document.hidden && source.connected && !source.disposed
      && !closingSessions.current.has(source.id) && currentView.current.view==='terminal'
      && (currentView.current.activeId===source.id ? visible() && (fromAgent || navigationState.current[source.id]===selectedNavigation)
        : adopted && currentView.current.activeId===destination?.id && navigationState.current[destination.id]===selectedNavigation);
    const assertCurrent=()=>{if(!current())throw new LocalUiError('herdrNavigationChanged');};
    assertCurrent();
    try {
      if(!destination)await attachTmux(source,name,'herdr',undefined,owner,assertCurrent,session=>{
        destination=session;adopted=true;intent.destination=session.id;
        if(selectedNavigation)setNavigation(previous=>({...previous,[session.id]:selectedNavigation}));
      },false,true);
      assertCurrent();
      if(!destination?.connected || destination.disposed || closingSessions.current.has(destination.id))throw new LocalUiError('herdrNavigationChanged');
      if(target) {
        const ownedInvoke=bindProtectedInvoke(owner);
        const snapshot=await ownedInvoke<HerdrTree>('herdr_tree',{sessionId:destination.id,name});
        assertCurrent();
        const action=herdrFocusAction(snapshot,target);
        await ownedInvoke('herdr_action',{sessionId:destination.id,name,action});
        assertCurrent();
      }
      setActiveId(destination.id);setView('terminal');setSidebar(false);
      if(fromAgent)chooseSessionView(destination,'terminal');
      // Picking an agent in the left menu while the Agent view is shown keeps the Agent view, also on another display of the server.
      else if(keepAgentView && sessionViewOf(destination)==='terminal')chooseSessionView(destination,'agent');
    } catch(error) {
      const cause=captureUiError(error);
      if(adopted && current()) {setView('terminal');setSidebar(false);setError(cause);}
      throw cause;
    } finally {if(herdrNavigationIntent.current===intent)herdrNavigationIntent.current=null;}
  }

  const sessionViewSwitch = active && view==='terminal' && agentViewOffered(active) && <div className="session-view-switch" role="group" aria-label={t('sessionViewLabel')}>
    {(wideSession?['terminal','agent','both'] as const:['terminal','agent'] as const).map(mode=>{
      const [label,Icon]=mode==='terminal'?[t('sessionViewTerminal'),TerminalSquare]:mode==='agent'?[t('sessionViewAgent'),Bot]:[t('sessionViewBoth'),Columns2];
      // Narrow headers show only the icon, so the session title keeps its room.
      return <button key={mode} type="button" data-testid={`session-view-${mode}`} aria-pressed={activeSessionView===mode} aria-label={label} aria-keyshortcuts={mode==='agent' ? shiftedChordHint('Y').keys : undefined} title={mode==='agent' ? `${label} (${shiftedChordHint('Y').label})` : label} onClick={event=>{chooseSessionView(active,mode);const button=event.currentTarget,group=button.parentElement;
        if(group?.closest('.header-right') && window.matchMedia?.('(max-width: 360px)').matches)requestAnimationFrame(()=>{if(document.activeElement===button || document.activeElement===document.body)group.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')?.focus();});}}><Icon size={18} aria-hidden="true"/><span>{label}</span></button>;
    })}
  </div>;
  const connectionLabel = active?.connected
    ? active.local ? t("appLocalTerminal") : active.mosh
      ? t("appMoshConnected")
      : active.et
        ? t("appETConnected")
        : t("appSSHConnected")
    : t("appNoActiveConnection");
  const workspaceRestoreControls = <>
    <div className="workspace-restore-row">
    <button type="button"
      disabled={restoring || !loaded}
      onClick={() => {closeTools();void restoreWorkspace();}}
    >
      {restoring ? t("appRestoring") : t("appRestorePreviousWorkspace")}
    </button>
    <button type="button" className="icon-button" aria-label={t("muxDetails")} title={t("muxDetails")} aria-expanded={restoreDetails} onClick={() => setRestoreDetails(!restoreDetails)}><Info size={18} aria-hidden="true" /></button>
    <button type="button" className="icon-button" aria-label={t("appDismiss")} title={t("appDismiss")}
      disabled={restoring}
      onClick={() => {
        setPreviousWorkspace([]);
        setRecreateOffers([]);
        persistWorkspace(sessionsRef.current);
      }}
    ><X size={18} aria-hidden="true" /></button>
    </div>
    {recreateOffers.map(offer => <div className="workspace-recreate-offer" key={`${offer.host.id}:${offer.intent.attached?.tmuxServer ?? ""}:${offer.intent.attached?.name}`}>
      <p className="workspace-restore-help" role="status">{t("appRecreateVanishedSession", {name: offer.intent.attached?.name ?? "", host: offer.host.name})}</p>
      <div className="workspace-restore-row">
        <button type="button" disabled={restoring} onClick={() => void recreateSession(offer)}>{t("appRecreateSession")}</button>
        <button type="button" disabled={restoring} onClick={() => forgetSavedSession(offer)}>{t("appForgetSavedSession")}</button>
      </div>
    </div>)}
    {restoreDetails && <p className="workspace-restore-help">{t("appUsesSavedCredentialsMultiplexersReattach")}</p>}
  </>;
  /** The tool groups of the phone control surfaces: the Workspace tools sheet pages them, the side menu stacks them. */
  const workspaceToolsPages: WorkspaceToolPage[] = [
      ...(active?[{id:'session',title:t('appSessionViews'),content:<nav className="mobile-session-views workspace-tools-tiles" aria-label={t('appSessionViews')}>
        <button type="button" disabled={pendingMuxRequest} onClick={()=>{closeTools();showNavigation('workspaces');}}><Layers size={18} aria-hidden="true"/><span>{t('navigationWorkspaces')}</span></button>
        {primaryTools.map(mobileToolButton)}
      </nav>},
      ...(secondaryTools.length?[{id:'more',title:t('workspaceMoreTools'),content:<nav className="mobile-session-views workspace-tools-tiles" aria-label={t('workspaceMoreTools')}>{secondaryTools.map(mobileToolButton)}</nav>}]:[]),
      {id:'connections',title:t('navigationConnections'),content:<div className="workspace-tools-group">
        <p className="terminal-engine-line" role="note">{t('terminalEngineOfSession',{engine:describeTerminalEngine(active.selection)})}</p>
        <TerminalFeedbackLink report={reportOfSession(active.selection,getPreferences().terminalEngine)}/>
        {active.leaveNative && <button type="button" onClick={()=>{closeTools();void leaveNativeEngine(active);}}>{t('terminalEngineSwitchToXterm')}</button>}
        {!sideMenuMode && <button type="button" onClick={()=>{closeTools();setPalette(true);}}>{t('appNewConnection')}</button>}
        {!sideMenuMode && hostMultiplexers && jumpSupported && <button type="button" onClick={()=>{closeTools();showNavigation('workspaces');}}>{t('appJumpTo')}</button>}
        {compactTerminal && native && previousWorkspace.length>0 && <section className="mobile-workspace-restore" aria-label={t('appRestorePreviousWorkspace')}>{workspaceRestoreControls}</section>}
      </div>}]:[]),
      {id:'application',title:t('workspaceApplicationOptions'),content:<div className="workspace-tools-group">
        <button type="button" onClick={()=>{closeTools();setPreferences(true);}}>{t('appPreferences')}</button>
        {gesturePhone && <button type="button" onClick={()=>{closeTools();gestureTour.show();}}>{t('gestureTourTitle')}</button>}
        <button
         
          disabled={!native}
          onClick={() => {
            closeTools();
            setInbox("inbox");
          }}
        >{t("appOpenNotificationInbox")}</button>
        <button
         
          disabled={!native}
          onClick={() => {
            closeTools();
            setSync(true);
          }}
        >{t("appOpenEncryptedSync")}</button>
        <button
         
          disabled={!native}
          onClick={() => {
            closeTools();
            setSharing(true);
          }}
        >{t("appOpenShareableUploads")}</button>
        {!sideMenuMode && <button
          onClick={() => {
            closeTools();
            setPalette(true);
          }}
        >{t("appSearchSavedHosts")}</button>}
      </div>},
    ];
  const endConnection = active && <div className="workspace-tools-danger">
              <button type="button" className="danger-button workspace-tools-end" disabled={closingIds.includes(active.id)} onClick={()=>{closeTools();void closeSession(active);}}>{t('appEndValue1Connection',{value1:active.name})}</button>
            </div>;
  const renderHerdrNavigation=(reports?:ReportedSessionSource)=>active && <div ref={liveAgentContent} id={`${agentContentId}-live`} hidden={navigationEntry.mode==='agents'&&agentSection!=='live'} role="group" aria-label={t(navigationEntry.mode==='agents'?'herdrAgentsTitle':'herdrNavigationSpaces')} tabIndex={-1}><HerdrNavigation statusGroups={herdrStatusGroups} statusHostId={active.hostId} key={active.id} navigationOnly={!muxTools[active.id]?.some(tool=>tool.kind==='herdr' && tool.support==='full')} sessionId={active.id} hostLabel={active.destination} herdrSession={active.attached?.kind==='herdr'?active.attached.name:undefined} reports={reports} mode={navigationEntry.mode==='agents'?'agents':'spaces'} visible={herdrNavigationVisible} onOpenCompanion={()=>showAgentSetup(active)} onContentSettled={agentContentSettled} onServerChange={()=>{herdrNavigationIntent.current=null;agentDrawerOffset.current=undefined;agentDrawerReceipt.current=undefined;}} onClose={()=>{herdrNavigationIntent.current=null;setSidebar(false);setView('terminal');}} onNavigate={(name,target,owner,current)=>openHerdrTarget(active,name,target,owner,current)} onAttach={(name,owner,current)=>openHerdrTarget(active,name,undefined,owner,current)}/></div>;
  const usageContent=active?.connected && <div className="usage-view">
    <AccountUsageDetails model={accountUsage} onOpenCompanion={companionActive ? ()=>{setInbox(false);showAgentSetup(active);}:undefined}/>
    {(!active.local || companionActive) && <UsageCollectorPanel key={`collector-${active.id}`} sessionId={active.id} />}
    {companionActive && <UsagePanel key={active.id} sessionId={active.id} onShareAppleUsage={report=>setAppleUsage(previous=>({...previous,[active.id]:report}))} />}
  </div>;
  return (
    <div className="app-shell" ref={shell}>
      <aside
        ref={navigationRef}
        data-navigation={navigationEntry.mode}
        data-desktop-board={agentsVisible && view==='terminal' || undefined}
        className={`sidebar ${sidebar ? "sidebar-open" : ""}`}
        data-side-menu={sideMenuMode || undefined}
        aria-label={t("appHostsAndConnections")}
        inert={sideMenuMode && !sidebar}
      >
        {navigationEntry.mode!=='connections' && <header className="workspace-destination-heading">
          <button type="button" className="icon-button" aria-label={t('navigationReturnTerminal')} title={t('navigationReturnTerminal')} onClick={()=>returnToTerminal(true)}><ArrowLeft size={20} aria-hidden="true"/></button>
          <h2>{t(navigationEntry.mode==='workspaces'?'navigationWorkspaces':'appAgents')}</h2>
          {active?.connected && <button type="button" className="icon-button" aria-label={t('navigationUsageShortcut')} title={t('appUsage')} onClick={()=>visitView('usage')}><Activity size={18} aria-hidden="true"/></button>}
        </header>}
        <div className="brand" hidden={navigationEntry.mode!=='connections'}>
          <img className="brand-mark" src={bedModeMark} alt="" aria-hidden="true" width={35} height={35}/>
          <span>
            lazysh<small>{t("appYourAgentsWithinReach")}</small>
          </span>
          <button
            className="icon-button sidebar-close"
            aria-label={t("appCloseHosts")}
            onClick={() => setSidebar(false)}
          >
            <X size={18} />
          </button>
        </div>
        {sideMenuMode && active && <section className="sidebar-session" aria-label={t('sideMenuSession')}>
          <div className="host-item host-active">
            <button type="button" className="host-connect" title={active.name} aria-label={t('appSwitchTerminalSession')} onClick={()=>{setSidebar(false);setSwitcher(true);}}>
              <span className="host-symbol" data-tone={hostTone(active.name)} aria-hidden="true">{Array.from(active.name.trim())[0]?.toLocaleUpperCase() ?? <Server size={17}/>}</span>
              <span><strong>{active.name}</strong><small>{connectionLabel}</small></span>
              <span className="status-dot" aria-hidden="true"/>
            </button>
          </div>
          {/* Choosing a view or a terminal control is the end of the visit: the page closes over the terminal it serves. */}
          <SideMenuChoices onChoose={()=>setSidebar(false)}>
            {sessionViewSwitch}
            <div ref={setTerminalControlsTarget} className="workspace-terminal-controls" />
          </SideMenuChoices>
        </section>}
        <nav className="workspace-navigation-modes" aria-label={t('navigationTitle')}>
          {(agentsFirst?['agents','workspaces','connections'] as const:['connections','workspaces','agents'] as const).map(mode=><button key={mode} data-workspace-mode={mode} className="subtle-button" aria-current={navigationEntry.mode===mode?'page':undefined} aria-label={mode==='agents'?t('navigationAgents'):undefined} disabled={mode==='agents'?agentsNavigationUnavailable:mode==='workspaces'&&pendingMuxRequest} onClick={()=>showNavigation(mode)}>{mode==='connections'?<Server size={18} aria-hidden="true"/>:mode==='workspaces'?<Layers size={18} aria-hidden="true"/>:<Bot size={18} aria-hidden="true"/>}<span>{t(mode==='connections'?'navigationConnections':mode==='workspaces'?'navigationWorkspaces':'appAgents')}</span></button>)}
        </nav>
        <div className="navigation-connections" hidden={navigationEntry.mode!=='connections'}>
        {active && firstRunCard}
        <button className="search-button" onClick={() => setPalette(true)}>
          <Search size={15} />
          <span>{t("appJumpToAHost")}</span>
          <kbd>{t("appK")}</kbd>
        </button>
        <button className="search-button" disabled={!localCapability.available || openingLocal}
          title={localCapability.reason} onClick={()=>void openLocalTerminal()}>
          <TerminalSquare size={15}/><span>{openingLocal?t("appOpeningLocalTerminal"):t("appOpenLocalTerminal")}</span>
        </button>
        {(localCapability.targets?.length??0)>1 && <select className="local-target" aria-label={t("appLocalTerminalTarget")} value={localTarget} disabled={openingLocal}
          onChange={event=>setLocalTarget(event.target.value)}>
          {localCapability.targets?.map(target=><option key={target.id} value={target.id}>{target.label??target.id}</option>)}
        </select>}
        <div className="sidebar-heading">
          <span>{t("appHOSTS")}</span>
          <button
            className="icon-button"
            aria-label={t("appAddHost")}
            disabled={!native}
            onClick={() => setEditor("new")}
          >
            <Plus size={16} />
          </button>
        </div>
        <div className="host-list">
          {!loaded ? (
            <p className="sidebar-hint">{t("appLoadingHosts")}</p>
          ) : hosts.length === 0 ? (
            <p className="sidebar-hint">{t("appYourMachinesLiveHere")}<br />{t("appAddAHostToGetStarted")}</p>
          ) : (
            hosts.map((host) => (
              <div
                className={`host-item ${active?.hostId === host.id ? "host-active" : ""}`}
                key={host.id}
              >
                <button
                  className="host-connect"
                  aria-label={t("appConnectToValue1", {value1: host.name})}
                  aria-describedby={host.transport==='mosh' || host.transport==='et' ? `${hostListId}-${host.id}-transport` : undefined}
                  onClick={() => chooseHost(host)}
                >
                  <span className="host-symbol" data-tone={hostTone(host.name)} aria-hidden="true">
                    {Array.from(host.name.trim())[0]?.toLocaleUpperCase() ?? <Server size={17} />}
                  </span>
                  <span>
                    <strong>{host.name}</strong>
                    <small>
                      {host.username}@{host.hostname}{host.port!==22 ? `:${host.port}` : ''}
                    </small>
                  </span>
                  {host.transport==='mosh' || host.transport==='et' ? <span className="host-transport" id={`${hostListId}-${host.id}-transport`}>{host.transport==='mosh'?'Mosh':'ET'}</span> : null}
                  {sessions.some(
                    (session) =>
                      session.hostId === host.id && session.connected,
                  ) && <span className="status-dot" aria-label={t("appConnected")} />}
                </button>
                <div className="host-actions">
                  <button
                    className="icon-button"
                    aria-label={t("appEditValue1", {value1: host.name})}
                    onClick={() => setEditor(host)}
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    className="icon-button"
                    aria-label={t("appDeleteValue1", {value1: host.name})}
                    onClick={() => setDeleting(host)}
                    disabled={sessions.some(
                      (session) => session.hostId === host.id,
                    )}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
        <button
          className="add-host-button"
          disabled={!native}
          onClick={() => setEditor("new")}
        >
          <Plus size={16} />{" "}{t("appAddAHost")}</button>
        {sideMenuMode && active && <>
          <div className="sidebar-heading"><span>{t('workspaceApplicationOptions')}</span></div>
          {workspaceToolsPages.filter(page=>page.id==='connections' || page.id==='application').map(page=><Fragment key={page.id}>{page.content}</Fragment>)}
          {endConnection}
        </>}
        </div>
        <nav className="agent-section-jumps" hidden={!agentsVisible || !(remoteActive || localHerdr)} aria-label={t('agentsSections')}>
          <button type="button" className="subtle-button" aria-label={t('herdrAgentsTitle')} aria-controls={`${agentContentId}-live`} aria-pressed={agentSection==='live'} onClick={()=>jumpAgentContent('live')}>{t('agentsJumpLive')}</button>
          <button type="button" className="subtle-button" aria-label={t('agentsReportedActivity')} aria-controls={`${agentContentId}-activity`} aria-pressed={agentSection==='activity'} onClick={()=>jumpAgentContent('activity')}>{t('agentsJumpActivity')}</button>
        </nav>
        <div ref={agentScroll} className="workspace-navigation-scroll" role={wideBoard && agentsVisible && view==='terminal'?'main':undefined} aria-label={wideBoard && agentsVisible && view==='terminal'?t('appAgents'):undefined} hidden={navigationEntry.mode==='connections'}>
        <PullToRefresh scroller={agentScroll} enabled={agentsVisible}/>
        <WorkspaceSessions sessions={sessions} activeId={activeId} compact={!wideSidebar} visible={navigationEntry.mode==='workspaces'} busy={pendingMuxRequest} onChoose={chooseLiveSession}/>{hostMultiplexers && active?.attached && !muxTools[active.id] && <p role="status">{t('muxVersionUnknown')}</p>}
        {/* Above the Herdr spaces list, which grows with the number of spaces. */}
        {sideMenuMode && navigationEntry.mode==='workspaces' && <div className="workspace-navigation-content">
          <div className="sidebar-heading"><span>{t('appWorkspaceTools')}</span></div>
          <nav className="workspace-tools-grid" aria-label={t('appWorkspaceTools')}>
            {[...primaryTools,...secondaryTools].filter(tool=>tool.id!=='agents' && !(tool.id==='sessions' && hostMultiplexers)).map(toolButton('subtle-button'))}
          </nav>
        </div>}
        {companionActive && active && <AgentPanel key={active.id} focusApproval={reviewFocus} inboxSessions={inboxSessions} installRequest={companionInstallRequest} onCompanionReady={source=>{const session=sessionsRef.current.find(item=>item.id===source);if(mounted.current && lease.current() && session?.connected && !session.local && !session.disposed && currentView.current.activeId===source && !closingSessions.current.has(source))setFirstRunHost(session.hostId);}} settingsTarget={agentSettingsTarget} settingsActive={preferences && agentSettingsActive} onOpenSetup={()=>showAgentSetup(active)} hostKey={active.hostId} hostLabel={active.local?localHostLabel(active.target):hosts.find(host=>host.id===active.hostId)?.name ?? active.destination} hosts={boardHosts} local={active.local} companionSource={active.local?companionSourceOf(localTools(localCapability,active.target)?.companionSource):undefined} showHerdr={false} activityVisible={agentSection==='activity'} sessionId={active.id} herdrSession={active.attached?.kind==='herdr'?active.attached.name:undefined} activityRef={reportedAgentContent} activityId={`${agentContentId}-activity`} renderNavigation={active.local&&!localHerdr?undefined:renderHerdrNavigation} visible={agentsVisible} onUseReportedHistory={source=>openReportedHistory(source,historyNavigationGeneration)} onOpenTerminal={target=>openNotificationTarget({sessionId:active.id,openTerminal:true,...target})} />}
        {localHerdr && !companionActive && navigationEntry.mode==='workspaces' && renderHerdrNavigation()}
        {navigationEntry.mode==='workspaces' && <div className="workspace-navigation-content">
          {hostMultiplexers && <>
            <button className="subtle-button" disabled={pendingMuxRequest} onClick={()=>visitView('sessions')}>{t('navigationManageSessions')}</button>
            {view==='sessions' && <p role="status">{t('navigationManagerOpen')}</p>}
          </>}
          {pickerVisible && active && <Suspense fallback={<p role="status">{t(jumpKind==='zellij'?'appReadingZellijDestinations':jumpKind==='rmux'?'appReadingRmuxDestinations':'appReadingTmuxDestinations')}</p>}><TmuxJumpPanel key={active.id} sessionId={active.id} paneServer={attachedPaneServer(active.attached)} zellij={active.attached?.kind==='zellij'?active.attached.name:undefined} onClose={()=>{if(!wideSidebar)setSidebar(false);}} onJump={isTmuxFamily(jumpKind)?snapshot=>tmuxJumped(active.id,snapshot):undefined} onBusyChange={busy=>{
            if(mounted.current && pickerOwner.current===currentPickerOwner)setPickerState({owner:currentPickerOwner,busy});
          }}/></Suspense>}
        </div>}
        </div>
        <div className="sidebar-bottom">
          <div>
            <ShieldCheck size={15} />
            <span>{t("appDirectConnectionLocalFirst")}</span>
          </div>
          <button
            className="about-button"
            onClick={() => {
              setAbout(true);
              setSidebar(false);
            }}
          >{t("appAboutLazyshVersion", {version: appVersion})}</button>
        </div>
      </aside>
      {sidebar && (
        <button
          className="sidebar-scrim"
          aria-label={t("appCloseHostMenu")}
          onClick={() => setSidebar(false)}
        />
      )}
      <main className={`workspace${fullAgent?" workspace-agent-full":""}${active && !wideSidebar ? " workspace-terminal-focus" : ""}${sideMenuMode ? " workspace-side-menu" : ""}`} data-single-session={sessions.length===1} inert={(!wideSidebar && sidebar) || (wideBoard && agentsVisible && view==='terminal')}>
        {native && <ThemeLinkPanel target={themeLinkTarget} />}
        {!sideMenuMode && <header className="workspace-header">
          <button
            ref={navigationTrigger}
            className="icon-button mobile-menu"
            aria-label={t("appOpenHosts")}
            onClick={openNavigation}
          >
            <Menu size={19} />
          </button>
          <div className="breadcrumb">
            <span>{t("appWorkspace")}</span>
            {active && (
              <>
                <ChevronRight size={13} />
                <button className="session-switcher-trigger" title={active.name} aria-label={t("appSwitchTerminalSession")} onClick={() => setSwitcher(true)}>{active.name}</button>
              </>
            )}
          </div>
          <div className="header-right">
            {sessionViewSwitch}
            <div ref={setTerminalControlsTarget} className="workspace-terminal-controls" />
            <button
              className="icon-button mobile-tools workspace-tools-trigger"
              aria-label={t("appWorkspaceTools")}
              onClick={() => setMobileTools(true)}
            >
              <Ellipsis size={18} />
            </button>
            <button
              className="icon-button"
              aria-label={t("appShareableUploads")}
              disabled={!native}
              onClick={() => setSharing(true)}
            >
              <Share2 size={16} />
            </button>
            <InboxHeaderButton open={()=>setInbox("inbox")} />
            <button
              className="icon-button"
              aria-label={t("appEncryptedSync")}
              disabled={!native}
              onClick={() => setSync(true)}
            >
              <Cloud size={16} />
            </button>
            <button
              className="icon-button preferences-button"
              aria-label={t("appPreferences")}
              onClick={() => setPreferences(true)}
            >
              <Settings size={16} />
            </button>
            <span className="connection-label">
              <span
                className={`status-dot ${active?.connected ? "" : "status-idle"}`}
              />
              {connectionLabel}
            </span>
            <button
              className="icon-button"
              aria-label={t("appSearchHosts")}
              onClick={() => setPalette(true)}
            >
              <Command size={16} />
            </button>
          </div>
        </header>}
        {!native && (
          <div className="browser-banner" role="status">{t("appBrowserPreviewSSHConnectionsRequireTheNativeLazyshApp")}{" "}
            <code>bun run dev</code>{" "}{t("appToConnect")}</div>
        )}
        {native && previousWorkspace.length > 0 && (
          <div className="browser-banner workspace-restore">{workspaceRestoreControls}</div>
        )}
        {error && (
          <div className="global-error" role="alert">
            <span>{uiErrorText(error)}</span>
            <button
              className="icon-button"
              aria-label={t("appDismissError")}
              onClick={() => setError("")}
            >
              <X size={16} />
            </button>
          </div>
        )}
        <TerminalEngineNotice onOpenSettings={()=>setPreferences(true)}/>
        {active?.transportNotice && <div className="browser-banner" role="status">{active.transportNotice}</div>}
        {sessions.length > 0 && (
          <div className="session-tabs">
            {sessions.map((session) => (
              <div
                className={`session-tab ${activeId === session.id ? "session-tab-active" : ""}`}
                key={session.id}
              >
                <button
                  role="tab"
                  id={`session-tab-${session.id}`}
                  aria-selected={activeId === session.id}
                  onClick={() => setActiveId(session.id)}
                >
                  <span
                    className={`status-dot ${session.connected ? "" : "status-idle"}`}
                  />
                  {session.name}
                </button>
                <button
                  className="icon-button"
                  aria-label={t("appDisconnectValue1", {value1: session.name})}
                  disabled={closingIds.includes(session.id)}
                  onClick={() => void closeSession(session)}
                >
                  <X size={13} />
                </button>
              </div>
            ))}
            <button
              className="icon-button"
              aria-label={t("appNewConnection")}
              onClick={() => setPalette(true)}
            >
              <Plus size={16} />
            </button>
            {/* Owns the tabs by reference: a tab list may not contain the Disconnect and New connection buttons. Last, so tab positions stay. */}
            <div role="tablist" aria-label={t("appTerminalConnections")} aria-owns={sessions.map((session) => `session-tab-${session.id}`).join(" ")} />
          </div>
        )}
        {active ? (
          <>
            {active.local && <p className="security-note">{t(localTool(localCapability,'companion',active.target)===undefined?"appLocalShellOnThisDeviceSSHHostToolsRemote":companionActive?"appLocalShellOnThisDeviceCompanion":"appLocalShellOnThisDeviceNoCompanion")}{localCapability.available && !hostMultiplexers && ` ${t("appLocalNoMultiplexer")}`}</p>}
            {active.local && active.target?.startsWith('wsl:') && !companionActive && <CompanionInstallPanel wsl sessionId={active.id} onInstalled={refreshLocalCapability}/>}
            {active.attached?.restoreName === null && <p className="security-note" role="status">{t("appUnsupportedTmuxRestoreName")}</p>}
            {view!=='terminal' && <nav className="context-navigation" aria-label={t('navigationContext')}>
              <button type="button" className="subtle-button" disabled={pendingMuxRequest} onClick={()=>returnToContext()}><ArrowLeft size={18} aria-hidden="true"/>{t('navigationBack')}</button>
              <span>{sessionViews.find(item=>item.id===view)?.label}</span>
              <button type="button" className="icon-button" title={t('navigationReturnTerminal')} aria-label={t('navigationReturnTerminal')} disabled={pendingMuxRequest} onClick={()=>returnToContext(true)}><TerminalSquare size={18} aria-hidden="true"/></button>
            </nav>}
            <div ref={gestureSurface} className="session-gesture-surface">
            {view==='terminal' && activeSessionView==='agent' && <div ref={setConsentTarget} />}
            {actionBarWanted && (sideMenuMode || (fullAgent && !wideSidebar)) && <div className="gesture-action-chrome">
              <button type="button" ref={navigationTrigger} className="icon-button" aria-label={t('appOpenHosts')} onClick={openNavigation}><Menu size={19} aria-hidden="true"/></button>
              {view==='terminal' && agentViewOffered(active) && <button type="button" className="icon-button" aria-label={t(activeSessionView==='terminal' ? 'sessionViewAgent' : 'sessionViewTerminal')} onClick={()=>chooseSessionView(active,activeSessionView==='terminal'?'agent':'terminal')}>{activeSessionView==='terminal'?<Bot size={18} aria-hidden="true"/>:<TerminalSquare size={18} aria-hidden="true"/>}</button>}
              {view==='terminal' && <div ref={setBottomMenuTarget} />}
            </div>}
            <div ref={measureSessionBody} className="session-body" data-session-view={view==='terminal' ? activeSessionView : undefined}>
              <Suspense
                fallback={
                  <p className="loading" role="status">{t("appOpeningTerminal")}</p>
                }
              >
                {sessions.map((session) => (
                  <TerminalPane
                    key={`${session.id}:${session.adapter.backend}`}
                    session={session}
                    active={activeId === session.id && view === "terminal" && sessionViewOf(session) !== "agent"}
                    swiping={swipeFrom!==null && activeId === session.id}
                    typingActivation={typingTerminal === session.id}
                    herdrNavigationOnly={!muxTools[session.id]?.some(tool=>tool.kind==='herdr' && tool.support==='full')}
                    reportError={setError}
                    onBackChange={bindTerminalBack}
                    onOpenShortcutSettings={()=>{setPreferencesInitialPage('preferencesTextSnippets');setPreferences(true);}}
                    controlsTarget={terminalControlsTarget}
                    inlineHerdrSwitch={sideMenuMode}
                    bottomMenuTarget={bottomMenuTarget}
                    consentTarget={activeId === session.id && sessionViewOf(session) === "agent" ? consentTarget : null}
                    onOpenBottomMenu={mobileTools ? () => setMobileTools(false) : undefined}
                    onOpenAttachments={(!session.local || localView(localCapability,'attachments',session.target)) && session.connected && !closingIds.includes(session.id) ? target => openTerminalAttachments(session, target) : undefined}
                    notice={connectionNotice(session)}
                    hostBrowserOffered={activeId === session.id && remoteActive && hostBrowserOffered}
                    agentsNavigationAvailable={!session.local || (activeId === session.id && !agentsNavigationUnavailable)}
                  />
                ))}
                {sessions.filter(session=>agentMounted.includes(session.id) && agentViewOffered(session)).map(session=>(
                  <Suspense key={session.id} fallback={null}>
                  <AgentView images={agentImages} sessionId={session.id} hostKey={session.hostId} full={fullAgent} onToggleFull={toggleAgentFull} nativeCodexOffered={canStartNativeCodex(session)} shown={activeId === session.id && view === "terminal" && (sessionViewOf(session) !== "terminal" || swipeFrom!==null)}
                    tmux={native && session.attached?.kind==='tmux'} paneServer={attachedPaneServer(session.attached)} tmuxSession={native && isTmuxFamily(session.attached?.kind) ? session.attached?.name : undefined} zellijSession={native && session.attached?.kind==='zellij' ? session.attached.name : undefined} launchedTerminal={session.launchedTerminal} launchDraft={session.launchDraft} herdrSession={native && session.attached?.kind==='herdr' ? session.attached.name : undefined} herdrLaunch={!!muxTools[session.id]?.some(tool=>tool.kind==='herdr' && tool.support==='full')} terminalInput={terminalInputFor(session,muxTools[session.id],true)} terminal={session.adapter} onShowTerminal={()=>chooseSessionView(session,'terminal')}
                    onEnterHerdr={(name,target,owner,current)=>openHerdrTarget(session,name,target,owner,current,true)} onOpenCompanion={()=>showAgentSetup(session)} onOpenCompanionUpdate={session.local?undefined:()=>showAgentSetup(session,true)} onOpenTerminal={(request,draft)=>openAgentTerminal(session,request,draft)} />
                  </Suspense>
                ))}
                {view === "usage" && inbox !== "usage" && usageContent}
                {companionActive && (view === "chat" || keptChat?.sessionId === active.id) && (
                  <ChatPanel
                    key={`${active.id}:${keptChat?.sessionId === active.id ? keptChat.generation : (keptChat?.generation ?? 0) + 1}`}
                    sessionId={active.id}
                    shown={view === "chat"}
                    onOpenTerminal={() => setView("terminal")}
                    reportedHistory={reportedHistory?.sessionId===active.id ? reportedHistory : undefined}
                    terminalInput={terminalInputFor(active,muxTools[active.id])}
                  />
                )}
                {active.connected && (!active.local || localView(localCapability,'preview',active.target)) && view === "preview" && (
                  <PreviewPanel key={active.id} sessionId={active.id} hostKey={active.hostId} initialTarget={browserPreview?.sessionId === active.id ? browserPreview.target : undefined} onConsumeTarget={() => setBrowserPreview(null)} />
                )}
                {active.connected && (!active.local || localView(localCapability,'attachments',active.target)) && view === "attachments" && (
                  <AttachmentPanel key={active.id} sessionId={active.id} onPastePath={pasteAttachmentPath} {...composerAttachment===active.id ? {onAttach:addComposerAttachment,attachTarget:'composer' as const} : {}} onRestoreFileTransfer={active.mosh && hosts.some(host=>host.id===active.hostId) ? restored=>{const host=hosts.find(host=>host.id===active.hostId);if(host)setFileRecovery({sessionId:active.id,host,restored});}:undefined} />
                )}
                {active.connected && view === "voice" && (
                  <VoicePanel key={active.id} sessionId={active.id} onDirectDictation={deliverDictation} onBusyChange={setVoiceBusy} settingsBusy={cloudSettingsBusy} onOpenCloudSettings={()=>{setPreferencesInitialPage('cloud-voice');setPreferences(true);}} onOpenModelSettings={()=>{setPreferencesInitialPage('voice-models');setPreferences(true);}} />
                )}
                {active.connected && (!active.local || localView(localCapability,'devices',active.target)) && view === "devices" && (
                  <DevicePanel key={active.id} sessionId={active.id} />
                )}
                {remoteActive && hostBrowserOffered && hostBrowserKept === active.id && (
                  <HostBrowserPanel key={`host-browser-${active.id}`} sessionId={active.id} visible={view === "hostBrowser"} onOpenOnDevice={openHostBrowserOnDevice} {...hostBrowserOpen?.sessionId === active.id ? {open: hostBrowserOpen} : {}} />
                )}
                {active.connected && (!active.local || localView(localCapability,'files',active.target)) && view === "files" && (
                  <FilesPanel key={active.id} sessionId={active.id} target={filesTarget?.sessionId===active.id&&filesTarget.view==='files'?filesTarget.path:undefined} onTarget={()=>setFilesTarget(undefined)} />
                )}
                {active.connected && (!active.local || localView(localCapability,'diff',active.target)) && view === "diff" && (
                  <RepositoryPanel key={active.id} sessionId={active.id} target={filesTarget?.sessionId===active.id&&filesTarget.view==='diff'?filesTarget.path:undefined} onTarget={()=>setFilesTarget(undefined)} />
                )}
                {companionActive && <div hidden={view!=='apple'}><AppleStatusPanel key={active.id} sessionId={active.id} usage={appleUsage[active.id] ?? null} onReview={id=>{setReviewFocus(id?{id}:undefined);showNavigation('agents');}} /></div>}
                {active.connected && (hostMultiplexers || managedHerdrHere) && view === "sessions" && (
                  <MuxPanel
                    key={active.id}
                    sessionId={active.id}
                    attached={active.attached}
                    requested={muxLaunch?.sessionId===active.id ? muxLaunch : undefined}
                    onCancel={active.local && pendingMuxRequest ? ()=>{setMuxLaunch(undefined);setView('terminal');} : undefined}
                    onTools={tools=>{const sessionId=active.id;setMuxTools(value=>({...value,[sessionId]:tools}));}}
                    onLocalHerdrChanged={managedHerdrHere ? refreshLocalCapability : undefined}
                    onAttach={(name, kind, server, existing) => attachTmux(active, name, kind, server,
                      muxLaunch?.sessionId===active.id ? muxLaunch.lease : lease, undefined, undefined, true, existing)}
                  />
                )}
                {!active.connected && view !== "terminal" && (
                  <div className="panel-empty">
                    <Unplug size={28} />
                    <h3>{t("appThisConnectionHasEnded")}</h3>
                    <p>{t("appConnectAgainFromHostsToReadLiveData")}</p>
                  </div>
                )}
              </Suspense>
            </div>
            </div>
            <footer className="workspace-footer" data-view={view}>
              {active.connected && usageItem!=='hidden' && <AccountUsageBar model={accountUsage} onOpen={()=>visitView('usage')} onShown={setUsageBarShown}/>}
              <span>
                {active.local ? <TerminalSquare size={12}/> : <ShieldCheck size={12} />}
                {active.destination}
              </span>
              <span>
                {active.connected ? active.local ? t("appLocalPTY") : active.mosh ? "Mosh" : active.et ? "ET" : "SSH" : t("appDisconnected")}
                <i />{t("appUTF8")}<i />{terminalEngineName(active.selection.id)}<i />{t("appXterm256color")}</span>
            </footer>
          </>
        ) : !wideSidebar && (!loaded || hosts.length>0 || sessions.some(session=>session.connected)) ? (
          <section className="phone-home" aria-labelledby="phone-home-title" hidden={sidebar}>
            {firstRunCard}
            <PhoneActiveSessions sessions={sessions} onChoose={chooseLiveSession}/>
            <div className="phone-home-heading"><h1 id="phone-home-title">{t('homeSavedConnections')}</h1></div>
            {!loaded ? <p role="status">{t('appLoadingHosts')}</p> : <ul className="phone-home-hosts">{hosts.map(host=><li key={host.id}>
              <button type="button" aria-label={t('homeOpenSavedValue1',{value1:host.name})} aria-describedby={host.transport==='mosh' || host.transport==='et' ? `${hostListId}-${host.id}-home-transport` : undefined} onClick={()=>{chooseHost(host);setRowHost(host);}}>
                <span className="host-symbol" data-tone={hostTone(host.name)} aria-hidden="true">{Array.from(host.name.trim())[0]?.toLocaleUpperCase() ?? <Server size={17}/>}</span>
                <span className="phone-home-host-text"><strong>{host.name}</strong><small>{host.username}@{host.hostname}{host.port!==22 ? `:${host.port}` : ''}</small></span>
                {(host.transport==='mosh' || host.transport==='et') && <span className="host-transport" id={`${hostListId}-${host.id}-home-transport`}>{host.transport==='mosh'?'Mosh':'ET'}</span>}
                <ChevronRight size={17} aria-hidden="true"/>
              </button>
              {fromRow && connectingHost===host && <div ref={setRowSlot}/>}
            </li>)}</ul>}
            <button type="button" className="primary-button phone-home-add" disabled={!native} onClick={()=>setEditor('new')}><Plus size={18} aria-hidden="true"/>{t('appAddHost')}</button>
          </section>
        ) : (
          <div className="welcome">
            <div className="welcome-content">
              {firstRunCard}
              <img className="welcome-brand-mark" src={bedModeMark} alt="lazysh" width={112} height={112}/>
              <p className="welcome-kicker">{t("appALittleCloserToYourMachines")}</p>
              <h1>{t("appGoodWorkDoesnT")}<br />{t("appNeedADesk")}</h1>
              <p className="welcome-copy">{t("appYourTerminalYourAgentsYourOwnInfrastructure")}<br />{t("appConnectOverSSHAndPickUpWhereYouLeft")}</p>
              <button
                className="primary-button welcome-connect"
                disabled={!native}
                onClick={() =>
                  hosts.length ? setPalette(true) : setEditor("new")
                }
              >
                <Plus size={17} />
                {hosts.length ? t("appConnectToAHost") : t("appAddYourFirstHost")}
                <ChevronRight size={16} />
              </button>
              <div className="welcome-features">
                <span>
                  <TerminalSquare size={16} />{t("appARealTerminal")}</span>
                <span>
                  <Bot size={16} />{t("appBuiltForAgents")}</span>
                <span>
                  <ShieldCheck size={16} />{t("appNoSessionRelay")}</span>
              </div>
            </div>
            <div className="welcome-bottom">
              <span>{t("appWorksWithTheToolsYouAlreadyUse")}</span>
              <div>{t("appClaudeCode")}{" "}<i />{" "}{t("appCodex")}{" "}<i />{" "}{t("appOpenCode")}{" "}<i />{" "}{t("appTmux")}</div>
            </div>
          </div>
        )}
      </main>
      {editor && (
        <HostEditor
          hosts={hosts}
          initial={editor === "new" ? null : editor}
          save={saveHost}
          focusMultiplexer={editorMux}
          close={() => {setEditor(null);setEditorMux(false);}}
        />
      )}
      {fileRecovery && <ConnectDialog key={`file-recovery-${fileRecovery.sessionId}`} host={fileRecovery.host} hosts={hosts} connected={()=>{}} recovery={{sessionId:fileRecovery.sessionId,current:fileRecovery.current,restored:()=>{fileRecovery.restored();setFileRecovery(null);}}} close={()=>setFileRecovery(null)} />}
      {signInRecovery && <ConnectDialog key={`reconnect-${signInRecovery.sessionId}`} host={signInRecovery.host} hosts={hosts} reconnect={signInRecovery.intent}
        connected={fresh=>signedInAfterLoss(signInRecovery.sessionId,fresh)} close={()=>setSignInRecovery(null)}/>}
      {connectingHost && (
        <ConnectDialog
          key={connectingHost.id}
          hosts={hostLaunch ? [...hostLaunch.hosts] : hosts}
          host={connectingHost}
          launch={hostLaunch}
          row={fromRow ? {slot:rowSlot} : undefined}
          connected={(session,chooseSession)=>{
            if(fromRow && !chooseSession && !connectingHost.defaultMultiplexer)setConnectedOffer(session.id);
            sessionConnected(session,hostLaunch,true,chooseSession);
          }}
          editHost={hostLaunch ? undefined : id=>{const target=hosts.find(item=>item.id===id);if(target){setConnectingHost(null);setEditor(target);}}}
          close={() => {setConnectingHost(null);setHostLaunch(undefined);setRowHost(null);}}
        />
      )}
      {connectedOffer && active?.id===connectedOffer && active.connected && !connectingHost && <ConnectedSheet key={connectedOffer} sessionId={connectedOffer}
        close={()=>setConnectedOffer(null)}
        onAttach={(name,kind,existing)=>attachTmux(active,name,kind,undefined,lease,undefined,undefined,true,existing)}
        onType={text=>api.write(active.id,text)} />}
      {deleting && (
        <Dialog title={t("appDeleteHost")} close={() => setDeleting(null)}>
          <div className="form-stack">
            <p>{t("appRemove")}{" "}<strong>{deleting.name}</strong>{" "}{t("appAndItsPinnedHostKeyFromLazyshNothingOn")}</p>
            <div className="dialog-actions">
              <button
                className="subtle-button"
                onClick={() => setDeleting(null)}
              >{t("appCancel")}</button>
              <button
                className="danger-button"
                onClick={() => void deleteHost()}
              >{t("appDeleteHost")}</button>
            </div>
          </div>
        </Dialog>
      )}
      {palette && (
        <Dialog title={t("paletteTitle")} close={closePalette}>
          <CommandPalette query={search} onQuery={setSearch} onDone={closePalette} note={native ? undefined : t("appOpenTheNativeAppToManageSSHHosts")}
            commands={paletteCommands({native, hosts, sessions, activeId, tools: sessionViews, currentTool: view, navigationBusy: pendingMuxRequest, navigationKeys,
              local: {available: localCapability.available, busy: openingLocal, reason: localCapability.reason},
              run: {host: chooseHost, local: () => void openLocalTerminal(), addHost: () => setEditor("new"), session: chooseLiveSession,
                tool: id => id === "agents" ? showNavigation("agents") : visitView(id as View), workspaces: () => showNavigation("workspaces"),
                switcher: () => setSwitcher(true), closeActive: () => { if (active) void closeSession(active); },
                preferences: () => setPreferences(true), push: () => setPushSettings(true), inbox: () => setInbox("inbox"),
                sync: () => setSync(true), sharing: () => setSharing(true), about: () => setAbout(true)}})}/>
        </Dialog>
      )}
      {preferences && (
        <Dialog mobilePresentation="page" title={t("appPreferences")} close={() => setPreferences(false)}>
          <div className="preferences-content">
          <div ref={setThemeLinkTarget} />
          <PreferencesPanel initialPage={preferencesInitialPage} onSelectedChange={agentSettingsChanged} footer={t('settingsVersionFooter',{version:appVersion})} terminalEngine={active && describeTerminalEngine(active.selection)} usageAccounts={accountUsage.response?.report?.entries} pages={[
            ...(native?[{id:'connections',section:'general',title:t('preferencesCategoryConnections'),value:t('syncHostCount',{count:hosts.length,value:formatNumber(hosts.length)}),content:<section aria-label={t('defaultMuxLabel')}>
            <h3>{t('defaultMuxLabel')}</h3>
            <p>{t('defaultMuxPreferencesHint')}</p>
            {hosts.map(host => <button type="button" key={host.id} onClick={()=>{setPreferences(false);setEditorMux(true);setEditor(host);}}>{t('appEditValue1',{value1:host.name})}</button>)}
            {!hosts.length && <button type="button" onClick={()=>{setPreferences(false);setEditor('new');}}>{t('appAddHost')}</button>}
            <h3>{t('appHostBrowser')}</h3>
            <HostBrowserDataSaver/>
          </section>}]:[]),
            {id:'notifications',section:'agents',title:t('preferencesCategoryNotifications'),value:t('appRemotePushSettings'),whenOpen:true,content:<Suspense fallback={<p>{t("appLoadingPushSettings")}</p>}><PushSettingsPanel /><RemoteNotificationsPanel /></Suspense>},
            {id:'inbox',section:'agents',title:t('appNotificationInbox'),disabled:!native,value:native?undefined:t('settingsNativeOnly'),whenOpen:true,content:<NotificationPanel sessions={inboxSessions} />},
            {id:'agent-images',section:'agents',title:t('agentImagesShow'),content:<fieldset>
              <legend>{t('agentImagesShow')}</legend>
              {(Object.keys(agentNames) as (keyof typeof agentNames)[]).map(agent=><label key={agent}>
                <input type="checkbox" checked={agentImages[agent]} onChange={event=>{
                  const next={...agentImages,[agent]:event.target.checked};
                  setAgentImages(next);
                  saveAgentImages(next);
                }}/>{agentNames[agent]}
              </label>)}
            </fieldset>},
            {id:'agent-yolo',section:'agents',title:t('agentYoloDefaultsTitle'),content:<YoloDefaults/>},
            {id:'agents',section:'agents',title:t('appAgents'),disabled:!companionActive||pendingMuxRequest,value:companionActive?active?.name:t('settingsNeedsSession'),keywords:[t('keepAwakeLabel'),t('companionInstallTitle'),t('hooksTitle'),t('companionSettingsTitle'),t('companionTranscript'),t('companionUsage'),t('companionDevices'),t('companionAutoUpdate'),t('companionStreaming'),t('companionPortScan'),t('accountQuotaSwitch')],content:<div ref={setAgentSettingsTarget}/>},
            {id:'voice',section:'agents',title:t('appDictate'),disabled:!voiceReady,value:voiceReady?active?.name:active?t('settingsVoiceUnavailable'):t('settingsNeedsSession'),onSelect:()=>{setPreferences(false);visitView('voice');}},
            {id:'cloud-voice',section:'agents',title:t('cloudSettingsTitle'),disabled:!native,value:native?undefined:t('settingsNativeOnly'),whenOpen:true,content:<CloudVoicePreferences disabled={voiceBusy} onBusy={setCloudSettingsBusy}/>},
            {id:'voice-models',section:'agents',title:t('voiceModelSettingsTitle'),disabled:!native,value:native?undefined:t('settingsNativeOnly'),whenOpen:true,content:<VoiceModelSettingsPanel disabled={voiceBusy} onBusy={setCloudSettingsBusy}/>},
            {id:'security',section:'security',title:t('preferencesCategorySecurity'),content:<AccessPanel/>},
            {id:'sync',section:'security',title:t('appEncryptedSync'),disabled:!native,value:native?undefined:t('settingsNativeOnly'),whenOpen:true,content:<Suspense fallback={<p>{t("appOpeningSync")}</p>}><SyncPanel onHostsChanged={() => void loadHosts()} /></Suspense>},
            ...(native?[{id:'auth-signin',section:'general',title:t('authSettingsTitle'),content:<AuthSignInSettings hosts={hosts} session={active&&!active.local&&active.connected?{id:active.id,hostName:hosts.find(host=>host.id===active.hostId)?.name??active.destination}:undefined}/>}]:[]),
            {id:'sharing',section:'general',title:t('appShareableUploads'),disabled:!native,value:native?undefined:t('settingsNativeOnly'),onSelect:()=>{setPreferences(false);setSharing(true);}},
            ...(gesturePhone?[{id:'gestures',section:'help',title:t('gestureHelpTitle'),content:<Suspense fallback={null}><GestureTourHelp notes={tourNotes} play={()=>{setPreferences(false);gestureTour.show();}}/></Suspense>}]:[]),
            {id:'about',section:'help',title:t('appAboutLazysh'),onSelect:()=>{setPreferences(false);setAbout(true);}},
          ]}/>
          </div>
        </Dialog>
      )}
      {pushSettings && <Dialog mobilePresentation="page" title={t("appRemotePushSettings")} close={()=>setPushSettings(false)}>
        <Suspense fallback={<p>{t("appLoadingPushSettings")}</p>}><PushSettingsPanel /><RemoteNotificationsPanel /></Suspense>
      </Dialog>}

      {switcher && <Dialog title={t("appSwitchTerminalSession")} close={()=>setSwitcher(false)}>
        <div className="session-switcher" data-layout={sessionLayout}>
          {sessions.map(session=><button className="session-choice" key={session.id} type="button" aria-current={session.id === activeId ? "true" : undefined} onClick={()=>{setActiveId(session.id);setSwitcher(false);setView('terminal');}}><span className="session-choice-name">{session.name}</span><span className="session-choice-destination">{session.destination}</span>{session.connected && <SessionThumbnail adapter={session.adapter}/>}</button>)}
          <p>{t("sessionCount", {count: sessions.length})}</p>
          {!wideSidebar && active && <button className="session-home-choice" type="button" onClick={()=>{setActiveId(null);setSwitcher(false);setView('terminal');setSidebar(false);}}><span>{t('homeShowHome')}</span></button>}
          {!sessions.length && <p>{t("appNoTerminalSessionsAreOpen")}</p>}
        </div>
      </Dialog>}
      {native && <>
        <NotificationMonitor sessions={inboxSessions} />
        <RemoteTapMonitor sessions={inboxSessions} ready={!restoring} onOpen={openNotificationTarget} onFallback={async () => {
          if (!mounted.current || !lease.current()) return false;
          setInbox("inbox");
          return true;
        }} />
      </>}
      {inbox && (
        <Dialog mobilePresentation="page" title={t("appNotificationInbox")} close={() => setInbox(false)}>
          <div className="segmented inbox-segments" role="group" aria-label={t("appNotificationInbox")}>
            <button type="button" aria-pressed={inbox==="inbox"} onClick={()=>setInbox("inbox")}>{t("inboxTitle")}</button>
            <button type="button" aria-pressed={inbox==="usage"} onClick={()=>setInbox("usage")}>{t("appUsage")}</button>
          </div>
          <NotificationPanel sessions={inboxSessions} hidden={inbox==="usage"}/>
          {inbox==="usage" && (usageContent || <p className="inbox-usage-empty" role="status">{t("accountUsageDisconnected")}</p>)}
        </Dialog>
      )}
      {gestureTour.open && <Dialog title={t("gestureTourTitle")} close={gestureTour.dismiss} initialFocus={()=>document.querySelector<HTMLElement>('.gt .primary-button')}>
        <Suspense fallback={null}><GestureTour notes={tourNotes} finish={gestureTour.dismiss}/></Suspense>
      </Dialog>}
      {about && (
        <Dialog mobilePresentation="page" title={t("appAboutLazysh")} close={() => setAbout(false)}>
          <Suspense fallback={<p>{t("appLoadingLicense")}</p>}>
            <AboutPanel />
          </Suspense>
        </Dialog>
      )}
      {mobileTools && (
        <Dialog title={t("appWorkspaceTools")} close={() => setMobileTools(false)}>
          <div className="workspace-tools-content">
            <WorkspaceToolsCarousel initialPage={rememberedToolsPage()} onPageChange={rememberToolsPage} pages={workspaceToolsPages}/>
            {!sideMenuMode && <div className="workspace-tools-group" ref={setBottomMenuTarget} />}
            {endConnection}
          </div>
        </Dialog>
      )}
      {sharing && (
        <Dialog mobilePresentation="page" title={t("appShareableUploads")} close={() => setSharing(false)}>
          <Suspense fallback={<p>{t("appLoadingSharing")}</p>}>
            <SharePanel />
          </Suspense>
        </Dialog>
      )}
      {sync && (
        <Dialog mobilePresentation="page" title={t("appEncryptedSync")} close={() => setSync(false)}>
          <Suspense fallback={<p>{t("appOpeningSync")}</p>}>
            <SyncPanel onHostsChanged={() => void loadHosts()} />
          </Suspense>
        </Dialog>
      )}
    </div>
  );
}
