import {useEffect, useRef, useState} from 'react';
import {approvalAnswer, type ApprovalAnswer} from './agentDialogApproval';
import {liftDialog, none, type Lift, type LiftedDialog} from './agentDialogLift';
import {liftGeminiDialog} from './agentDialogLiftGemini';
import {liftCodexDialog} from './agentDialogLiftCodex';
import {liftClineDialog} from './agentDialogLiftCline';
import {liftFolderTrust} from './agentDialogLiftTrust';
import {codexNotesVisible,readCodexBlockingNotes} from './agentDialogLiftCodexBlocking';
import CodexBlockingNotesDock from './CodexBlockingNotesDock';
import {codexAsyncNavigation, codexAsyncTextPlaceholder, codexEditedOtherValue, readCodexAsyncScreen, readCodexOtherEcho} from './agentDialogLiftCodexAsync';
import {liftGrokDialog} from './agentDialogLiftGrok';
import {liftOpenCodeDialog} from './agentDialogLiftOpenCode';
import {liftKimiDialog} from './agentDialogLiftKimi';
import {dialogCopy} from './agentDialogScreen';
import {readDialog, type DialogAgent} from './agentDialogModel';
import {publishDialogOpen, useComposerControl, useDockedCard, useQuestionCard, useBlockingQuestionAnswerer} from './agentDialogAnswer';
import {t} from './i18n/core';
import {api} from './bridge';
import {openWebPage} from './webPage';
import ClaudeRewindDock from './ClaudeRewindDock';
import {rule as claudeRule} from './agentDialogLift';
import {askBlock} from './agentQuestionPage';
import {claudeStatsRanges, isConfigChoice, isConfigSubmenu, isConfigSwitch, type ClaudeConfig, type ClaudeStats} from './claudeSettingsScreen';
import type {StyledRun, TerminalAdapter} from './terminalAdapter';
import DialogDock from './AgentDialogDock';
import type {AsyncOtherEditor,DialogAnswer, TerminalControl} from './ChatTerminalInput';
import AgentFormDock, {nativeDialogStatus, phaseNote, readForm, reconnectDialog, type Phase} from './AgentFormDock';

/** What the lift reads from the session's terminal: the text of the live screen's rows and a signal that output was parsed. */
export type ScreenSource = Pick<TerminalAdapter, 'readRows' | 'readFaintRows' | 'readStyledRows' | 'viewport' | 'subscribe'> & Partial<Pick<TerminalAdapter, 'cursor' | 'size'>> & {
  /** A screen read from the host instead of a live terminal buffer: read it again before deciding from it. */
  readAgain?: () => Promise<void>;
  readFailed?: () => boolean;
};
/** The agents whose dialogs were captured from a real session (`src/test/agentDialogs`): each reads its own screen, and no other agent's dialog is guessed. OpenCode marks its
 * highlight by colour alone, as Grok Build does in its question panel and rewind list, so both are read with the styles of the rows, which only a backend that reads cell styles has: on another it is `unliftable`. */
const lifters: Readonly<Record<string, (screen: readonly string[], styled?: readonly (readonly StyledRun[])[]) => Lift>> = {'Claude Code': liftDialog, Codex: liftCodexDialog, OpenCode: liftOpenCodeDialog, 'Gemini CLI': liftGeminiDialog, 'Grok Build': liftGrokDialog, 'Cline CLI': liftClineDialog, 'Kimi Code': liftKimiDialog};
/** The agents whose every dialog a profile reads: the others show the banner for an approval or plan their profile does not know. */
const statusTabLabels = ['agentCodexStatusOverview', 'agentCodexStatusConfiguration', 'sideMenuSession'] as const;
const complete = ['Claude Code', 'Codex'];
export const hasDialogProfile = (agent: string | undefined) => agent !== undefined && agent in lifters;
/** The panes with a tab strip that Left and Right move, and the host capability each needs. */
const tabCapability = (id?: string) => id === 'claude-settings' ? 'claudeSettingsTabs' : id === 'claude-permissions' ? 'claudePermissionTabs' : undefined;
const readLift = (terminal: ScreenSource, agent: string): Lift => {
  // A backend that cannot inspect rows shows no dialog here; the terminal still has it.
  if (!terminal.readRows) return none;
  const {length, rows} = terminal.viewport();
  // The live screen is the last `rows` rows of the buffer.
  const styled = terminal.readStyledRows?.(length - rows, rows, agent === 'OpenCode'), screen = terminal.readRows(length - rows, rows);
  const lift = lifters[agent]?.(screen, styled) ?? none;
  return lift.kind === 'dialog' ? withDanger(agent as DialogAgent, screen, styled, lift.dialog) : lift;
};
/** Marks the options the typed model rates `caution` or `dangerous`: the card never answers one with a single tap. */
const withDanger = (agent: DialogAgent, screen: readonly string[], styled: readonly (readonly StyledRun[])[] | undefined, dialog: LiftedDialog): Lift => {
  const model = readDialog(agent, screen, styled);
  if (model?.kind !== 'choice' || model.options.length !== dialog.options.length) return {kind: 'dialog', dialog};
  if (model.id === 'update' && (model.options.filter(option => option.danger !== 'none').length !== 1 || !model.options.some(option => option.label === 'Skip')
    || model.options.some(option => option.danger === 'none' && !/^Skip(?: until next version)?$/.test(option.label)))) return {kind: 'unliftable'};
  return {kind: 'dialog', dialog: {...dialog, id: model.id, options: dialog.options.map((option, index) => model.options[index].danger === 'none' ? option : {...option, danger: model.options[index].danger as 'caution' | 'dangerous', ...model.id === 'update' && {installs: true as const}})}};
};
const same = (a: Lift, b: Lift) => a.kind === b.kind && (a.kind !== 'dialog' || b.kind !== 'dialog' || JSON.stringify(a.dialog) === JSON.stringify(b.dialog));
// Both guarded backends limit a single pick to 30 arrow keys.
const pickStep = 30;
const pause = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

type ScreenLift = {lift: Lift; rows: readonly string[]; source?: ScreenSource; agent?: string; sessionId?: string; readFailed?: true};
const emptyScreenLift: ScreenLift = {lift: none, rows: []};

/** The rewind page under its rule: its title, or the restore heading once PageDown scrolled the title off. */
const showsClaudeRewind=(rows:readonly string[])=>{const shown=rows.map(row=>row.trim()).filter(Boolean);return shown.some((row,index)=>index>0&&claudeRule.test(shown[index-1])&&(row==='Rewind'||row.startsWith('Restore to the point before')));};
/** The dialog the agent has open on the terminal screen, re-read about 150 ms after output while the view is shown. */
function useScreenLift(terminal: ScreenSource | undefined, active: boolean, agent: string, sessionId: string): ScreenLift {
  const [state, setState] = useState(emptyScreenLift);
  useEffect(() => {
    if (!terminal || !active) {setState(emptyScreenLift); return;}
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      timer = undefined;
      if (terminal.readFailed?.()) {
        // Preserve the draft in an expanded form from this source; actions still require a fresh read.
        setState(previous => previous.source === terminal && previous.agent === agent && previous.sessionId === sessionId && agent === 'Codex' &&
          ((previous.lift.kind === 'dialog' && previous.lift.dialog.asyncQuestion) || readCodexAsyncScreen(previous.rows)?.kind === 'text')
          ? previous.readFailed ? previous : {...previous, readFailed: true}
          : emptyScreenLift);
        return;
      }
      const lift = readLift(terminal, agent);
      const {length, rows} = terminal.viewport();
      const needsRows = lift.kind === 'unliftable' || (agent === 'Codex' && lift.kind === 'dialog' && lift.dialog.body[0]?.startsWith('Question '));
      const raw = needsRows || agent === 'Claude Code' ? terminal.readRows?.(length - rows, rows) ?? [] : [];
      const screen = needsRows || (agent === 'Claude Code' && showsClaudeRewind(raw)) ? raw : [];
      setState(previous => previous.source === terminal && previous.agent === agent && previous.sessionId === sessionId && !previous.readFailed &&
        same(previous.lift, lift) && JSON.stringify(previous.rows) === JSON.stringify(screen)
        ? previous : {lift, rows: screen, source: terminal, agent, sessionId});
    };
    read();
    const subscription = terminal.subscribe(() => {timer ??= setTimeout(read, 150);}, ['output']);
    return () => {subscription.dispose(); clearTimeout(timer);};
  }, [terminal, active, agent, sessionId]);
  return active && state.source === terminal && state.agent === agent && state.sessionId === sessionId ? state : emptyScreenLift;
}

/** Display only a recognized question's current screen, without inferring how to answer it. */
function questionScreen(agent: string, rows: readonly string[]): string {
  const ask = agent === 'Claude Code' ? askBlock(rows) : undefined;
  if (ask) return ask.join('\n').trim();
  const lastIndex = (items: readonly string[], matches: (row: string) => boolean) => {
    for (let index = items.length - 1; index >= 0; index--) if (matches(items[index])) return index;
    return -1;
  };
  const last = lastIndex(rows, row => agent === 'Codex' ? /tab or esc to clear notes/i.test(row) : /Enter to select.*Esc to cancel/.test(row));
  if (last < 0) return '';
  const before = rows.slice(0, last);
  if (agent !== 'Codex' && (agent !== 'Claude Code' || !before.some(row => /Type something|Chat about this/.test(row)))) return '';
  const first = agent === 'Codex' ? lastIndex(before, row => /^\s*Question \d+\/\d+/.test(row)) : (() => {
    const rules = before.flatMap((row, index) => /^\s*─{8,}\s*$/.test(row) ? [index] : []);
    return rules.length >= 2 ? rules[rules.length - 2] : -1;
  })();
  return first < 0 ? '' : rows.slice(first, last + 1).join('\n').trim();
}

/** What a caution or dangerous choice does, by dialog: the second tap shows this sentence. A dialog no sentence names gets the one for its level. */
const consequenceKey = (id: string | undefined, danger: 'caution' | 'dangerous' | undefined, label = '') => {
  if (!danger) return undefined;
  if (id === 'kimi-undo') return 'agentPickerDangerUndo';
  if (id === 'bypass-permissions') return 'agentPickerDangerBypass';
  if (id?.startsWith('codex-hook') && danger === 'dangerous') return 'agentPickerDangerHookTrust';
  if (id === 'message-actions') return 'agentPickerDangerOpenCodeRevert';
  if (id === 'mcp-approval' && /all future/.test(label)) return 'agentPickerDangerMcpFuture';
  if (id === 'add-directory-trust') return 'agentPickerDangerTrustFolder';
  if (id === 'folder-trust') return danger === 'dangerous' ? 'agentPickerDangerTrustHooks' : 'agentPickerDangerTrustFolder';
  return danger === 'dangerous' ? 'agentPickerDangerDangerous' : 'agentPickerDangerCaution';
};

/** The options a reader adds for a key of the TUI, in the app's language. */
const keyLabels = {'Trust all hooks': 'agentCodexHookTrustAll', 'Trust this hook': 'agentCodexHookTrust', 'Turn this hook off': 'agentCodexHookOff', 'Turn this hook on': 'agentCodexHookOn'} as const;
const optionLabel = (option: LiftedDialog['options'][number]) => option.key ? t(keyLabels[option.label as keyof typeof keyLabels]) : option.label;

const statsRangeLabels = ['agentClaudeStatsAllTime', 'agentClaudeStatsWeek', 'agentClaudeStatsMonth'] as const;
type SettingsNote = Exclude<Phase, 'sending'>;
type Keys = (seen: readonly string[]) => DialogAnswer;
type SettingsKeys = Readonly<{
  /** One key, from a pane read again just before it; true once the pane reads as `arrived`. */
  press: (key: Keys, from: (now: LiftedDialog) => boolean, arrived: (now?: LiftedDialog) => boolean) => Promise<boolean>;
  toTabs: () => Promise<boolean>;
  toSearch: () => Promise<boolean>;
  /** The keyboard on one row of the Config list the card showed. */
  toRow: (start: ClaudeConfig, row: number) => Promise<boolean>;
}>;
type SettingsFlight = SettingsKeys & Readonly<{initial: LiftedDialog; screen: ScreenSource; scoped: () => unknown; read: () => LiftedDialog | undefined; end: (note: SettingsNote) => void}>;

const pick = (rows: number, enter = false, across = false): Keys => seen => ({kind: 'pick', rows, enter, ...across && {across: true as const}, seen});
const config = (test: (now: ClaudeConfig) => boolean) => (now?: LiftedDialog) => !!now?.settingsConfig && test(now.settingsConfig);
const stat = (test: (now: ClaudeStats) => boolean) => (now?: LiftedDialog) => !!now?.settingsStats && test(now.settingsStats);
const onRow = (now: ClaudeConfig, label: string) => now.focus === 'list' && now.rows[now.current]?.label === label;
/** A scrolled list shows other rows, so settings are compared by name. */
const unchanged = (start: ClaudeConfig, now: ClaudeConfig, except: string) =>
  now.rows.every(row => row.label === except || start.rows.every(was => was.label !== row.label || was.value === row.value));

function settingsKeys({screen, scoped, read, end, guard, control}: Pick<SettingsFlight, 'screen' | 'scoped' | 'read' | 'end'> & {guard: () => Promise<boolean>; control: () => TerminalControl | undefined}): SettingsKeys {
  const press: SettingsKeys['press'] = async (key, from, arrived) => {
    await screen.readAgain?.();
    if (!scoped() || !await guard() || !scoped()) return false;
    const pane = read(), active = control();
    if (!pane || !from(pane) || !active?.ready || active.busy) return false;
    if (!await active.answer(key(pane.rows))) {end('failed'); return false;}
    end('notMoved');
    for (let attempt = 0; attempt < 20; attempt++) {
      await pause(150);
      await screen.readAgain?.();
      if (!scoped()) return false;
      if (arrived(read())) return true;
    }
    return false;
  };
  // Up from the top of the list reaches the search box (`past` 1), and Up from there the tabs (`past` 2).
  const up = (now: ClaudeConfig, past: 1 | 2) => {
    const at = now.above + now.current, rows = Math.min(at + past, 30);
    return press(pick(-rows), config(each => each.focus === 'list' && each.current === now.current),
      config(each => each.focus === (past === 2 ? 'tabs' : 'search') || each.focus === 'list' && each.above + each.current === at - rows));
  };
  const toTabs = async () => {
    for (let step = 0; step < 4; step++) {
      const now = read();
      if (!now) return false;
      const list = now.settingsConfig;
      if (now.settingsStats?.focus === 'body') {if (!await press(pick(-1), stat(each => each.focus === 'body'), stat(each => each.focus === 'tabs'))) return false;}
      else if (list?.focus === 'search') {if (!await press(pick(-1), config(each => each.focus === 'search'), config(each => each.focus === 'tabs'))) return false;}
      else if (list?.focus === 'list') {if (!await up(list, 2)) return false;}
      else return true;
    }
    return false;
  };
  const toSearch = async () => {
    for (let step = 0; step < 4; step++) {
      const now = read()?.settingsConfig;
      if (!now) return false;
      if (now.focus === 'search') return true;
      if (now.focus === 'tabs' ? !await press(pick(1), config(each => each.focus === 'tabs'), config(each => each.focus === 'search')) : !await up(now, 1)) return false;
    }
    return false;
  };
  const toRow: SettingsKeys['toRow'] = async (start, row) => {
    if (read()?.settingsConfig?.focus !== 'list' &&
      !(await toSearch() && await press(pick(1), config(each => each.focus === 'search' && each.query === start.query), config(each => each.focus === 'list')))) return false;
    const now = read()?.settingsConfig, from = now ? start.rows.findIndex(each => each.label === now.rows[now.current]?.label) : -1;
    if (from < 0) return false;
    return from === row || press(pick(row - from), config(each => onRow(each, start.rows[from].label)), config(each => onRow(each, start.rows[row].label)));
  };
  return {press, toTabs, toSearch, toRow};
}

/** The list dialog the agent has open (/model, the trust prompt, plan approval, a /resume or /rewind list), as large buttons. A choice
 * moves the highlight with arrow keys and presses Enter, as a person would, only after the screen is read again and is still this dialog.
 * A dialog it cannot read exactly stays visible as a native read-only card; no guessed keys. */
// The address Codex's own "u usage settings" opens (`tui/src/status/card.rs`).
const codexUsageSettings = 'https://chatgpt.com/settings/usage';
export default function AgentPickerDock({sessionId, shown, terminal, agent = 'Claude Code', answerable: canAnswer, guard, waiting, fresh, asyncOnly, managedFresh, onApproval, copies = terminal}: {
  sessionId: string; shown: boolean; terminal?: ScreenSource; answerable: boolean; asyncOnly?: boolean; managedFresh?: boolean;
  /** The attached terminal, where a copy arrives: `terminal` itself unless that is a pane read from the host. */ copies?: ScreenSource;
  /** The agent running in the pane, whose dialogs the screen is read for. */ agent?: string;
  /** Re-checks that the bound pane is still the one the agent's report names. */ guard: () => Promise<boolean>;
  /** The type of interaction reported by the agent, when available. */
  waiting?: 'approval' | 'question' | 'plan' | 'menu' | 'unknown';
  /** The agent has no conversation yet (a first-run dialog): the card is the content of the view, not a dock above a composer. */ fresh?: boolean;
  /** An approval dialog this card answered, once the screen no longer shows it. */ onApproval?: (answered: ApprovalAnswer) => void;
}) {
  const {lift: screenLift, rows: screenRows, readFailed} = useScreenLift(terminal, shown, agent, sessionId);
  const asyncScreen = shown && agent === 'Codex' ? readCodexAsyncScreen(screenRows) : undefined;
  const blockingScreen=shown&&agent==='Codex'?readCodexBlockingNotes(screenRows):undefined;
  // While the report says working, only a question is shown: Codex's asynchronous one, or a Claude Code one as it is drawn.
  const drawn = screenLift.kind === 'unliftable' && agent === 'Claude Code' && !!questionScreen(agent, screenRows);
  const lift = !shown || (asyncOnly && !asyncScreen && !(screenLift.kind === 'dialog' && screenLift.dialog.asyncQuestion) && !drawn) ? none : screenLift;
  // A Claude approval has its own card, and so has a question the conversation shows as a card. A question with no card (the
  // records do not have it yet, or are not read) is still shown here, as drawn, without guessing its keys.
  const questionCard = useQuestionCard(sessionId);
  // OpenCode's background service, when the host runs it, answers the same permission prompt from its own card.
  const servicePermission = useDockedCard(sessionId, 'opencode-permission');
  // OpenCode's background service, when the host runs it, answers the same question from its own card.
  const serviceForm = useDockedCard(sessionId, 'opencode-form');
  // Codex's app-server daemon, when the terminal uses it, answers its approval or question from its own card.
  const daemonCard = useDockedCard(sessionId, 'codex-daemon');
  const ownCard = (waiting === 'approval' && agent === 'Claude Code') || (questionCard && (waiting === 'question' || !!blockingScreen || !!questionScreen(agent, screenRows)));
  const control = useComposerControl(sessionId);
  const blockingAnswerer=useBlockingQuestionAnswerer(sessionId);
  const dialog = lift.kind === 'dialog' ? lift.dialog : undefined;
  const folderTrust = dialog?.id === 'folder-trust';
  const freshUpdate = managedFresh===true && fresh===true && agent==='Codex' && dialog?.id==='update';
  const freshTheme=fresh&&agent==='Claude Code'&&dialog?.id==='theme'&&dialog.noCancel&&dialog.options.length===7&&control?.freshTheme;
  // A managed guard with the sign-in proof answers Codex's two first-run method lists and types into its key box.
  const managedSignin=managedFresh===true && agent==='Codex' && control?.freshCodexSignin===true;
  const freshSignin=managedSignin && !!dialog?.rows[0]?.trim().startsWith('Welcome to Codex,') && dialog.rows.some(row=>row.trim()==='Press enter to continue');
  const answerable=canAnswer && !readFailed && (!managedFresh || folderTrust || (freshUpdate && control?.freshCodexUpdateSkip===true) || !!freshTheme || freshSignin);
  const incompleteTrust = lift.kind === 'unliftable' && (agent === 'Claude Code' || agent === 'Codex') && liftFolderTrust(agent === 'Codex' ? 'codex' : 'claude', screenRows)?.kind === 'unliftable';
  const asyncForm = asyncScreen?.kind === 'queue' || asyncScreen?.kind === 'text' ? asyncScreen : undefined;
  // A queue is an asynchronous prompt, not a dialog consuming the main composer.
  const claudeRewind=shown&&!asyncOnly&&agent==='Claude Code'&&showsClaudeRewind(screenRows);
  const [rewindResult,setRewindResult]=useState<{source:ScreenSource;note:'different'|'unread'}>();
  const open = shown && (lift.kind !== 'none' || !!blockingScreen || claudeRewind) && asyncForm?.kind !== 'queue';
  useEffect(() => {publishDialogOpen(sessionId, open); return () => publishDialogOpen(sessionId, false);}, [sessionId, open]);
  const [phase, setPhase] = useState<Phase>('idle');
  const [readySignature, setReadySignature] = useState<string>();
  const answerSequence = useRef(0);
  const otherFlight = useRef(false);
  const settingsFlight = useRef<symbol | undefined>(undefined);
  const [settingsNote, setSettingsNote] = useState<Exclude<Phase, 'sending'>>('idle');
  const [copyMissing, setCopyMissing] = useState(false);
  useEffect(() => {setSettingsNote('idle'); setCopyMissing(false);}, [dialog?.id, terminal, guard, sessionId, shown]);
  useEffect(() => () => {settingsFlight.current = undefined;}, [terminal, guard, sessionId, shown]);
  const signature = dialog?.signature ?? asyncForm?.signature;
  // A tap that landed as the card appeared, or as the dialog changed under the finger, must not answer.
  useEffect(() => {answerSequence.current++; setReadySignature(undefined); if (!otherFlight.current && !settingsFlight.current) setPhase('idle'); if (!signature) return; const timer = setTimeout(() => setReadySignature(signature), 400); return () => clearTimeout(timer);}, [signature, terminal, guard, sessionId]);
  const asyncQuestion = !!asyncForm || !!dialog?.asyncQuestion;
  const live = !!control?.ready && !control.busy && answerable && (!asyncQuestion || control.asyncQuestions === true);
  const asyncStatus = readFailed ? t('agentAsyncQuestionScreenReadFailed') :
    !answerable || (control?.ready && !control.asyncQuestions) ? t('agentAsyncQuestionUnavailable') :
    (control?.busy || phase === 'sending') ? t('agentAsyncQuestionBusy') : control?.failed ? t('agentAsyncQuestionDisconnected') :
    !control?.ready ? t('agentAsyncQuestionBinding') : (asyncForm?.kind==='text'||dialog?.asyncQuestion)&&!control.advancedAsyncQuestions ? t('agentAsyncQuestionAdvancedUnavailable') : undefined;
  const reconnect = reconnectDialog(control,asyncQuestion || asyncScreen?.kind==='unknown').map(action=>({...action,disabled:action.disabled||otherFlight.current}));
  const busy = !signature || readySignature !== signature || phase === 'sending' || !live;
  const latest = useRef({dialog, asyncForm, terminal, control, guard, sessionId, shown, answerable});
  latest.current = {dialog, asyncForm, terminal, control, guard, sessionId, shown, answerable};

  const editedValue=dialog?codexEditedOtherValue(dialog):undefined;
  const editedRows=editedValue&&dialog?JSON.stringify(dialog.rows):undefined;
  const [otherProof,setOtherProof]=useState<{rows:string;screen:ScreenSource;sessionId:string;editor:AsyncOtherEditor}>();
  useEffect(()=>{
    const inspect=control?.inspectAsyncOther,rows=dialog?.rows;
    if(!editedRows||!terminal){setOtherProof(undefined);return;}
    if(!editedValue||!inspect||!rows||!shown||!answerable||!control?.ready||control.busy||otherFlight.current)return;
    let gone=false,checking=false;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const refresh=async()=>{
      if(gone||checking||otherFlight.current||latest.current.control?.busy)return;
      checking=true;
      try {
        if(!await guard()){if(!gone)setOtherProof(undefined);return;}
        if(gone)return;
        const editor=await inspect(rows);
        if(!gone&&!otherFlight.current)setOtherProof(editor&&(editor.value===editedValue||(editedValue==='Other'&&editor.value===''))?{rows:editedRows,screen:terminal,sessionId,editor}:undefined);
      }catch{if(!gone)setOtherProof(undefined);}
      finally{checking=false;}
    };
    void refresh();
    const subscription=terminal.subscribe(()=>{timer??=setTimeout(()=>{timer=undefined;void refresh();},150);},['output']);
    return ()=>{gone=true;clearTimeout(timer);subscription.dispose();};
  },[editedRows,editedValue,terminal,control?.inspectAsyncOther,control?.ready,control?.busy,phase,guard,shown,answerable,sessionId]);
  const confirmedOther=otherProof&&editedRows===otherProof.rows&&otherProof.screen===terminal&&otherProof.sessionId===sessionId?otherProof.editor:undefined;

  const editedOther=!!dialog?.asyncQuestion&&(!['Other','Other (write an answer)'].includes(dialog.options.at(-1)?.label??'')||!!(editedValue==='Other'&&confirmedOther?.value));

  async function editOther(key:'clear'|'submit') {
    const {dialog:shownDialog,terminal:source,control:bound}=latest.current;
    if(!shownDialog||!source||!bound?.inspectAsyncOther||!confirmedOther?.value||busy||otherFlight.current)return;
    otherFlight.current=true;setPhase('sending');
    const scope=()=>!source.readFailed?.()&&latest.current.shown&&latest.current.terminal===source&&latest.current.sessionId===sessionId&&latest.current.guard===guard&&latest.current.dialog?.signature===shownDialog.signature;
    const read=async()=>{
      await source.readAgain?.();
      const {length,rows}=source.viewport();
      return readCodexAsyncScreen(source.readRows?.(length-rows,rows)??[]);
    };
    const exact=async()=>{
      const now=await read();
      return scope()&&now?.kind==='choice'&&JSON.stringify(now.dialog.rows)===JSON.stringify(shownDialog.rows);
    };
    const inspect=async()=>{
      if(!await exact()||!await guard()||!scope())return undefined;
      const editor=await bound.inspectAsyncOther!(shownDialog.rows);
      return scope()&&editor?.value===confirmedOther.value?editor:undefined;
    };
    let outcome:Phase='failed';
    try {
      let editor=await inspect();
      if(!editor){outcome='stale';return;}
      // Even a caret at the visible end may have unrendered trailing blanks after it.
      if(!await bound.answer({kind:'edit_async_other',key:'end',seen:shownDialog.rows}))return;
      for(let attempt=0;attempt<20;attempt++){
        await pause(150);editor=await inspect();
        if(!editor){outcome='stale';return;}
        if(editor.atEnd)break;
      }
      if(!editor.atEnd){outcome='still';return;}
      if(!scope()||!await bound.answer({kind:'edit_async_other',key,seen:shownDialog.rows}))return;
      for(let attempt=0;attempt<20;attempt++){
        await pause(150);const now=await read();
        if(key==='clear'){
          if(confirmedOther.value!=='Other'&&now?.kind==='choice'&&JSON.stringify(now.dialog.rows)===JSON.stringify(shownDialog.rows))continue;
          if(now?.kind!=='choice'||readCodexOtherEcho(now.dialog,confirmedOther.value,shownDialog.rows).kind!=='ready'){outcome='stale';return;}
          const blank=await bound.inspectAsyncOther(now.dialog.rows);
          if(blank?.value!==''||!blank.atEnd)continue;
          setOtherProof({rows:JSON.stringify(now.dialog.rows),screen:source,sessionId,editor:blank});
        } else if(now?.kind==='choice'&&JSON.stringify(now.dialog.rows)===JSON.stringify(shownDialog.rows))continue;
        outcome='idle';return;
      }
      outcome='still';
    }catch{/* Never repeat a key on a lost read or acknowledgement. */}
    finally {otherFlight.current=false;setPhase(scope()?outcome:'idle');}
  }

  const verifyAsyncPane = () => guard().catch(() => false);

  async function asyncAnswer(text?: string) {
    const {asyncForm: form, terminal: screen, control: bound} = latest.current;
    if (!form || !screen || !bound?.ready || !bound.asyncQuestions || busy || (form.kind === 'text' && (form.value !== undefined || !text?.trim()))) return;
    const sequence = ++answerSequence.current;
    const current = () => answerSequence.current === sequence && latest.current.shown && latest.current.terminal === screen &&
      latest.current.guard === guard && latest.current.sessionId === sessionId && latest.current.asyncForm?.signature === form.signature;
    const read = () => {const {length, rows} = screen.viewport(); return readCodexAsyncScreen(screen.readRows?.(length - rows, rows) ?? []);};
    const unchanged = () => {const next = read(); return next?.kind === form.kind && next.signature === form.signature && JSON.stringify(next.rows) === JSON.stringify(form.rows);};
    setPhase('sending');
    await screen.readAgain?.();
    if (!unchanged() || !await verifyAsyncPane() || !current() || latest.current.control !== bound || !unchanged()) {
      if (current()) setPhase('stale');
      return;
    }
    const literal = form.kind === 'text' && text === codexAsyncTextPlaceholder;
    // The blank placeholder and this literal have identical plain rows. Its
    // first write and Enter both require the guarded editor's independent proof.
    const inspect = form.kind === 'text' ? bound.inspectAsyncOther : undefined;
    const existing = inspect ? await inspect(form.rows) : undefined;
    if (!current() || !unchanged()) {if (current()) setPhase('stale'); return;}
    if ((literal && (!existing || !existing.atEnd)) || (existing?.value && existing.value !== text)) {
      setPhase('failed'); return;
    }
    const alreadyTyped = literal && existing?.value === text;
    if (!alreadyTyped) {
      const sent = await bound.answer(form.kind === 'queue' ? {kind: 'open_async_question', seen: form.rows} :
        {kind: 'type_async_question', text: text!, seen: form.rows});
      if (!sent) {if (current()) setPhase(form.kind === 'text' ? 'notTyped' : 'failed'); return;}
      // Allow Codex's paste-burst handling to settle before trying to submit a typed answer.
      if (form.kind === 'text') await pause(1000);
    }
    for (let attempt = 0; attempt < 20; attempt++) {
      await pause(150); await screen.readAgain?.();
      if (!current()) return;
      const now = read();
      if (form.kind === 'queue') {
        if (!unchanged()) return; // The next screen belongs to the next user action.
      } else if (now?.kind === 'text' && now.signature === form.signature && (literal || now.value === text)) {
        // Codex can treat a burst of text plus Enter as a paste. Submit only after the exact answer is visible.
        if (!await verifyAsyncPane()) {if (current()) setPhase('failed'); return;}
        if (!current()) return;
        const confirmed = read();
        if (confirmed?.kind !== 'text' || confirmed.signature !== now.signature ||
            JSON.stringify(confirmed.rows) !== JSON.stringify(now.rows)) {setPhase('stale'); return;}
        if (literal) {
          const proof = await inspect?.(confirmed.rows);
          if (!current()) return;
          if (!proof?.atEnd || proof.value !== text) continue;
          if (!unchanged()) {setPhase('stale'); return;}
        } else if (confirmed.value !== text) {setPhase('stale'); return;}
        const submission:DialogAnswer = literal ? {kind:'edit_async_other',key:'submit',seen:confirmed.rows} : {kind:'pick',rows:0,enter:true,seen:confirmed.rows};
        if (!await bound.answer(submission)) {if(current())setPhase('failed');return;}
        // A delivery acknowledgement is not a screen transition. Never resend Enter automatically.
        for (let after=0;after<20;after++) {
          await pause(150);await screen.readAgain?.();
          if(!current())return;
          const shown=read();
          if(shown?.kind!=='text'||JSON.stringify(shown.rows)!==JSON.stringify(confirmed.rows)){setPhase('idle');return;}
        }
        if(current())setPhase('still');
        return;
      }
    }
    if (current()) setPhase('still');
  }

  async function navigateAsync(action:'previous'|'next'|'skip'|'clear'|'submit') {
    const {dialog:before, asyncForm:form, terminal:screen, control:bound}=latest.current;
    const rows=before?.asyncQuestion?before.rows:form?.kind==='text'?form.rows:undefined;
    if(!rows || !screen || !bound?.ready || !bound.asyncQuestions || !answerable || busy || otherFlight.current) return;
    const navigation=codexAsyncNavigation(rows);
    if(!navigation || (action!=='submit'&&!bound.advancedAsyncQuestions) || (action==='next'&&!navigation.next) ||
       ((action==='clear'||action==='submit')&&(form?.kind!=='text'||form.value===undefined))) return;
    const sequence=++answerSequence.current;
    const current=()=>answerSequence.current===sequence && latest.current.shown && latest.current.terminal===screen &&
      latest.current.guard===guard && latest.current.sessionId===sessionId;
    const unchanged=()=>{
      const {length,rows:height}=screen.viewport();
      const now=readCodexAsyncScreen(screen.readRows?.(length-height,height)??[]);
      const seen=now?.kind==='choice'?now.dialog.rows:now?.kind==='text'?now.rows:undefined;
      return JSON.stringify(seen)===JSON.stringify(rows);
    };
    const finish=(next:Phase)=>{if(current())setPhase(next);};
    setPhase('sending');
    await screen.readAgain?.();
    if(!current() || !unchanged() || !await verifyAsyncPane() || !current() || latest.current.control!==bound || !unchanged()){finish('stale');return;}
    const input:DialogAnswer=action==='clear'?{kind:'clear_async_question',seen:rows}:action==='submit'?{kind:'pick',rows:0,enter:true,seen:rows}:
      action==='skip'?{kind:'skip_async_question',seen:rows}:{kind:'navigate_async_question',next:action==='next',seen:rows};
    if(!await bound.answer(input)){finish('failed');return;}
    for(let attempt=0;attempt<20;attempt++){
      await pause(150);await screen.readAgain?.();
      if(!current())return;
      if(!unchanged()){finish('idle');return;}
    }
    finish('still');
  }

  /** The two /memory pointers describe focus independently. Move one row and require
   * the exact same group identity and expected pointer before any next key. */
  async function focusMemory(target?:number) {
    const {dialog:before,terminal:screen,control:bound}=latest.current;
    const memory=before?.memory;
    if(!screen||!before||!memory||!bound?.memoryFocus||busy||otherFlight.current)return;
    const file=target!==undefined;
    if(file&&(memory.focus!=='files'||memory.clipped||target<0||target>=memory.files.length))return;
    const scope=()=>latest.current.answerable&&latest.current.shown&&latest.current.terminal===screen&&latest.current.guard===guard&&latest.current.sessionId===sessionId&&latest.current.control?.memoryFocus;
    const read=()=>{const result=readLift(screen,agent);return result.kind==='dialog'?result.dialog:undefined;};
    const same=(one:LiftedDialog,two:LiftedDialog|undefined)=>JSON.stringify(one.rows)===JSON.stringify(two?.rows);
    otherFlight.current=true;setPhase('sending');
    let outcome:Phase='failed';
    try{
      let now=before;
      const direction=file?(target<memory.selectedFile?-1:1):memory.focus==='files'?-1:1;
      const count=file?Math.abs(target-memory.selectedFile):direction===-1?memory.selectedFile+1:1;
      for(let index=0;index<count;index++){
        await screen.readAgain?.();
        if(!scope()||!same(now,read())||!await guard()||!scope()||!same(now,read())){outcome='stale';return;}
        const control=latest.current.control;
        if(!control?.ready||control.busy||!await control.answer({kind:'pick',rows:direction,enter:false,seen:now.rows})){outcome='failed';return;}
        const previous=now.memory!;
        const focus=file?'files':direction===1?'files':previous.selectedFile===0?'toggle':'files';
        const selected=file?previous.selectedFile+direction:direction===1?0:Math.max(0,previous.selectedFile-1);
        let advanced=false;
        for(let attempt=0;attempt<20;attempt++){
          await pause(150);await screen.readAgain?.();
          if(!scope()){outcome='stale';return;}
          const next=read();
          if(same(now,next))continue;
          if(!next?.memory||next.memory.identity!==memory.identity||next.memory.focus!==focus||next.memory.selectedFile!==selected){outcome='stale';return;}
          now=next;advanced=true;break;
        }
        if(!advanced){outcome='notMoved';return;}
      }
      if(file){
        await screen.readAgain?.();
        if(!scope()||!same(now,read())||!await guard()||!scope()||!same(now,read())){outcome='stale';return;}
        const control=latest.current.control;
        if(!control?.ready||control.busy||!await control.answer({kind:'pick',rows:0,enter:true,seen:now.rows})){outcome='failed';return;}
        for(let attempt=0;attempt<20;attempt++){
          await pause(150);await screen.readAgain?.();
          if(!scope())return;
          if(!same(now,read())){outcome='idle';return;}
        }
        outcome='still';return;
      }
      outcome='idle';
    }catch{/* No uncertain step is replayed. */}
    finally{otherFlight.current=false;setPhase(scope()?outcome:'idle');}
  }

  /** One guarded Settings or Permissions flight: `run` sends keys one at a time, each from a pane read again just before it, and ends on a note; leaving the pane or the session ends it silently. */
  async function claudeSettingsFlow(
    allowed: (initial: LiftedDialog) => boolean,
    run: (flight: SettingsFlight) => Promise<void>,
  ) {
    const {dialog: initial, terminal: screen, control: bound} = latest.current;
    const capability = tabCapability(initial?.id);
    if (busy || !latest.current.answerable || settingsFlight.current || !initial || !capability || (initial.noCancel && !initial.clipped) ||
      !screen || !bound?.[capability] || !allowed(initial)) return;
    const flight = Symbol();
    settingsFlight.current = flight;
    setSettingsNote('idle');
    setPhase('sending');
    const scoped = () => {
      const now = latest.current;
      return settingsFlight.current === flight && now.shown && now.answerable && now.terminal === screen &&
        now.guard === guard && now.sessionId === sessionId && now.control?.ready && now.control[capability];
    };
    const read = () => {
      const lifted = readLift(screen, agent);
      return lifted.kind === 'dialog' && lifted.dialog.id === initial.id ? lifted.dialog : undefined;
    };
    let result: SettingsNote = 'stale';
    const end = (note: SettingsNote) => {result = note;};
    try {
      await run({initial, screen, scoped, read, end, ...settingsKeys({screen, scoped, read, end, guard, control: () => latest.current.control})});
    } catch {
      result = 'failed';
    } finally {
      if (settingsFlight.current === flight) {
        const visible = scoped();
        settingsFlight.current = undefined;
        if (visible) {setPhase('idle'); setSettingsNote(result);}
      }
    }
  }

  const navigateClaudeSettings = (target?: number) => claudeSettingsFlow(initial => target !== initial.highlighted, async ({initial, screen, scoped, read, end, toTabs}) => {
    const count = initial.options.length;
    const forward = target === undefined ? 0 : (target - initial.highlighted + count) % count;
    const direction = forward > count / 2 ? -1 : 1;
    let prior = initial;
    // Left, Right and Esc act on the tabs only from the tab strip: Up there first. A cut card gets no arrows to close it, only Esc.
    if (!(target === undefined && initial.clipped) && (initial.settingsConfig && initial.settingsConfig.focus !== 'tabs' || initial.settingsStats?.focus === 'body')) {
      if (!await toTabs()) return;
      prior = read()!;
      end('stale');
    }
    for (let step = 0; step < count; step++) {
      await screen.readAgain?.();
      if (!scoped() || !await guard() || !scoped()) return;
      const pane = read();
      if (!pane || pane.signature !== prior.signature || pane.noCancel && !(target === undefined && pane.clipped)) return;
      const active = latest.current.control;
      if (!active?.ready || active.busy) return;
      const action: DialogAnswer = target === undefined ? {kind: 'dismiss', seen: pane.rows}
        : {kind: 'pick', rows: direction, enter: false, across: true, seen: pane.rows};
      if (!await active.answer(action)) {end(read()?.signature === pane.signature ? 'failed' : 'stale'); return;}
      const expected = (pane.highlighted + direction + count) % count;
      let arrived = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        await pause(150);
        await screen.readAgain?.();
        if (!scoped()) return;
        const current = read();
        if (target === undefined && !current) {end('idle'); return;}
        // A cut card does not tell the search box from the tabs in plain text, and Esc there only steps into the list: Esc again.
        if (target === undefined && pane.clipped === 'card' && current?.clipped === 'list') {prior = current; arrived = true; break;}
        if (!current || current.highlighted === pane.highlighted) continue;
        if (current.highlighted !== expected) return;
        if (current.highlighted === target) {end('idle'); return;}
        if (current.noCancel) return;
        prior = current;
        arrived = true;
        break;
      }
      if (!arrived) {end(target === undefined ? 'still' : 'notMoved'); return;}
    }
  });

  /** Opens Claude's own "Delete rule?" page for one listed rule: one arrow at a time until `❯` is on it, then Enter. The page's card asks before anything is deleted. */
  const removeClaudeRule = (index: number) => claudeSettingsFlow(initial => !!initial.permissionRules?.labels[index], async ({initial, end, read, press}) => {
    const listed = JSON.stringify(initial.permissionRules!.labels);
    const list = (now?: LiftedDialog) => JSON.stringify(now?.permissionRules?.labels) === listed ? now?.permissionRules : undefined;
    for (let step = 0; step <= initial.permissionRules!.labels.length; step++) {
      const pane = read(), current = list(pane)?.current;
      if (!pane || current === undefined) return;
      if (current === index) {
        if (await press(pick(0, true), now => list(now)?.current === index, now => !now)) end('idle');
        return;
      }
      // From the tab strip the first Down only enters the list: the same row stays marked, and a narrow pane redraws nothing.
      const moved = await press(pick(index > current ? 1 : -1), now => list(now)?.current === current,
        now => !!list(now) && JSON.stringify(now!.rows) !== JSON.stringify(pane.rows));
      if (!moved && (step > 0 || current >= 0 || !list(read()))) return;
    }
  });

  /** Flips one on/off switch of Claude's Config list (Claude Code saves it at once): into the list, to the row, Enter, then back to the tabs. */
  const toggleClaudeConfig = (row: number) => claudeSettingsFlow(initial => isConfigSwitch(initial.settingsConfig?.rows[row]), async ({initial, end, toRow, press, toTabs}) => {
    const start = initial.settingsConfig!, {label, value} = start.rows[row], flipped = value === 'on' ? 'off' : 'on';
    if (await toRow(start, row) &&
      await press(pick(0, true), config(now => onRow(now, label) && now.changeable),
        config(now => onRow(now, label) && now.rows[now.current].value === flipped && unchanged(start, now, label))) &&
      await toTabs()) end('idle');
  });

  /** Opens a Config row that has its own list: that list's card takes it from there, and its cancel returns here. */
  const openClaudeConfig = (row: number) => claudeSettingsFlow(initial => isConfigSubmenu(initial.settingsConfig?.rows[row]), async ({initial, end, toRow, press}) => {
    const start = initial.settingsConfig!, {label} = start.rows[row];
    if (await toRow(start, row) && await press(pick(0, true), config(now => onRow(now, label) && now.opens), now => !now)) end('idle');
  });

  /** Steps a multi-value row of Claude's Config list with Left or Right (Claude Code saves it at once): into the list, to the row, one arrow, then back to the tabs. */
  const adjustClaudeConfig = (row: number, step: 1 | -1) => claudeSettingsFlow(initial => !!initial.settingsConfig?.arrows && isConfigChoice(initial.settingsConfig.rows[row]), async ({initial, end, toRow, press, toTabs}) => {
    const start = initial.settingsConfig!, {label} = start.rows[row];
    // The value as the highlighted row draws it, which a narrow pane cuts off.
    let before = '';
    if (await toRow(start, row) &&
      await press(pick(step, false, true), config(now => {before = now.rows[now.current]?.value; return onRow(now, label) && now.adjusts;}),
        config(now => onRow(now, label) && now.rows[now.current].value !== before && unchanged(start, now, label))) &&
      await toTabs()) end('idle');
  });

  /** Puts `query` in Claude's own Config search box: Esc clears what it holds, then the text is typed (tmux). */
  const searchClaudeConfig = (query: string) => claudeSettingsFlow(initial => !!initial.settingsConfig && !!latest.current.control?.secretText, async ({end, read, press, toSearch}) => {
    if (!await toSearch()) return;
    if (read()?.settingsConfig?.query && !await press(seen => ({kind: 'dismiss', seen}),
      config(now => now.focus === 'search' && !!now.query), config(now => now.focus === 'search' && !now.query))) return;
    if (query && !await press(seen => ({kind: 'type_settings', text: query, seen}),
      config(now => now.focus === 'search' && !now.query), config(now => now.focus === 'search' && now.query === query))) return;
    end('idle');
  });

  /** Shows one Stats view, or one date range (`r` cycles them, tmux): Down below the tab strip first. */
  const showClaudeStats = (want: {view?: 'overview' | 'models'; range?: number}) => claudeSettingsFlow(initial => !!initial.settingsStats, async ({end, read, press}) => {
    const below = stat(now => now.focus === 'body');
    if (read()?.settingsStats?.focus === 'tabs' && !await press(pick(1), stat(now => now.focus === 'tabs'), below)) return;
    const {view, range} = want;
    if (view && read()?.settingsStats?.view !== view &&
      !await press(pick(view === 'models' ? 1 : -1, false, true), below, stat(now => now.focus === 'body' && now.view === view))) return;
    for (let step = 1; range !== undefined && step < claudeStatsRanges.length; step++) {
      const before = read()?.settingsStats?.range;
      if (before === range) break;
      if (before === undefined || !await press(seen => ({kind: 'type_settings', text: 'r', seen}), below, stat(now => now.range !== undefined && now.range !== before))) return;
    }
    if (range === undefined || read()?.settingsStats?.range === range) end('idle');
  });

  /** Chooses one option, or cancels the dialog (no target), only while the screen still shows the dialog the person chose from. Moving the highlight
   * comes first and is read back: Enter is pressed only once the dialog shows the chosen option highlighted. Each key carries the rows of the dialog
   * as just read, and the host reads the pane again right before pressing it: a pane that no longer shows exactly that dialog gets nothing. */
  async function answer(selection?: number | 'previous' | 'next', customText?: string) {
    const {dialog: before, terminal: screen, control: bound} = latest.current;
    const target = typeof selection === 'number' ? selection : undefined;
    const page = typeof selection === 'string' ? selection : undefined;
    if (page && (busy || !before?.listScroll?.[page])) return;
    if ((freshUpdate && selection!==undefined) || !before || !screen || !bound?.ready || !answerable || otherFlight.current || bound.busy || (before.asyncQuestion && !bound.asyncQuestions) || phase === 'sending') return;
    if(before.memory&&target!==undefined&&(!bound.memoryFocus||(before.memory.clipped&&!before.toggle)))return;
    const custom = customText !== undefined;
    if (custom && (!bound.inspectAsyncOther || !bound.advancedAsyncQuestions || !before.asyncQuestion || target !== before.options.length-1 || before.options[target]?.label !== 'Other' || !customText.trim())) return;
    if(customText!==undefined&&(/\p{Cc}/u.test(customText)||customText.trim()!==customText)){setPhase('failed');return;}
    const sequence = ++answerSequence.current;
    const current = () => answerSequence.current === sequence && latest.current.shown && latest.current.terminal === screen && latest.current.guard === guard && latest.current.sessionId === sessionId && latest.current.dialog?.signature === before.signature;
    const finish = (next: Phase) => {if (current()) setPhase(next);};
    setPhase('sending');
    const dialogNow = () => {const now = readLift(screen, agent); return now.kind === 'dialog' && now.dialog.signature === before.signature && now.dialog.highlighted === before.highlighted ? now.dialog : undefined;};
    const onScreen = () => !!dialogNow();
    // A list that scrolls as the highlight moves shows other rows, so the chosen option is found by what it says, not by its place.
    const chosen = target === undefined ? undefined : before.options[target];
    const twins = before.options.filter(option => option.label === chosen?.label && option.detail === chosen?.detail).length > 1;
    const requireSameDialog = before.asyncQuestion || before.id === 'approval' || before.id === 'question';
    // The dialog as the screen was read at the tap, and later as read back with the chosen option highlighted: what each key is sent to.
    await screen.readAgain?.();
    let tapped = dialogNow();
    let confirmed = tapped ?? before;
    let replaced = false;
    const highlightsChosen = () => {const now = readLift(screen, agent); const row = now.kind === 'dialog' ? now.dialog.options[now.dialog.highlighted] : undefined;
      // The body is what the prompt asks about (command, folder): another body is another prompt. A scrolling list only changes its options, a status tab its body.
      if (now.kind === 'dialog' && (requireSameDialog ? now.dialog.signature !== before.signature : !before.statusTabs && JSON.stringify(now.dialog.body) !== JSON.stringify(before.body))) replaced = true;
      const same = now.kind === 'dialog' && now.dialog.title === before.title &&
        !replaced &&
        row?.label === chosen?.label && row?.detail === chosen?.detail && (!twins || now.dialog.highlighted === target);
      if (same) confirmed = now.dialog;
      return same;};
    const settles = async (test: () => boolean) => {for (let attempt = 0; attempt < 20; attempt++) {await pause(150); await screen.readAgain?.(); if (test()) return true;} return false;};
    // A key the host refused (the pane shows something else by now) changed nothing: say so if this screen has moved on too.
    const refused = () => finish(onScreen() ? 'failed' : 'stale');
    if (!tapped || !await guard()) {finish('stale'); return;}
    tapped = dialogNow();
    if (!current() || latest.current.control !== bound || !tapped) {finish('stale'); return;}
    confirmed = tapped;
    if (before.toggle && target !== undefined) {
      if (!await bound.answer({kind: 'pick', rows: 0, enter: false, space: true, seen: tapped.rows})) {refused(); return;}
      finish(await settles(() => {const now = readLift(screen, agent); return now.kind === 'dialog' && now.dialog.toggle !== undefined && now.dialog.toggle !== before.toggle;}) ? 'idle' : 'still');
      return;
    }
    if (chosen?.key) {
      if (!await bound.answer(chosen.key === 't' ? {kind: 'trust_hook', seen: tapped.rows} : {kind: 'pick', rows: 0, enter: false, space: true, seen: tapped.rows})) {refused(); return;}
      finish(await settles(() => !onScreen()) ? 'idle' : 'still');
      return;
    }
    if (page && JSON.stringify(tapped.rows) !== JSON.stringify(before.rows)) {finish('stale'); return;}
    // Paging stops at the first unseen row; selecting a row is a separate action.
    let rows = page === 'next' ? tapped.options.filter(option => !option.key).length - tapped.highlighted : page === 'previous' ? -1 - tapped.highlighted : target === undefined ? 0 : target - tapped.highlighted;
    const movedWindow = () => {const next = readLift(screen, agent); return next.kind === 'dialog' && next.dialog.title === before.title && !!next.dialog.listScroll && next.dialog.signature !== before.signature;};
    while (rows !== 0) {
      const step = Math.max(-pickStep, Math.min(pickStep, rows));
      if (!await bound.answer({kind: 'pick', rows: step, enter: false, ...tapped.across ? {across: true} : {}, seen: tapped.rows})) {refused(); return;}
      rows -= step;
      if (rows === 0) {
        if (!await settles(page ? movedWindow : () => highlightsChosen() || replaced)) {finish('notMoved'); return;}
        break;
      }
      // A tall picker can require more than one guarded move. The intermediate highlight must still be in the original list.
      const intermediate: number = tapped.highlighted + step;
      const readIntermediate = (): LiftedDialog | undefined => {
        const read = readLift(screen, agent);
        return read.kind === 'dialog' && read.dialog.signature === before.signature && read.dialog.highlighted === intermediate ? read.dialog : undefined;
      };
      if (!await settles(() => !!readIntermediate())) {finish('notMoved'); return;}
      if (!current() || !await guard()) {finish('stale'); return;}
      tapped = readIntermediate();
      if (!current() || !tapped) {finish('stale'); return;}
      confirmed = tapped;
    }
    if (page || ((tapped.statusTabs || tapped.browse) && target !== undefined)) {finish('idle'); return;}
    if (replaced) {finish('stale'); return;}
    if (customText !== undefined) {
      // The expected echo changes the option label and signature; hold the dock and require the exact new row instead.
      otherFlight.current=true;
      const scope=()=>!screen.readFailed?.() && latest.current.shown && latest.current.terminal===screen && latest.current.guard===guard &&
        latest.current.sessionId===sessionId && latest.current.control?.ready && latest.current.control.asyncQuestions && latest.current.control.advancedAsyncQuestions;
      const raw=()=>{const {length,rows}=screen.viewport();return screen.readRows?.(length-rows,rows)??[];};
      const complete=async():Promise<Phase>=>{
        await screen.readAgain?.();
        if (!current() || !await guard() || !current() || !highlightsChosen()) return 'stale';
        const selected=confirmed;
        const blank=await bound.inspectAsyncOther!(selected.rows);
        if(!scope()||blank?.value!==''||!blank.atEnd)return 'stale';
        if (!await bound.answer({kind:'type_async_question',text:customText,seen:selected.rows})) return 'notTyped';
        await pause(1000);
        for (let attempt=0;attempt<20;attempt++) {
          await pause(150);await screen.readAgain?.();
          if (!scope()) return 'stale';
          const echo=readCodexOtherEcho(selected,customText,raw());
          if (echo.kind==='changed') return 'stale';
          if (echo.kind==='waiting') continue;
          if (!await guard() || !scope()) return 'stale';
          const verified=readCodexOtherEcho(selected,customText,raw());
          if (verified.kind!=='ready' || JSON.stringify(verified.rows)!==JSON.stringify(echo.rows)) return 'stale';
          const edited=await bound.inspectAsyncOther!(verified.rows);
          if(!scope()||edited?.value!==customText||!edited.atEnd)continue;
          if (!await bound.answer({kind:'edit_async_other',key:'submit',seen:verified.rows})) return 'failed';
          return await settles(()=>readCodexOtherEcho(selected,customText,raw()).kind!=='ready') ? 'idle' : 'still';
        }
        return 'still';
      };
      let outcome:Phase='failed';
      try {outcome=await complete();} catch { /* A lost read or acknowledgement never causes a retry. */ }
      finally {otherFlight.current=false;setPhase(scope()?outcome:'idle');}
      return;
    }
    if (target !== undefined && requireSameDialog && (!await guard() || !current() || !highlightsChosen())) {finish('stale'); return;}
    if (!await bound.answer(target === undefined ? {kind: 'dismiss', seen: confirmed.rows} : {kind: 'pick', rows: 0, enter: true, seen: confirmed.rows})) {refused(); return;}
    // The card is gone once the dialog closes; one that is still open says so.
    const closed = await settles(() => !onScreen() && !highlightsChosen());
    const answered = closed ? approvalAnswer(agent, before, chosen?.label) : undefined;
    if (answered) onApproval?.(answered);
    finish(closed ? 'idle' : 'still');
  }
  // Codex copies with OSC 52, which reaches the attached terminal; TerminalPane asks before this device's clipboard is written.
  async function copyStatus() {
    const {dialog: before, terminal: screen, control: bound} = latest.current;
    if (busy || otherFlight.current || !latest.current.answerable || !before?.statusTabs || !screen || !bound?.copyStatus) return;
    const scope = () => latest.current.shown && latest.current.terminal === screen && latest.current.guard === guard && latest.current.sessionId === sessionId;
    otherFlight.current = true; setPhase('sending'); setCopyMissing(false);
    let received = false, outcome: Phase = 'failed';
    const subscription = (copies ?? screen).subscribe(() => {received = true;}, ['clipboard']);
    try {
      await screen.readAgain?.();
      const now = readLift(screen, agent);
      if (now.kind !== 'dialog' || now.dialog.signature !== before.signature || !await guard() || !scope() || latest.current.control !== bound) outcome = 'stale';
      else if (await bound.answer({kind: 'copy_status', seen: now.dialog.rows})) {
        for (let attempt = 0; attempt < 20 && !received && scope(); attempt++) await pause(150);
        if (scope()) setCopyMissing(!received);
        outcome = 'idle';
      }
    } catch { /* An uncertain copy is never replayed. */ }
    finally {subscription.dispose(); otherFlight.current = false; setPhase(scope() ? outcome : 'idle');}
  }
  const [usageFailed, setUsageFailed] = useState(false);
  const [confirmation, setConfirmation] = useState<{signature: string; index: number}>();
  const confirm = confirmation?.signature === signature ? confirmation?.index : undefined;
  useEffect(() => setConfirmation(undefined), [signature]);
  // An option that keeps a permission rule, installs a new version, or that the model rates caution or dangerous, is never one tap: it first shows what it keeps or causes.
  const choose = (index: number) => {if(dialog?.options[index]?.unavailable)return;if(freshUpdate){if(dialog?.options[index]?.label==='Skip')void answer();return;}if(dialog?.memory?.focus==='files'){void focusMemory(index);return;}const picked = dialog?.options[index]; if (picked?.remember || picked?.installs || picked?.danger) {if (signature) setConfirmation({signature, index});} else {setConfirmation(undefined); void answer(index);}};
  const update = dialog?.id === 'update';
  const order = dialog?.options.map((_, index) => index) ?? [];
  if (update && dialog) {
    const rank = (index: number) => dialog.options[index].label === 'Skip' ? 0 : dialog.options[index].installs ? 2 : 1;
    order.sort((a, b) => rank(a) - rank(b));
  }
  const picked = confirm === undefined ? undefined : dialog?.options[confirm];
  const consequence = picked?.remember ? undefined : picked?.installs ? 'agentPickerInstall' : consequenceKey(dialog?.id, picked?.danger, picked?.label);
  const nav=codexAsyncNavigation(dialog?.asyncQuestion?dialog.rows:asyncForm?.kind==='text'?asyncForm.rows:[]);
  const navigation=nav?[
    {id:'previous',label:t(nav.previous?'agentAsyncQuestionPrevious':'agentAsyncQuestionMain'),disabled:busy||!control?.advancedAsyncQuestions,onClick:()=>void navigateAsync('previous')},
    ...nav.next?[{id:'next',label:t('agentAsyncQuestionNext'),disabled:busy||!control?.advancedAsyncQuestions,onClick:()=>void navigateAsync('next')}]:[],
    {id:'skip',label:t('agentAsyncQuestionSkip'),disabled:busy||!control?.advancedAsyncQuestions,onClick:()=>void navigateAsync('skip')},
  ]:[];
  const blockingSupported=!!blockingScreen&&control?.blockingNotes===true&&(blockingScreen.page?.total===1||control.blockingPages===true);
  const unavailableNotes=!!blockingScreen&&!blockingSupported&&!blockingScreen.notes&&blockingScreen.confirmation===undefined;
  const hookEvents=dialog?.id==='claude-hook-events'||dialog?.id==='codex-hook-events';
  const [listAbove, listBelow] = hookEvents ? ['agentPickerHookEventsAbove', 'agentPickerHookEventsBelow'] as const
    : dialog?.id === 'codex-hook-list' ? ['agentCodexHooksAbove', 'agentCodexHooksBelow'] as const
    : dialog?.id === 'release-notes' ? ['agentPickerVersionAbove', 'agentPickerVersionBelow'] as const
    : dialog?.id === 'claude-release-notes-version' ? ['agentPickerNotesAbove', 'agentPickerNotesBelow'] as const
    : dialog?.id === 'theme' ? ['agentPickerThemeAbove', 'agentPickerThemeBelow'] as const
    : dialog?.id === 'kimi-undo' ? ['agentPickerPromptAbove', 'agentPickerPromptBelow'] as const
    : dialog?.id === 'codex-resume' ? ['agentCodexResumeAbove', 'agentCodexResumeBelow'] as const
    : ['agentPickerModelAbove', 'agentPickerModelBelow'] as const;
  const actions = [
    ...dialog?.listScroll?.previous ? [{id: 'list-previous', label: t(listAbove), disabled: busy, onClick: () => void answer('previous')}] : [],
    ...dialog?.listScroll?.next ? [{id: 'list-next', label: t(listBelow), disabled: busy, onClick: () => void answer('next')}] : [],
    ...unavailableNotes?[{id:'notes',label:t('agentBlockingNotesOpen'),disabled:true,onClick:()=>{}},...blockingScreen?.navigable&&blockingScreen.page?[...blockingScreen.page.number>1?[{id:'previous',label:t('agentAsyncQuestionPrevious'),disabled:true,onClick:()=>{}}]:[],...blockingScreen.page.number<blockingScreen.page.total?[{id:'next',label:t('agentAsyncQuestionNext'),disabled:true,onClick:()=>{}}]:[]]:[]]:[],
    ...dialog?.memory?[{id:'memory-focus',label:t(dialog.memory.focus==='files'?'agentPickerFocusMemoryToggle':'agentPickerFocusMemoryFiles'),disabled:busy||!control?.memoryFocus,onClick:()=>void focusMemory()}]:[],
    ...dialog?.statusTabs && / u usage\b/.test(dialog.rows[dialog.rows.length-1]) ? [{id: 'usage', label: t('agentCodexUsageSettings'), onClick: () => {setUsageFailed(false); openWebPage(url => api.openWebUrl(url), codexUsageSettings).catch(() => setUsageFailed(true));}}] : [],
    ...dialog?.statusTabs && control?.copyStatus ? [{id: 'copy-status', label: t('agentCodexStatusCopy'), disabled: busy, onClick: () => void copyStatus()}] : [],
    ...dialog && !dialog.noCancel && !freshUpdate ? [{id: 'cancel', label: t(dialog.id==='claude-hook-events'||dialog.id==='claude-hook-matchers'||dialog.id==='codex-hook-list'||dialog.id==='claude-release-notes-version'||agent==='Claude Code'&&/enter to (?:select|confirm) · esc to go back$/.test(dialog.hint.join(' '))?'navigationBack':dialog.statusTabs?'agentCodexStatusClose':dialog.id==='codex-resume'?(dialog.body?.length?'agentCodexResumeClear':'agentCodexResumeClose'):'agentPickerCancel'), disabled: busy, onClick: () => void answer()}] : [],
    ...asyncQuestion ? navigation : [], ...reconnect,
  ];
  if (daemonCard) return null;
  if(claudeRewind&&terminal)return <ClaudeRewindDock rows={screenRows} screen={terminal} sessionId={sessionId} guard={guard} control={control} answerable={answerable} onResult={(source,note)=>setRewindResult(note?{source,note}:undefined)}/>;
  if(blockingScreen&&terminal&&!ownCard&&(blockingSupported||blockingScreen.notes||blockingScreen.confirmation!==undefined||asyncOnly||!dialog))return <CodexBlockingNotesDock block={blockingScreen} last={blockingScreen} screen={terminal} dock={sessionId} answerer={blockingAnswerer} available={blockingSupported&&!!blockingAnswerer&&answerable&&!control?.busy} noteSupported={blockingSupported} connectionStatus={nativeDialogStatus(control,answerable&&(!control?.ready||blockingSupported&&!!blockingAnswerer),false)} reconnect={reconnect}/>;
  if(shown&&agent==='Codex'&&!ownCard&&codexNotesVisible(screenRows)&&!blockingScreen)return <DialogDock sessionId={sessionId} dialog={{id:'codex-blocking-unknown',title:t('chatQuestionTitle'),status:t('agentAsyncQuestionUnreadable'),children:<pre className="agent-dialog-screen">{questionScreen(agent,screenRows)}</pre>,actions:reconnect}}/>;
  if (asyncForm) {
    const alert = phase !== 'idle' && phase !== 'sending' ? phaseNote(phase) : undefined;
    if (asyncForm.kind === 'queue') return <DialogDock key="async-queue" sessionId={sessionId} pending={false} dialog={{
      id: 'codex-async-queue', title: t('agentAsyncQuestions'), body: [t('agentAsyncQuestionCount', {count: asyncForm.count})],
      status: asyncStatus, alert, actions: [{id: 'open', label: t('agentAsyncQuestionOpen'), disabled: busy, onClick: () => void asyncAnswer()}, ...reconnect],
    }}/>;
    return <DialogDock key={asyncForm.questionId} sessionId={sessionId} dialog={{
      id: 'codex-async-text', title: asyncForm.title, body: [...asyncForm.body, ...(asyncForm.value !== undefined ? [asyncForm.value] : [])], label: t('agentAsyncQuestions'),
      other: asyncForm.value === undefined ? {label: t('agentAsyncQuestionText'), submit: t('agentAsyncQuestionSubmit'), disabled: busy, onSubmit: text => void asyncAnswer(text)} : undefined,
      status: asyncStatus, note: asyncForm.wrapped ? t('agentAsyncQuestionWrappedText') : asyncForm.value !== undefined ? t('agentAsyncQuestionExistingText') : undefined, alert, actions: [
        ...asyncForm.value!==undefined&&!asyncForm.wrapped?[
          {id:'submit-existing',label:t('agentAsyncQuestionSubmit'),disabled:busy,onClick:()=>void navigateAsync('submit')},
          {id:'clear-existing',label:t('agentAsyncQuestionClear'),disabled:busy||!control?.advancedAsyncQuestions,onClick:()=>void navigateAsync('clear')},
        ]:[],...navigation,...reconnect],
    }}/>;
  }
  if(dialog&&editedOther)return <DialogDock sessionId={sessionId} dialog={{
    id:'codex-async-edited:'+dialog.signature,title:dialog.title,label:t('agentAsyncQuestions'),body:dialog.body,
    options:dialog.options.map((option,index)=>({...option,current:index===dialog.highlighted,disabled:true})),
    note:confirmedOther?t('agentAsyncQuestionExistingText'):undefined,status:(readFailed||confirmedOther&&control?.inspectAsyncOther)?asyncStatus:t('agentAsyncQuestionCustomUnavailable'),
    alert:phase!=='idle'&&phase!=='sending'?phaseNote(phase):undefined,
    actions:[
      ...(confirmedOther?[{id:'submit-existing',label:t('agentAsyncQuestionSubmit'),disabled:busy||!control?.inspectAsyncOther,onClick:()=>void editOther('submit')},
        {id:'clear-existing',label:t('agentAsyncQuestionClear'),disabled:busy||!control?.inspectAsyncOther,onClick:()=>void editOther('clear')}]:[]),
      ...navigation,...reconnect],
  }}/>;
  const customChoice=dialog?.asyncQuestion && dialog.options.at(-1)?.label==='Other';
  const customReady=!!control?.inspectAsyncOther&&(!editedValue||confirmedOther?.value==='');
  const capability = tabCapability(dialog?.id);
  if (dialog && capability && !ownCard) {
    const permissions = dialog.id === 'claude-permissions';
    const title = t(permissions ? 'agentClaudePermissionsTitle' : 'agentClaudeSettingsTitle');
    const live = !!control?.[capability], config = dialog.settingsConfig, stats = dialog.settingsStats;
    const available = live && !dialog.noCancel, closable = available || live && !!dialog.clipped, off = busy || !available, typing = !off && !!control?.secretText;
    // A cut card offers its tabs only while the keyboard is on the tab strip.
    const belowCut = !!dialog.clipped && ((config ?? stats)?.focus ?? 'tabs') !== 'tabs';
    return <DialogDock sessionId={sessionId} dialog={{
      id: dialog.id!, title, label: title, fresh,
      children: <div className="agent-dialog-body">{config && (config.rows.length || config.query) ? <>
        <form key={config.query} role="search" className="button-row" onSubmit={event => {
          event.preventDefault();
          void searchClaudeConfig(String(new FormData(event.currentTarget).get('query')).replace(/\p{Cc}/gu, '').trim());
        }}>
          <input type="search" name="query" maxLength={40} aria-label={t('agentClaudeConfigSearch')} defaultValue={config.query} disabled={!typing}/>
          <button type="submit" disabled={!typing}>{t('agentClaudeConfigSearchSubmit')}</button>
        </form>
        {config.rows.map((row, index) => isConfigSwitch(row)
          ? <label key={row.label} className="agent-dialog-row"><input type="checkbox" role="switch" aria-label={row.label} checked={row.value === 'on'} disabled={off} onChange={() => void toggleClaudeConfig(index)}/>{row.label}</label>
          : isConfigSubmenu(row)
            ? <button key={row.label} type="button" className="agent-dialog-row" disabled={off} onClick={() => void openClaudeConfig(index)}>{row.label}: {row.value}</button>
            : <div key={row.label} role="group" aria-label={row.label}>
              <p className="agent-dialog-row">{row.label}: {row.value}</p>
              {config.arrows && <div className="button-row">{([[-1, 'agentClaudeConfigPrevious'], [1, 'agentClaudeConfigNext']] as const).map(([step, name]) =>
                <button key={step} type="button" aria-label={t(name, {setting: row.label})} disabled={off} onClick={() => void adjustClaudeConfig(index, step)}>{step < 0 ? '‹' : '›'}</button>)}</div>}
            </div>)}
        {!!config.hidden && <p>{t('agentClaudeConfigHidden', {count: config.hidden})}</p>}
        <p>{t('agentClaudeConfigSaved')}</p>
      </> : stats ? <>
        <div className="button-row">{(['overview', 'models'] as const).map(view => <button key={view} type="button" aria-pressed={stats.view === view} disabled={off}
          onClick={() => void showClaudeStats({view})}>{t(view === 'models' ? 'agentClaudeStatsModels' : 'agentClaudeStatsOverview')}</button>)}</div>
        <div className="button-row">{claudeStatsRanges.map((name, range) => <button key={name} type="button" aria-pressed={stats.range === range}
          disabled={!typing || stats.range === undefined} onClick={() => void showClaudeStats({range})}>{t(statsRangeLabels[range])}</button>)}</div>
        <pre className="agent-dialog-screen">{dialog.body.join('\n')}</pre>
      </> : <>
        {dialog.permissionRules ? <>
          {dialog.permissionRules.intro.map((row, index) => <p key={index}>{row}</p>)}
          {dialog.permissionRules.labels.map((label, index) => <button key={index} type="button" className="agent-dialog-row" disabled={off} onClick={() => void removeClaudeRule(index)}>
            {t('agentClaudePermissionsRemove', {rule: label})}</button>)}
          {dialog.permissionRules.hidden.map(row => <p key={row}>{row}</p>)}
        </> : dialog.body.map((row, index) => <p key={index}>{row}</p>)}
        {permissions && <p>{t('agentClaudePermissionsReadOnly')}</p>}
      </>}</div>,
      options: dialog.options.map((option, index) => ({
        label: option.label, current: index === dialog.highlighted, disabled: off || belowCut,
        onSelect: () => void navigateClaudeSettings(index),
      })),
      status: closable || live && (config || stats) && phase === 'sending' ? nativeDialogStatus(control, answerable, phase === 'sending') : t(permissions ? 'agentClaudePermissionsUnavailable' : 'agentClaudeSettingsUnavailable'),
      alert: settingsNote !== 'idle' ? phaseNote(settingsNote) : undefined,
      actions: [{id: 'close', label: t(permissions ? 'agentClaudePermissionsClose' : 'agentClaudeSettingsClose'), disabled: busy || !closable, onClick: () => void navigateClaudeSettings()}, ...reconnect],
    }}/>;
  }
  if (dialog?.id === 'permission' && servicePermission) return null;
  if (serviceForm && (!dialog || dialog.id === 'question')) return null;
  // Cline CLI's dialogs, and Gemini CLI's apart from its two `/rewind` pages, are shown, never answered: no host sends them dialog keys.
  if (dialog && (agent === 'Gemini CLI' && !dialog.id?.startsWith('rewind') || agent === 'Cline CLI')) return <DialogDock sessionId={sessionId} dialog={{
    id: dialog.id ?? 'list', title: dialog.title, fresh, body: dialog.body, status: t('openCodeNativeReadOnly'),
    options: dialog.options.map(({label, detail}, index) => ({label, detail, current: index === dialog.highlighted})), hints: dialog.hint.length ? [dialog.hint.join(' ')] : [],
  }}/>;
  if (dialog && !(blockingScreen&&ownCard)) return <DialogDock sessionId={sessionId} dialog={{
    // Kimi Code's dialog-only input takes no Stop.
    ...agent==='Kimi Code'&&{allowStop:false},
    id: dialog.asyncQuestion ? 'codex-async-choice:'+dialog.signature : update ? 'update' : 'list', focusFirstOption: update && /^Skip(?:$| )/.test(dialog.options[order[0]]?.label ?? ''), title: dialog.statusTabs ? t('agentCodexStatus') : dialog.title, label: t(dialog.asyncQuestion ? 'agentAsyncQuestions' : dialog.statusTabs ? 'agentCodexStatus' : 'agentPickerTitle'), body: dialog.statusTabs ? undefined : dialog.body, fresh,
    // The TUI may start on the option that installs; the card never presents it as chosen.
    options: dialog.memory?.clipped&&!dialog.toggle?dialog.memory.files.map(file=>({...file})): [
      ...order.filter(index => !customChoice || index !== dialog.options.length-1).map(index => {const option = dialog.options[index]; return {label: dialog.statusTabs ? t(statusTabLabels[index]) : dialog.toggle ? t(dialog.toggle === 'on' ? 'agentPickerMemoryOn' : 'agentPickerMemoryOff') : dialog.id === 'github-app' && option.label === 'Continue' ? t('filesContinue') : optionLabel(option), detail: option.detail, current: !dialog.toggle && index === dialog.highlighted && !option.installs, disabled: busy || !!option.unavailable || (option.key === 't' && !control?.hookTrust) || (option.key === 'Space' && control?.pickSpace === false) || (freshUpdate && option.label!=='Skip') || !!(dialog.memory&&!control?.memoryFocus) || !!(dialog.asyncQuestion && index === dialog.options.length - 1 && /^Other(?: \(write an answer\))?$/.test(option.label)), onSelect: () => choose(index)};}),
      ...dialog.memory?.focus==='toggle'?dialog.memory.files.map(file=>({...file})):[],
    ],
    note:copyMissing?t('agentCodexStatusCopyMissing'):dialog.memory?.clipped?t('agentPickerMemoryClipped'):dialog.memory&&!control?.memoryFocus?t('agentPickerMemoryFocusUnavailable'):undefined,
    other: customChoice ? {label:t('agentAsyncQuestionCustomAnswer'),submit:t('agentAsyncQuestionSubmit'),disabled:busy||!customReady,onSubmit:text=>void answer(dialog.options.length-1,text)} : undefined,
    hints: [...unavailableNotes?[t('agentBlockingNotesUnavailable')]:[], ...dialog.asyncQuestion && !customChoice && dialog.options.some(option => /^Other(?: \(write an answer\))?$/.test(option.label)) ? [t('agentAsyncQuestionCustomUnavailable')] : [], ...dialog.options.some(option => option.installs) ? [t('agentPickerInstallNote')] : [], ...dialog.options.some(option => option.unavailable) ? [t(agent === 'Kimi Code' ? 'agentPickerFeedbackInTerminal' : 'agentPickerAlwaysInTerminal')] : [], ...dialog.more && !dialog.listScroll ? [t('agentPickerMore')] : [], ...dialog.hint.length ? [dialog.hint.join(' ')] : []], status: dialog.asyncQuestion ? asyncStatus??(customChoice&&!customReady?t('agentAsyncQuestionCustomUnavailable'):undefined) : folderTrust && !live ? t('agentTrustUnavailable') : nativeDialogStatus(control,answerable,phase==='sending'),
    alert: phase !== 'idle' && phase !== 'sending' ? phaseNote(phase) : usageFailed && dialog.statusTabs ? t('agentCodexUsageSettingsFailed') : undefined, actions,
    children: dialog.statusTabs ? <pre className="agent-dialog-screen">{dialog.body.join('\n')}</pre> : confirm !== undefined && dialog.options[confirm] && <section className="agent-dialog-confirm" aria-label={t(picked?.installs ? 'agentPickerInstallTitle' : consequence ? 'agentPickerDangerTitle' : 'agentPickerRememberTitle')}>
      <p>{t(consequence ?? 'agentPickerRemember', {agent: agent ?? ''})}</p>
      <p><code>{optionLabel(dialog.options[confirm])}</code></p>
      <div className="button-row">
        <button type="button" onClick={() => setConfirmation(undefined)}>{t('agentPickerRememberCancel')}</button>
        <button type="button" disabled={busy} onClick={() => {setConfirmation(undefined); void answer(confirm);}}>{t(picked?.installs ? 'agentPickerInstallApply' : consequence ? 'agentPickerDangerApply' : 'agentPickerRememberApply')}</button>
      </div>
    </section>,
  }}/>;
  // A check list or a text box of the typed model is a form of its own; a box that takes a secret says so and sends nothing.
  const form = shown && !asyncOnly && !ownCard && !incompleteTrust && terminal && hasDialogProfile(agent) && lift.kind === 'unliftable' ? readForm(terminal, agent as DialogAgent) : undefined;
  if (terminal && form && (form.kind === 'multi' || form.kind === 'input')) return <AgentFormDock sessionId={sessionId} terminal={terminal} agent={agent as DialogAgent} dialog={form} answerable={answerable || (managedSignin && canAnswer && !readFailed && form.kind === 'input' && !!form.input?.secret)} guard={guard} fresh={fresh}/>;
  // A dialog that cannot be read exactly, a menu the agent reported that is not on screen, or an approval or plan decision of an
  // agent whose dialogs were never captured (Grok Build, Gemini CLI, OpenCode): show its native read-only state. So is a
  // Grok Build question, which no conversation card shows.
  const unreadable = !complete.includes(agent) && (waiting === 'approval' || waiting === 'plan' || (waiting === 'question' && agent === 'Grok Build'));
  // A question is shown as it is drawn; any other dialog the profile cannot read exactly shows its own rows, read-only.
  const question = asyncScreen?.kind === 'unknown' ? asyncScreen.rows.join('\n') : questionScreen(agent, screenRows) || dialogCopy(agent, screenRows);
  if (asyncScreen?.kind === 'unknown') return <DialogDock sessionId={sessionId} dialog={{
    id: 'codex-async-unknown', title: t('agentAsyncQuestions'), status: t('agentAsyncQuestionUnreadable'),
    children: <pre className="agent-dialog-screen">{question}</pre>, actions: reconnect,
  }}/>;
  if (shown && !ownCard && (lift.kind === 'unliftable' || waiting === 'menu' || unreadable)) return <DialogDock sessionId={sessionId} dialog={{
    id: incompleteTrust ? 'folder-trust-incomplete' : 'unknown', title: t('agentPickerTitle'), fresh, status: t(incompleteTrust ? 'agentTrustIncomplete' : 'agentDialogUnrecognized'),
    children: question && <pre className="agent-dialog-screen">{question}</pre>, actions: incompleteTrust ? [] : reconnect,
  }}/>;
  if(shown&&rewindResult&&rewindResult.source===terminal)return <p role="alert" className="agent-composer-note">{t(rewindResult.note==='different'?'agentRewindDifferent':'agentRewindUnread')}</p>;
  return null;
}
