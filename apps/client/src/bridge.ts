import { protectedInvoke as invoke, bindProtectedInvoke, captureAccess, channelSessionOutput, guardAccessCallback, type AccessLease } from './access';
import { Channel, invoke as acknowledgeInvoke, isTauri } from "@tauri-apps/api/core";
import type { RuntimeTransport } from './terminalAdapter';
import type { AuthHint } from './authHints';
import { registerSessionOutput } from './pendingSessions';
import { zellijSnapshot, type ZellijJumpTabs } from './zellijJump';
import { parseHostSetup, type HostSetupRequest } from './hostSetup';

export type TransportMode = 'auto' | 'ssh' | 'mosh' | 'et';
export type UsageFreshness = "fresh" | "stale" | "unknown";
export type RecordedUsageContext = {
  source: "codex_token_count" | "claude_last_response"; usedTokens: number | null; limitTokens: number | null;
  /** The recorded window minus the last response; absent from older companions. */
  remainingTokens?: number | null;
  recordedAt: string | null; freshness: UsageFreshness;
};
export type RecordedProviderWindow = {
  provider: "codex"; accountId: null; limitId: string | null; kind: "primary" | "secondary";
  usedPercent: number; windowMinutes: number | null; resetsAt: string | null;
  recordedAt: string | null; freshness: UsageFreshness;
};
export type MoshOptions = {serverPath: string; portMin: number; portMax: number};
export type EtOptions = {serverPath: string; port: number};
export type AutoOptions = {mosh: MoshOptions; et: EtOptions};
export type Host = {
  id: string;
  name: string;
  hostname: string;
  port: number;
  username: string;
  fingerprint?: string | null;
  jumpHostId?: string | null;
  credentialsStored?: boolean;
  forwardAgent?: boolean;
  biometricUnlock?: boolean;
  clientEnvironment?: boolean;
  defaultMultiplexer?: Pick<MultiplexerEntry,'kind'|'name'|'backend'> | null;
  transport?: TransportMode | null;
  mosh?: MoshOptions | null;
  et?: EtOptions | null;
};
export type SshEvent =
  | { type: "hosttoolsrestored" }
  | { type: "hosttoolsstatus" }
  | { type: "panefocuschanged" }
  | { type: "data"; data: number[] }
  | { type: "closed"; message?: string; lost?: boolean }
  | { type: "authHint"; hint: AuthHint };
export type SshError = { kind: string; message: string; connectReason?: "lookup" | "refused"; fingerprint?: string; hostId?: string };
export type FileEntry = { name: string; isDir: boolean; size: number };
export type MuxSession = {
  id: string;
  name: string;
  windows: number;
  attached: boolean;
  /** When the server started the session, in seconds since the epoch. */
  created?: number;
};
export type Credentials = {
  password?: string;
  privateKey?: string;
  passphrase?: string;
};
export type MultiplexerKind = 'tmux' | 'rmux' | 'herdr' | 'zellij' | 'rex';
/** Discovery's per-host version gate: `missing` names capabilities this version lacks; `unsupported` carries a `reason`; `schemaVersion` is the Herdr API schema the host printed. */
export type MultiplexerTool = { kind: Exclude<MultiplexerKind,'rex'>; version: string | null; schemaVersion?: number; support: 'full' | 'degraded' | 'unsupported'; missing: string[]; reason?: 'capabilities' | 'daemonWire' };
export type MultiplexerEntry = {kind:MultiplexerKind;name:string;tmuxServer?:string;createIfMissing?:boolean;/** Herdr only: the backend the connection captures, so a restored entry names the one it ran on. */backend?:'system'|'managed'};
export type HerdrNavigationTarget =
  | {kind:'workspace';workspace:string}
  | {kind:'tab';workspace:string;tab:string}
  | {kind:'pane';workspace:string;tab:string;pane:string;terminal:string};
/** One pane of a tmux window. `title` is empty while the pane still has tmux's default title (the host name). */
export type TmuxJumpPane = { id: string; index: number; title: string; command: string; active: boolean };
/** `panes`, `zoomed` and `current.paneId` come from a host-side binding that lists panes; without them the tree stays at the window level. */
export type TmuxJumpSnapshot = {
  generation: string;
  current: { sessionId: string; windowId: string; paneId?: string };
  /** Zellij only: tab jumps require exactly one attached client and no conflicting active tabs. */
  zellijClientState?: 'none' | 'multiple' | 'inconsistent';
  sessions: { id: string; name: string; restoreName: string | null; windows: { id: string; index: number; name: string; zoomed?: boolean; panes?: TmuxJumpPane[] }[] }[];
};

/** What to show before a sign-in page opens on this device: the host, never the query. */
export type AuthUrlInspection = {host: string; warnings: ('insecure' | 'punycode')[]; callbackPorts: number[]; /** The path of each callback, in the same order, without a query. */ callbackPaths: string[]};
export type AuthUrlOutcome = 'opened' | 'notified';
/** Why a sign-in tunnel ended (#1511). Fixed names only: the tunnel never reports a request, so no `code` or `state` is here. */
export type AuthTunnelEndReason = 'callbackDelivered' | 'timeout' | 'cancelled' | 'sessionEnded' | 'lockEnded' | 'hostStoppedListening' | 'forwardingDisabled' | 'controlConnectionLost';
export type AuthTunnelEvent = {type: 'callback'} | {type: 'ended'; reason: AuthTunnelEndReason};
export type AuthTunnel = {id: string; sessionId: string; port: number; addresses: string[]};
/** What the host's `browser-watch` channel reports (#1512): a page a host program asked to open, checked by the native side. */
export type BrowserEvent =
  | {type: 'ready'}
  | {type: 'open'; id: string; url: string; launcher: string; chain: string[]}
  | {type: 'unavailable'; reason: 'companion_required' | 'unsupported_protocol'}
  | {type: 'closed'; reason: string};
/** Whether the browser shim is installed on a host and a device watches it; `null` when the host's companion lacks it. */
export type BrowserShimStatus = {installed: boolean; attached: boolean} | null;
/** What the engine needs to know about a sign-in: a port and a path, never a query. */
export type AuthTunnelHint = {port: number; path?: string; evidence: 'launcher' | 'url' | 'listener'; confirmed?: boolean; owner?: 'sessionUser' | 'otherUser' | 'unknown'; family?: 'v4' | 'v6'};
/** `allow` is the user's answer for this flow; `policy` is the host's saved choice, which the engine still checks. */
export type AuthTunnelConsent = {kind: 'allow'; confirmRisky?: boolean} | {kind: 'policy'; policy: 'ask' | 'always' | 'never'};
export type HostFileAction = 'save' | 'open' | 'share';
export type HostFileStat = {path: string; name: string; kind: 'file' | 'directory' | 'other'; size: number; link: string | null; actions: HostFileAction[]};
export type HostFileProgress = {bytes: number; total: number | null};
export const native = isTauri();
function remoteInvoke<T>(command:string, args:{sessionId:string}&Record<string,unknown>):Promise<T> {
  if(args.sessionId.startsWith('local:')) return Promise.reject(new Error('This tool requires an SSH connection.'));
  return invoke<T>(command,args);
}
function createSession(command: string, args: Record<string,unknown>, onEvent: (event:SshEvent)=>void) {
  // A session on the native data path starts on its core's Channel: the core reads the output in Rust, and `onEvent` only sees what is not output.
  const link = (onEvent as {link?: RuntimeTransport}).link;
  if (link) {
    const started = invoke<{sessionId:string}>(command, {...args,events:link.events});
    link.bind(started.then(result => result.sessionId));
    return started;
  }
  const events = new Channel<SshEvent>();
  const disposeOutput = channelSessionOutput(events, onEvent);
  return invoke<{sessionId:string}>(command, {...args,events}).then(result=>{
    registerSessionOutput(result.sessionId,disposeOutput); return result;
  }, error=>{disposeOutput();throw error;});
}
function createRemoteSession(command:string,args:{sessionId:string}&Record<string,unknown>,onEvent:(event:SshEvent)=>void) {
  if(args.sessionId.startsWith('local:'))return Promise.reject(new Error('This tool requires an SSH connection.'));
  return createSession(command,args,onEvent);
}
function installCompanionVia(command:'install_companion'|'install_companion_from_device'|'install_managed_herdr'|'install_setup_managed_herdr'|'rollback_companion',sessionId:string,onProgress:(value:unknown)=>void,extra:Record<string,string>={}) {
  // A local session takes the host route (a WSL distribution installs the companion itself) and the managed Herdr (this Linux device).
  if(sessionId.startsWith('local:') && command!=='install_companion' && command!=='install_managed_herdr')return Promise.reject(new Error('This tool requires an SSH connection.'));
  const progress=new Channel<unknown>();progress.onmessage=guardAccessCallback(onProgress);
  return invoke<unknown>(command,{sessionId,...extra,progress}).finally(()=>{progress.onmessage=()=>{};});
}
type TerminalAdmission = {lease: AccessLease; tail: Promise<void>; pending: number; overflowed: boolean;
  queuedText?: {data: string}};
const terminalAdmissions = new Map<string,TerminalAdmission>();
const terminalAdmissionLimit = 32;
// Even at three UTF-8 bytes per UTF-16 unit, a typing batch stays below the native write limit.
const terminalTypingBatchUnits = 1024;

function isPrintableKey(data: string) {
  const code = data.codePointAt(0);
  return code !== undefined && data.length === (code > 0xffff ? 2 : 1)
    && code >= 0x20 && (code < 0x7f || code > 0x9f) && (code < 0xd800 || code > 0xdfff);
}

// The native FIFO starts at admission, so separate async invokes can reorder before reaching it.
function writeTerminal(sessionId:string,data:string,steps?:string[],repeatCurrent?:()=>boolean) {
  const lease=captureAccess(),previous=terminalAdmissions.get(sessionId);
  const current=previous?.lease.current()?previous:undefined;
  const typing=steps===undefined && isPrintableKey(data);
  const batch=current?.queuedText;
  // Only append to text that has not started the native call. Control keys and paced sequences stay separate.
  if(current && !current.overflowed && batch && typing && batch.data.length+data.length<=terminalTypingBatchUnits){
    batch.data+=data;
    return current.tail;
  }
  if(current&&(current.overflowed||current.pending>=terminalAdmissionLimit)){
    current.overflowed=true;
    return Promise.reject({kind:'backpressure',source:'renderer-admission',message:'Terminal input queue is full'});
  }
  const command=sessionId.startsWith('local:')?'local_write':'write_stdin';
  const args={sessionId,data,...(steps===undefined?{}:{steps:[...steps]})};
  const queue:TerminalAdmission=current??{lease,tail:Promise.resolve(),pending:0,overflowed:false};
  const dispatch=()=>{
    if(queue.queuedText===args)queue.queuedText=undefined;
    return bindProtectedInvoke(lease)<void>(command,args);
  };
  queue.pending++;
  queue.queuedText=current && typing ? args : undefined;
  // Failure stops the already queued suffix; never retry a key or send Enter past a refused key.
  const admit=()=>repeatCurrent?.()===false?Promise.resolve():dispatch();
  const admitted=current?current.tail.then(admit):admit();
  queue.tail=admitted.finally(()=>{
    if(--queue.pending===0&&terminalAdmissions.get(sessionId)===queue)terminalAdmissions.delete(sessionId);
  });
  terminalAdmissions.set(sessionId,queue);
  return queue.tail;
}

export const api = {
  accountUsage: (sessionId:string) => invoke<import("./accountUsageReport").AccountUsageResponse>("account_usage", {sessionId}),
  /** The hook commands run on the host's companion; a local session runs it on this device, so they take any session id. */
  companionHookDiscovery: (sessionId:string,schemaVersion?:1|2|3|4|5|6) => invoke<unknown>('companion_hook_discovery',{sessionId,...(schemaVersion===undefined?{}:{schemaVersion})}),
  companionHooks: (sessionId:string,request:{agent:'claude'|'codex'|'droid'|'gemini'|'cursor'|'opencode'|'cline'|'copilot'|'amp'|'kimi-code'|'grok'|'antigravity';action:'status'|'install'|'remove';profileRoot:string;expectedPlan?:string}) => invoke<unknown>('companion_hooks',{sessionId,request}),
  /** One idempotent host setup command (check, apply, repair): the companion's own `setup`, on the host's companion or this device's. */
  companionSetup: async (sessionId:string,request:HostSetupRequest) => parseHostSetup(await invoke<unknown>('companion_setup',{sessionId,request})),
  /** The host downloads and installs the companion; this device sends only a pin. */
  installCompanion: (sessionId:string,onProgress:(value:unknown)=>void) => installCompanionVia('install_companion',sessionId,onProgress),
  /** Compares the installed companion with the latest verified release; changes nothing. */
  checkCompanionUpdate: (sessionId:string) => remoteInvoke<unknown>('check_companion_update',{sessionId}),
  /** Restores the previous companion the host kept (the version the panel showed); the host runs its own `update --rollback` and nothing is downloaded. */
  rollbackCompanion: (sessionId:string,expectedPrevious:string,onProgress:(value:unknown)=>void) => installCompanionVia('rollback_companion',sessionId,onProgress,{expectedPrevious}),
  /** The labelled offline fallback: this device downloads the companion and uploads it to a host that cannot reach GitHub. */
  installCompanionFromDevice: (sessionId:string,onProgress:(value:unknown)=>void) => installCompanionVia('install_companion_from_device',sessionId,onProgress),
  /** Uploads the verified managed Herdr for this host over the connected session; the system Herdr, its configuration and its servers are untouched. */
  installManagedHerdr: (sessionId:string,onProgress:(value:unknown)=>void) => installCompanionVia('install_managed_herdr',sessionId,onProgress),
  /** Whether the host has no Herdr and the verified release lists the managed one for it; reads only. */
  managedHerdrOffer: async (sessionId:string) => {
    const value=await remoteInvoke<unknown>('managed_herdr_offer',{sessionId}) as {offered?:unknown}|null;
    if(!value || typeof value!=='object' || Object.keys(value).join()!=='offered' || typeof value.offered!=='boolean')throw new Error('Invalid managed Herdr offer');
    return value.offered;
  },
  installSetupManagedHerdr: (sessionId:string,onProgress:(value:unknown)=>void) => installCompanionVia('install_setup_managed_herdr',sessionId,onProgress),
  /** Deletes only the managed Herdr binary: never a server, a session or the system Herdr. */
  removeManagedHerdr: (sessionId:string) => invoke<unknown>('remove_managed_herdr',{sessionId}),
  clipboardIsAndroid: () => invoke<boolean>('clipboard_is_android'),
  clipboardRead: (request: {token: string; kind: 'text' | 'image'}) => invoke<unknown>('clipboard_read', {request}),
  clipboardCancel: (token: string) => acknowledgeInvoke<void>('clipboard_cancel', {token}),
  connectLocal: (onEvent:(event:SshEvent)=>void, launchReceipt?:string, target?:string, attach?:MultiplexerEntry) => createSession('local_connect',{cols:100,rows:30,...(launchReceipt ? {launchReceipt} : {}),...(target && target!=='default' ? {target} : {}),...(attach ? {attach} : {})},onEvent),
  connectEt: (sessionId: string, options: {serverPath?: string; port?: number}, onEvent: (event: SshEvent) => void) => {
    return createRemoteSession("connect_et", {sessionId, options, cols:100, rows:30},onEvent);
  },
  connectMosh: (sessionId: string, options: {serverPath?: string; portMin?: number; portMax?: number}, onEvent: (event: SshEvent) => void, entry?:MultiplexerEntry) => {
    return createRemoteSession("connect_mosh", {sessionId, options, cols:100, rows:30,...(entry?{entry}:{})},onEvent);
  },
  openWebUrl: (url: string) => invoke<void>("open_web_url", { url }),
  inspectAuthUrl: (url: string) => invoke<AuthUrlInspection>("inspect_auth_url", { url }),
  /** Opens a sign-in page on this device once the tunnel its redirect needs listens: a remote session passes the `tunnelId` of its live flow, a local one needs none. A phone uses an in-app tab unless told otherwise. */
  openAuthUrl: (sessionId: string, url: string, options: {tunnelId?: string; browser?: 'inApp' | 'system'} = {}) =>
    invoke<AuthUrlOutcome>("open_auth_url", { sessionId, url, ...options }),
  /** Listens on this device's loopback at the callback port of a host sign-in and relays that one request to the host; events end with the flow. */
  startAuthTunnel: (sessionId: string, hint: AuthTunnelHint, consent: AuthTunnelConsent, onEvent: (event: AuthTunnelEvent) => void) => {
    const events = new Channel<AuthTunnelEvent>(); events.onmessage = guardAccessCallback(onEvent);
    return remoteInvoke<AuthTunnel>('start_auth_tunnel', {sessionId, hint, consent, events});
  },
  stopAuthTunnel: (sessionId: string, tunnelId: string) => remoteInvoke<void>('stop_auth_tunnel', {sessionId, tunnelId}),
  selectHerdrBackend: (sessionId:string,backend:NonNullable<MultiplexerEntry['backend']>) => remoteInvoke<NonNullable<MultiplexerEntry['backend']>>('herdr_backend_select',{sessionId,backend}),
  /** Starts reading the host's browser requests for one session; a newer watch of the session replaces it. */
  startBrowserWatch: (sessionId: string, onEvent: (event: BrowserEvent) => void) => {
    const events = new Channel<BrowserEvent>(); events.onmessage = guardAccessCallback(onEvent);
    return remoteInvoke<string>('browser_watch_start', {sessionId, events});
  },
  stopBrowserWatch: (sessionId: string, watchId: string) => remoteInvoke<void>('browser_watch_stop', {sessionId, watchId}),
  browserShimStatus: (sessionId: string) => remoteInvoke<BrowserShimStatus>('browser_shim_status', {sessionId}),
  attachDefaultMultiplexer: (sessionId:string,target:NonNullable<Host['defaultMultiplexer']>&{tmuxServer?:string},onEvent:(event:SshEvent)=>void) =>
    createRemoteSession('attach_multiplexer',{sessionId,...target,createIfMissing:true,cols:100,rows:30},onEvent),
  /** `reattach` (reconnect and restore) never creates the session: Zellij fails when it is gone instead of starting an empty one. */
  attachMultiplexer: (sessionId: string, kind: MultiplexerKind, name: string, onEvent: (event: SshEvent) => void, reattach=false, tmuxServer?: string, localTarget?: string) => {
    // A local session attaches on its own target's shell, so the entry rides on a new `local_connect`.
    if(sessionId.startsWith('local:'))return api.connectLocal(onEvent,undefined,localTarget,{kind,name,...(tmuxServer===undefined?{}:{tmuxServer}),...(reattach?{createIfMissing:false}:kind==='herdr'||kind==='zellij'?{createIfMissing:true}:{})});
    return createRemoteSession('attach_multiplexer', { sessionId, kind, name, ...(tmuxServer === undefined ? {} : {tmuxServer}), cols: 100, rows: 30, ...(reattach ? {createIfMissing:false} : {}) },onEvent);
  },
  /** A new terminal on the same connection that runs a launched agent in its folder; native builds the command from the validated request. */
  agentTerminal: (sessionId: string, request: unknown, onEvent: (event: SshEvent) => void) => {
    const args = { sessionId, request, cols: 100, rows: 30 };
    // A local session starts the agent in a new terminal of this device, not on an SSH connection.
    return sessionId.startsWith('local:') ? createSession('local_agent_terminal', args, onEvent) : createRemoteSession('agent_terminal', args, onEvent);
  },
  listHosts: () => invoke<Host[]>("list_hosts"),
  saveHost: (host: Host) => invoke<Host>("save_host", { host }),
  deleteHost: (hostId: string) => invoke<void>("delete_host", { hostId }),
  trustHostKey: (hostId: string, fingerprint: string, launchReceipt?:string) =>
    invoke<void>("trust_host_key", { hostId, fingerprint, ...(launchReceipt ? {launchReceipt} : {}) }),
  connect: (
    hostId: string,
    credentials: Credentials,
    onEvent: (event: SshEvent) => void,
    options: { rememberCredentials?: boolean; useSavedCredentials?: boolean; jumpCredentials?: Credentials; launchReceipt?:string } = {},
  ) => {
    return createSession("connect", {
      hostId,
      ...credentials,
      ...options,
      cols: 100,
      rows: 30,
    },onEvent);
  },
  restoreFileTransfer: (sessionId:string, credentials:Credentials, options:{useSavedCredentials?:boolean}={}) =>
    remoteInvoke<{schemaVersion:1;status:'restored'}>('restore_file_transfer',{sessionId,...credentials,...options}),
  restoreHostTools: (sessionId:string, credentials:Credentials, options:{useSavedCredentials?:boolean}={}) =>
    remoteInvoke<{schemaVersion:1;status:'restored'}>('restore_host_tools',{sessionId,...credentials,...options}),
  adoptSession: (sessionId:string) => invoke<void>('adopt_session',{sessionId}),
  write: (sessionId: string, data: string, repeatCurrent?:()=>boolean) => writeTerminal(sessionId,data,undefined,repeatCurrent),
  writeSequence: (sessionId: string, steps: string[]) => writeTerminal(sessionId,'',steps),
  zellijNavigate: (sessionId: string, name: string, type: 'nextTab' | 'previousTab' | 'nextPane' | 'previousPane' | 'zoomPane') =>
    invoke<void>('zellij_action', {sessionId, name, action:{type}}),
  ackOutput: (sessionId: string, bytes: number) =>
    // Native permits only bounded accounting for already-delivered bytes across lock generations.
    acknowledgeInvoke<void>(sessionId.startsWith('local:') ? 'local_ack' : "ack_output", { sessionId, bytes }),
  resize: (sessionId: string, cols: number, rows: number) =>
    invoke<void>(sessionId.startsWith('local:') ? 'local_resize' : "resize", { sessionId, cols, rows }),
  disconnect: (sessionId: string) => invoke<void>(sessionId.startsWith('local:') ? 'local_disconnect' : "disconnect", { sessionId }),
  /** Asks each SSH connection behind these sessions to answer at once; a silent route closes as lost. */
  probeConnections: (sessionIds: string[]) => invoke<void>('probe_connections', { sessionIds }),
  listDirectory: (sessionId: string, path: string) =>
    invoke<FileEntry[]>("list_directory", { sessionId, path }),
  /** The host's absolute login directory: what `~` means for this session. */
  hostHome: (sessionId: string) => invoke<string>("host_home", { sessionId }),
  /** What a host path is (file, directory, symlink target) before anything is copied. */
  hostFileStat: (sessionId: string, path: string) => invoke<HostFileStat>("host_file_stat", { sessionId, path }),
  /** Streams a host file into a private staging copy on this device; progress arrives while it runs. */
  hostFileDownload: (sessionId: string, path: string, transferId: string, confirmed: {followLink: boolean; allowLarge: boolean}, onProgress: (value: HostFileProgress) => void) => {
    const progress = new Channel<HostFileProgress>(); progress.onmessage = guardAccessCallback(onProgress);
    return invoke<{name: string; size: number}>("host_file_download", { sessionId, path, transferId, ...confirmed, progress }).finally(() => { progress.onmessage = () => {}; });
  },
  /** Stops a running download or discards a finished one. */
  hostFileCancel: (sessionId: string, transferId: string) => invoke<void>("host_file_cancel", { sessionId, transferId }),
  /** Saves, opens (system Open with) or shares the staged copy. The file is never executed. */
  hostFileDeliver: (sessionId: string, transferId: string, action: HostFileAction) =>
    invoke<{location: string | null}>("host_file_deliver", { sessionId, transferId, action }),
  readFile: (sessionId: string, path: string) =>
    invoke<string>("read_file", { sessionId, path }),
  hostClipboardCopy: (sessionId: string, uploadId: string) =>
    remoteInvoke<void>("host_clipboard_copy", {sessionId,uploadId}),
  reserveUpload: (sessionId: string, size: number) =>
    invoke<{uploadId:string}>("upload_reserve", { sessionId, size }),
  cancelUpload: (sessionId: string, uploadId: string) =>
    invoke<{outcome:'cancellation_requested'|'unknown_or_settled'}>("upload_cancel", { sessionId, uploadId }),
  /** `temporary` sends only a file name; the host saves a private, uniquely named file under /tmp. */
  uploadFile: (sessionId: string, path: string, data: number[], uploadId: string, temporary = false) =>
    invoke<{path:string}>("upload_file", { sessionId, path, data, uploadId, ...(temporary ? {temporary} : {}) }),
  diff: (sessionId: string, path: string, staged = false) =>
    invoke<string>("get_diff", { sessionId, path, staged }),
  muxSessions: (sessionId: string, tmuxServer?: string) =>
    invoke<MuxSession[]>("list_multiplexer_sessions", { sessionId, ...(tmuxServer === undefined ? {} : {tmuxServer}) }),
  zellijJumpSnapshot: async (sessionId: string, name: string) => zellijSnapshot(name, await invoke<ZellijJumpTabs>('zellij_jump_tabs', { sessionId, name })),
  /** Jumps to a tab by its stable id; Zellij applies it a moment later, so the result is the caller's to show. */
  zellijJump: (sessionId: string, name: string, tabId: number) => invoke<void>('zellij_action', { sessionId, name, action: { type: 'jump', tabId } }),
  tmuxJumpSnapshot: (sessionId: string) => invoke<TmuxJumpSnapshot>('tmux_jump_snapshot', { sessionId }),
  tmuxJump: (sessionId: string, generation: string, targetSessionId: string, windowId: string, paneId?: string) =>
    invoke<TmuxJumpSnapshot>('tmux_jump', { sessionId, generation, targetSessionId, windowId, ...(paneId === undefined ? {} : { paneId }) }),
  attachTmux: (
    sessionId: string,
    name: string,
    onEvent: (event: SshEvent) => void,
    tmuxServer?: string,
    localTarget?: string,
  ) => {
    if(sessionId.startsWith('local:'))return api.connectLocal(onEvent,undefined,localTarget,{kind:'tmux',name,...(tmuxServer===undefined?{}:{tmuxServer})});
    return createRemoteSession("attach_tmux", {
      ...(tmuxServer === undefined ? {} : {tmuxServer}),
      sessionId,
      name,
      cols: 100,
      rows: 30,
    },onEvent);
  },
};
