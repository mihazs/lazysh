import SettingsNavigation,{type SettingsPage,type SettingsSection} from "./SettingsNavigation";
import {t, useUi, formatNumber, type UiKey} from './i18n/core';
import { useEffect, useRef, useState } from "react";
import {LocalUiError,uiErrorText,type UiErrorCause} from './i18n/localError';
import FontDownloadPanel from "./FontDownloadPanel";
import AppIconPanel from "./AppIconPanel";
import {useMountedAccess,useProtectedInvoke} from './access';
import {isAndroidApp} from './isAndroidApp';
import {useSerializedPreferenceSave} from "./useSerializedPreferenceSave";
import {useOptionAsMetaSupport} from './useOptionAsMetaSupport';
import {applyPreferenceIntent, nativeLocale, PreferenceStorageError, useNativeLocale} from './i18n/nativeLocale';
import ThemeImportPanel from "./ThemeImportPanel";
import Modal from "./Modal";
import ChordBuilder from "./ChordBuilder";
import {shiftedChordHint} from "./keyboard";
import {navigationKeyAvailable, navigationShortcutDefaults, navigationShortcutKeys, navigationShortcutOff, navigationShortcutSlots, navigationShortcutViews, parseNavigationShortcuts, type NavigationShortcut} from "./navigationShortcuts";
import ToolbarKeysEditor from "./ToolbarKeysEditor";
import GestureBindingField from "./GestureBindingField";
import {setShowActionBar, setShowTopBar, useShowActionBar, useShowTopBar} from "./sideMenuMode";
import {setAgentAutoScroll, useAgentAutoScroll} from "./agentAutoScrollSetting";
import GestureTestPage from "./GestureTestPage";
import {MultiplexerPrefixSetting} from "./MultiplexerShortcuts";
import TerminalEngineChoice from "./TerminalEngineChoice";
import { bodyGestureSlots, defaults, discreteGestureActions, edgeGestureIds, edgeGestureSettings, edgeGestureZone, gestureActions, gestureDirections, gestureModes, levelAwareGestureActions, levelGestureSlots, savePreferences, themes, usePreferences, type GestureAction, type GestureSlot, type Preferences } from "./preferences";
import { providerName, usageProviders, type UsageBarMode } from "./usageAgentProvider";
import { deleteAllFonts, deleteFont, fontFamilyFor, fontErrorCause, fontWarningKey, fontWarningText, importFont, resetFontSelection, selectFont, useDeviceFonts } from "./fonts";

const themeLabels={forest:"themeForest",midnight:"themeMidnight",paper:"themePaper"} as const;
const languageLabels={system:"languageSystem",en:"languageEnglish","pt-BR":"languagePortugueseBrazil",es:"languageSpanish"} as const;
const cursorLabels={bar:"cursorBar",block:"cursorBlock",underline:"cursorUnderline"} as const;
/** Root sections, in the order the settings list shows them; hosts add their own entries to them. */
export const settingsSections=():SettingsSection[]=>[
  {id:"terminal",title:t("settingsSectionTerminal")},
  {id:"input",title:t("settingsSectionInput")},
  {id:"agents",title:t("settingsSectionAgents")},
  {id:"security",title:t("settingsSectionSecurity")},
  {id:"general",title:t("settingsSectionGeneral")},
  {id:"help",title:t("settingsSectionHelp")},
  {id:"reset",footer:t("settingsResetFooter")},
];
type EditablePreference = "fontFamily" | "cjkFallback" | "fontSize" | "scrollback";
const letters = Array.from({length: 26}, (_, i) => String.fromCharCode(65 + i));
const count=(items:readonly unknown[])=>items.length?formatNumber(items.length):undefined;
const usageItemLabels={follow:"preferencesUsageFollow",fixed:"preferencesUsageFixed",hidden:"preferencesUsageHidden"} as const satisfies Record<UsageBarMode,UiKey>;

/** `pages` adds host-owned entries (connections, security, other surfaces) into the shared sections. */
/** `terminalEngine` is the engine line of the session on screen (which engine and why), when there is one. */
export default function PreferencesPanel({pages=[],footer,usageAccounts=[],terminalEngine,initialPage,onSelectedChange}:{pages?:SettingsPage[];footer?:string;usageAccounts?:readonly {id:string;name:string}[];terminalEngine?:string;initialPage?:string;onSelectedChange?:(id:string|undefined)=>void}={}) {
  useUi();
  const preferences = usePreferences();
  const topBar = useShowTopBar();
  const actionBar = useShowActionBar();
  const agentAutoScroll = useAgentAutoScroll();
  const invoke = useProtectedInvoke();
  const optionAsMetaSupport = useOptionAsMetaSupport();
  const locale=useNativeLocale();
  const owner=useMountedAccess();
  const current=()=>owner.mounted.current && owner.access.current();
  const languageBusy=locale.phase!=='ready';
  const fonts = useDeviceFonts();
  const fontOperation=useRef(false);
  const [fontBusy, setFontBusy] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const themeOpener=useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<UiErrorCause>("");
  const [languageError, setLanguageError] = useState<'language'|'settings'|undefined>();
  useEffect(()=>{if(locale.phase==='ready')setLanguageError(undefined);},[locale.phase]);
  const [label, setLabel] = useState("");
  const [text, setText] = useState("");
  const [chordLabel, setChordLabel] = useState("");
  const [inputDrafts, setInputDrafts] = useState<Partial<Record<EditablePreference, {value: string}>>>({});
  const snippetSave = useSerializedPreferenceSave();
  const chordSave = useSerializedPreferenceSave();
  async function fontAction(action: () => Promise<unknown>) {
    if (fontOperation.current || !current()) return;
    fontOperation.current=true;
    setFontBusy(true); setError("");
    try {await action();} catch (error) {if(current())setError(fontErrorCause(error));} finally {fontOperation.current=false;if(current())setFontBusy(false);}
  }
  function update(patch: Partial<Preferences> | ((previous: Preferences) => Partial<Preferences>), saved = () => {}) {
    const success = () => {setError(""); saved(); return true;};
    const failure = () => {setError(new LocalUiError('preferencesSettingsCouldNotBeSavedOnThisDevice')); return false;};
    try {
      const write = savePreferences(previous => ({...previous, ...(typeof patch === "function" ? patch(previous) : patch)}));
      return write ? write.then(success, failure) : success();
    } catch {return failure();}
  }
  function editInput(field: EditablePreference, value: string) {
    const numeric = typeof preferences[field] === "number";
    if (numeric && !value) return;
    const draft = {value};
    setInputDrafts(previous => ({...previous, [field]: draft}));
    update({[field]: numeric ? Number(value) : value}, () => {
      setInputDrafts(previous => previous[field] === draft ? {...previous, [field]: undefined} : previous);
    });
  }
  function removeListEntry(field: "snippets" | "chords", index: number) {
    (field === "snippets" ? snippetSave : chordSave).save(() => update(previous => {
      if (JSON.stringify(previous[field]) !== JSON.stringify(preferences[field])) throw new Error("Preference list changed");
      return {[field]: previous[field].filter((_, entryIndex) => entryIndex !== index)};
    }));
  }
  async function languageAction(action:()=>Promise<void>) {
    try {await action();if(current())setLanguageError(undefined);}
    catch (error) {if(current())setLanguageError(error instanceof PreferenceStorageError?'settings':'language');}
  }
  function binding(slot: GestureSlot, label: string, action: GestureAction, change: (action: GestureAction) => void, allowed: readonly GestureAction[] = discreteGestureActions) {
    return <GestureBindingField key={slot} label={label} action={action} keys={preferences.gestureChords[slot]} allowed={allowed} onAction={change} onKeys={keys => update(previous => ({gestureChords: {...previous.gestureChords, [slot]: keys}}))} />;
  }
  const navigationKeys = navigationShortcutKeys(preferences.gestureChords);
  function changeNavigationShortcut(view: NavigationShortcut, choice: string) {
    update(previous => {
      const {[navigationShortcutSlots[view]]: _previous, ...others} = previous.gestureChords;
      const key = choice === navigationShortcutOff ? undefined : choice || navigationShortcutDefaults[view];
      if (key && !navigationKeyAvailable(key, view, navigationShortcutKeys(previous.gestureChords))) {
        throw new Error("Navigation shortcut is already in use");
      }
      return {gestureChords: {...others, ...(choice ? {[navigationShortcutSlots[view]]: choice} : {})}};
    });
  }
  function changeEdgeGestures(patch: Partial<ReturnType<typeof edgeGestureSettings>>) {
    update(previous => ({edgeGestures: {...edgeGestureSettings(previous), ...patch}}));
  }
  const usageItem=preferences.usageItem ?? "follow";
  const appThemeName=preferences.appTheme==="custom"?preferences.customThemeInfo?.name??t("preferencesCustom"):preferences.appTheme==="forest"?"lazysh":t(themeLabels[preferences.appTheme]);
  const own:SettingsPage[]=[
{id:"appearance",section:"terminal",title:t("preferencesCategoryAppearance"),value:`${appThemeName} · ${t("settingsFontSizeValue",{size:formatNumber(preferences.fontSize)})}`,content:<>

    <h3 className="settings-group-title">{t("settingsGroupApp")}</h3>
    <AppIconPanel />
    <label>{t("preferencesSessionSwitcherLayout")}<select value={preferences.sessionLayout} onChange={e => update({sessionLayout: e.target.value as Preferences["sessionLayout"]})}><option value="list">{t("preferencesList")}</option><option value="cards">{t("preferencesCards")}</option></select></label>
    <label>{t("preferencesDefaultSessionView")}<select value={preferences.defaultSessionView ?? "terminal"} onChange={e => update({defaultSessionView: e.target.value === "agent" ? "agent" : undefined})}><option value="terminal">{t("sessionViewTerminal")}</option><option value="agent">{t("sessionViewAgent")}</option></select></label>
    <label><input type="checkbox" checked={topBar} onChange={e => setShowTopBar(e.target.checked)} />{t("preferencesShowTopBar")}</label>
    <p>{t("preferencesShowTopBarHint")}</p>
    <label><input type="checkbox" checked={actionBar} onChange={e => setShowActionBar(e.target.checked)} />{t("preferencesShowActionBar")}</label>
    <p>{t("preferencesShowActionBarHint")}</p>
    <label><input type="checkbox" checked={agentAutoScroll} onChange={e => setAgentAutoScroll(e.target.checked)} />{t("preferencesAgentAutoScroll")}</label>
    <p>{t("preferencesAgentAutoScrollHint")}</p>
    <button ref={themeOpener} type="button" onClick={()=>setThemeOpen(true)}>{t("preferencesAppTheme")}: {appThemeName}</button>
    {themeOpen && <Modal title={t("preferencesAppTheme")} close={()=>setThemeOpen(false)} step="theme" presentation="sheet" returnFocus={()=>themeOpener.current}>
      {error && <p role="alert">{uiErrorText(error)}</p>}
      <fieldset className="theme-choices"><legend className="sr-only">{t("preferencesAppTheme")}</legend>
        {Object.keys(themes).map(theme => <label key={theme}><input type="radio" name="app-theme" checked={preferences.appTheme===theme} onChange={()=>update({appTheme:theme as Preferences["appTheme"]})}/>{theme === "forest" ? "lazysh" : t(themeLabels[theme as keyof typeof themes])}</label>)}
        {preferences.customThemeInfo && <label><input type="radio" name="app-theme" checked={preferences.appTheme==="custom"} onChange={()=>update({appTheme:"custom"})}/>{preferences.customThemeInfo.name}</label>}
      </fieldset>
    </Modal>}
    <h3 className="settings-group-title">{t("settingsGroupTerminalColors")}</h3>
    <label>{t("preferencesTerminalTheme")}<select value={preferences.theme} onChange={e => update({theme: e.target.value as Preferences["theme"], ...(!preferences.customThemeInfo && e.target.value !== "custom" ? {customTheme: undefined} : {})})}>
      {Object.keys(themes).map(theme => <option key={theme} value={theme}>{t(themeLabels[theme as keyof typeof themes])}</option>)}
      {preferences.customTheme && <option value="custom">{t("preferencesCustom")}</option>}
    </select></label>
    <ThemeImportPanel preferences={preferences} apply={update} />
    <h3 className="settings-group-title">{t("settingsGroupFonts")}</h3>
    <label>{t("preferencesFontSize")}<input type="number" min={10} max={32} value={inputDrafts.fontSize?.value ?? preferences.fontSize} onChange={e => editInput("fontSize", e.target.value)} /></label>
    <label>{t("preferencesFontFamily")}<input maxLength={256} value={inputDrafts.fontFamily?.value ?? preferences.fontFamily} onChange={e => editInput("fontFamily", e.target.value)} /></label>
    <label>{t("preferencesCJKFallbackFamilies")}<input maxLength={256} value={inputDrafts.cjkFallback?.value ?? preferences.cjkFallback} onChange={e => editInput("cjkFallback", e.target.value)} /></label>
    <p>{t("preferencesUseInstalledFontFamiliesOrImportLocalFontFiles")}</p>
    <details><summary>{t("preferencesImportedFonts")}</summary>
      <FontDownloadPanel busy={fontBusy} run={fontAction} />
      {fonts.warnings.map(warning => <p key={fontWarningKey(warning)} role="status">{fontWarningText(warning)}</p>)}
      <label>{t("preferencesImportFontFile")}<input type="file" accept=".ttf,.otf,.woff,.woff2,.ttc" disabled={fontBusy} onChange={event => {const file = event.target.files?.[0]; event.target.value = ""; if (file) void fontAction(() => importFont(file,current));}} /></label>
      <p>{t("preferencesAtMost4Fonts24MiBPerFontAnd")}</p>
      {(["primary", "cjk"] as const).map(role => <label key={role}>{role === "primary" ? t("preferencesImportedTerminalFont") : t("preferencesImportedCJKFallback")}<select disabled={fontBusy} value={fonts.selection[role] ?? ""} onChange={e => void fontAction(() => selectFont(role, e.target.value || undefined))}>
        <option value="">{t("preferencesUseInstalledFallbackFamilies")}</option>
        {fonts.selection[role] && !fonts.fonts.some(font => font.id === fonts.selection[role]) && <option value={fonts.selection[role]}>{t("preferencesMissingFontUsingFallback")}</option>}
        {fonts.fonts.map(font => <option key={font.id} value={font.id}>{font.name}</option>)}
      </select></label>)}
      <p className="font-sample" style={{fontFamily: fontFamilyFor(preferences, fonts), fontSize: preferences.fontSize}}>lazysh 0123456789 · 中文 日本語 한국어</p>
      <ul>{fonts.fonts.map(font => <li key={font.id}><span>{font.name} ({formatNumber(font.size / 1024 / 1024, {minimumFractionDigits:2, maximumFractionDigits:2})}{" "}{t("preferencesMiB")}</span><button disabled={fontBusy} aria-label={t("preferencesDeleteFontValue1", {value1: font.name})} onClick={() => void fontAction(() => deleteFont(font.id))}>{t("preferencesDelete")}</button></li>)}</ul>
      <button disabled={fontBusy} onClick={() => void fontAction(deleteAllFonts)}>{t("preferencesDeleteAllImportedFonts")}</button>
    </details>

</>},
{id:"terminal",section:"terminal",title:t("preferencesCategoryTerminal"),value:`${t(cursorLabels[preferences.cursorStyle])} · ${t("settingsHistoryLinesValue",{value:formatNumber(preferences.scrollback)})}`,content:<>
    {terminalEngine && <p className="terminal-engine-line" role="note">{t("terminalEngineOfSession",{engine:terminalEngine})}</p>}

    <h3 className="settings-group-title">{t("settingsGroupCursorAndHistory")}</h3>
    <fieldset className="cursor-picker"><legend>{t("preferencesCursor")}</legend><div>{(["bar", "block", "underline"] as const).map(value => <label key={value}><input type="radio" name="cursor-style" value={value} checked={preferences.cursorStyle === value} onChange={() => update({cursorStyle: value})} /><span>{t(cursorLabels[value])}</span></label>)}</div></fieldset>
    <label><input type="checkbox" checked={preferences.cursorBlink} onChange={e => update({cursorBlink: e.target.checked})} />{t("preferencesBlinkCursor")}</label>
    <label>{t("preferencesHistoryLines")}<input type="number" min={100} max={20000} step={100} value={inputDrafts.scrollback?.value ?? preferences.scrollback} onChange={e => editInput("scrollback", e.target.value)} /></label>
    <p>{t("preferencesReducingHistoryRemovesOlderLocalLines")}</p>
    <h3 className="settings-group-title">{t("settingsGroupAccessibility")}</h3>
    <label><input type="checkbox" checked={preferences.screenReader} onChange={e => update({screenReader: e.target.checked})} />{t("preferencesScreenReaderAnnouncements")}</label>
    <label><input type="checkbox" checked={preferences.pinchZoom} onChange={e => update({pinchZoom: e.target.checked})} />{t("preferencesPinchWithTwoFingersToResizeTerminalText")}</label>
    <label><input type="checkbox" checked={preferences.autoHideToolbar} onChange={e => update({autoHideToolbar: e.target.checked})} />{t("preferencesAutoHideToolbarInDesktopPointerLayouts")}</label>
    <h3 className="settings-group-title">{t("settingsGroupTerminalEngine")}</h3>
    <TerminalEngineChoice engine={preferences.terminalEngine} screenReader={preferences.screenReader} update={update} />

</>},
{id:"input",section:"input",title:t("preferencesCategoryInput"),content:<>

    <h3 className="settings-group-title">{t("settingsGroupKeyboard")}</h3>
    {(optionAsMetaSupport==='supported'||optionAsMetaSupport==='unknown') && <label><input type="checkbox" checked={preferences.optionAsMeta} onChange={e => update({optionAsMeta: e.target.checked})} />{t("preferencesUseOptionAsMetaOnMacOS")}</label>}
    <label><input type="checkbox" checked={preferences.composerSendEnter} onChange={e => update({composerSendEnter: e.target.checked})} />{t("preferencesComposerSendEnter")}</label>
    {isAndroidApp() && <>
      <label><input type="checkbox" checked={preferences.privateKeyboard === true} aria-describedby="private-keyboard-help" onChange={e => update({privateKeyboard: e.target.checked || undefined})} />{t("preferencesPrivateKeyboard")}</label>
      <p id="private-keyboard-help">{t("preferencesPrivateKeyboardHelp")}</p>
    </>}
    <fieldset className="cursor-picker"><legend>{t("preferencesComposerView")}</legend><div>{(["docked", "floating"] as const).map(value => <label key={value}><input type="radio" name="composer-layout" value={value} checked={(preferences.composerLayout ?? "docked") === value} onChange={() => update({composerLayout: value === "floating" ? "floating" : undefined})} /><span>{t(value === "floating" ? "preferencesComposerFloating" : "preferencesComposerDocked")}</span></label>)}</div></fieldset>
    <p>{t("preferencesComposerViewHelp")}</p>
    <h3 className="settings-group-title">{t("settingsGroupToolbarAndShortcuts")}</h3>
    <label>{t("preferencesTabStrip")}<select value={preferences.tabStrip ?? "auto"} aria-describedby="tab-strip-help" onChange={e => update({tabStrip: e.target.value === "auto" ? undefined : e.target.value as "on" | "off"})}><option value="auto">{t("preferencesTabStripAuto")}</option><option value="on">{t("preferencesTabStripOn")}</option><option value="off">{t("preferencesTabStripOff")}</option></select></label>
    <p id="tab-strip-help">{t("preferencesTabStripHelp")}</p>
    {navigationShortcutViews.map(view => <label key={view}>{t("preferencesNavigationShortcut", {view: t(view === "agents" ? "appAgents" : "navigationWorkspaces")})}<select value={preferences.gestureChords[navigationShortcutSlots[view]] ?? ""} aria-describedby="navigation-shortcut-help" onChange={e => changeNavigationShortcut(view, e.target.value)}>
      <option value="">{t("preferencesNavigationShortcutDefault", {chord: shiftedChordHint(navigationShortcutDefaults[view]).label})}</option>
      <option value={navigationShortcutOff}>{t("preferencesNavigationShortcutOff")}</option>
      {letters.map(letter => <option key={letter} value={letter} disabled={letter !== navigationKeys[view] && !navigationKeyAvailable(letter, view, navigationKeys)}>{shiftedChordHint(letter).label}</option>)}
    </select></label>)}
    <p id="navigation-shortcut-help">{t("preferencesNavigationShortcutHelp")}</p>

</>},
{id:"preferencesTerminalTouchGestures",title:t("preferencesTerminalTouchGestures"),parent:"input",content:<>

      <p>{t("preferencesBindingsAreOptionalSelectionCompositionAndScreenReaderGestures")}</p>
      <h3 className="settings-group-title">{t("edgeGesturesHeading")}</h3>
      <p>{t("edgeGesturesHint")}</p>
      <label>{t("gestureModeLabel")}<select value={edgeGestureSettings(preferences).mode} onChange={e => changeEdgeGestures({mode: e.target.value as typeof gestureModes[number]})}>{gestureModes.map(mode => <option key={mode} value={mode}>{t(({auto: "gestureModeAuto", handles: "gestureModeHandles", edges: "gestureModeEdges", off: "gestureModeOff"} as const)[mode])}</option>)}</select></label>
      <p>{t("gestureModeHint")}</p>
      {edgeGestureIds.map(id => <label key={id}><input type="checkbox" checked={edgeGestureSettings(preferences)[id]} onChange={e => changeEdgeGestures({[id]: e.target.checked})} />{t(({leftMenu: "edgeGestureLeftMenu", bottomMenu: "edgeGestureBottomMenu", viewSwitch: "edgeGestureViewSwitch"} as const)[id])}</label>)}
      <label>{t("edgeGestureZoneWidth", {value: formatNumber(edgeGestureSettings(preferences).zoneWidth)})}<input type="range" min={edgeGestureZone.min} max={edgeGestureZone.max} step={edgeGestureZone.step} value={edgeGestureSettings(preferences).zoneWidth} onChange={e => changeEdgeGestures({zoneWidth: Number(e.target.value)})} /></label>
      <label><input type="checkbox" checked={preferences.dismissKeyboardOnOverscroll} onChange={e=>update({dismissKeyboardOnOverscroll:e.target.checked})} />{t("preferencesDismissKeyboardOnOverscroll")}</label>
      {bodyGestureSlots.map(slot => binding(slot, {tap: t("gestureSingleTap"), doubleTap: t("gestureDoubleTap"), tripleTap: t("gestureTripleTap"), swipeLeft: t("gestureSwipeLeft"), swipeRight: t("gestureSwipeRight")}[slot], preferences.bodyGestures[slot], action => update(previous => ({bodyGestures: {...previous.bodyGestures, [slot]: action}}))))}
      {gestureDirections.map(direction => binding(`two${direction[0].toUpperCase()}${direction.slice(1)}` as GestureSlot, t(({left:"gestureTwoLeft",right:"gestureTwoRight",up:"gestureTwoUp",down:"gestureTwoDown"} as const)[direction]), preferences.gestures[direction], action => update(previous => ({gestures: {...previous.gestures, [direction]: action}})), levelAwareGestureActions))}
      <p>{t("preferencesLevelAwareGestures")}</p>
      {levelGestureSlots.map(slot => binding(slot, t(({pinch:"gesturePinch",pullShallow:"gesturePullShallow",pullDeep:"gesturePullDeep"} as const)[slot]), preferences.bodyGestures[slot], action => update(previous => ({bodyGestures: {...previous.bodyGestures, [slot]: action}})), slot === "pinch" ? gestureActions : levelAwareGestureActions))}
      <p>{t("preferencesAddTheDPadItemUnderToolbarKeysTo")}</p>
      {(["left", "right"] as const).map(corner => binding(corner === "left" ? "cornerLeft" : "cornerRight", t(corner === "left" ? "gestureDpadLeft" : "gestureDpadRight"), preferences.dpadCorners[corner], action => update(previous => ({dpadCorners: {...previous.dpadCorners, [corner]: action}})), ["none", "backspace", "interrupt", "custom"]))}
      <button onClick={() => update(previous => ({bodyGestures: {...defaults.bodyGestures}, gestures: {...defaults.gestures}, gestureChords: parseNavigationShortcuts(previous.gestureChords), dpadCorners: {...defaults.dpadCorners}, pinchZoom: defaults.pinchZoom, dismissKeyboardOnOverscroll: defaults.dismissKeyboardOnOverscroll, edgeGestures: undefined}))}>{t("preferencesResetGestures")}</button>

</>},
{id:"gestureTestTitle",title:t("gestureTestTitle"),parent:"input",content:<GestureTestPage />},
{id:"preferencesToolbarKeysAndOrder",title:t("preferencesToolbarKeysAndOrder"),parent:"input",content:<>

      <ToolbarKeysEditor preferences={preferences} update={update} />

</>},
{id:"preferencesTextSnippets",title:t("preferencesTextSnippets"),parent:"input",value:count(preferences.snippets),content:<>

      <p>{t("preferencesSnippetsPasteLiteralTextIntoTheActiveProgramReview")}</p>
      <ul>{preferences.snippets.map((snippet, index) => <li key={index}><span>{snippet.label}</span><button aria-label={t("preferencesRemoveSnippetValue1", {value1: snippet.label})} disabled={snippetSave.saving} onClick={() => removeListEntry("snippets", index)}>{t("appRemove")}</button></li>)}</ul>
      <label>{t("preferencesSnippetName")}<input maxLength={32} value={label} onChange={e => setLabel(e.target.value)} /></label>
      <label>{t("preferencesSnippetText")}<textarea maxLength={2048} value={text} onChange={e => setText(e.target.value)} /></label>
      <button disabled={snippetSave.saving || !label.trim() || !text} onClick={() => snippetSave.save(() => update(previous => ({snippets: [...previous.snippets, {label: label.trim(), text}]}), () => {setLabel(value => value === label ? "" : value); setText(value => value === text ? "" : value);}))}>{t("preferencesAddSnippet")}</button>

</>},
{id:"preferencesKeyboardChords",title:t("preferencesKeyboardChords"),parent:"input",value:count(preferences.chords),content:<>

      <p>{t("preferencesSendUpTo8StepsCBST")}</p>
      <ul>{preferences.chords.map((chord, index) => <li key={index}><span>{chord.label}: {chord.keys}</span><button aria-label={t("preferencesRemoveChordValue1", {value1: chord.label})} disabled={chordSave.saving} onClick={() => removeListEntry("chords", index)}>{t("appRemove")}</button></li>)}</ul>
      <label>{t("preferencesChordName")}<input maxLength={32} value={chordLabel} onChange={e => setChordLabel(e.target.value)} /></label>
      <ChordBuilder disabled={chordSave.saving || !chordLabel.trim()} clearAfterSave onSave={keys => chordSave.save(() => update(previous => ({chords: [...previous.chords, {label: chordLabel.trim(), keys}]}), () => setChordLabel(value => value === chordLabel ? "" : value)))} />

</>},
{id:"muxPrefix",title:t("muxShortcutPrefix"),parent:"input",content:<>

      <MultiplexerPrefixSetting kind="tmux" />
      <MultiplexerPrefixSetting kind="herdr" />

</>},
{id:"accountUsage",section:"agents",title:t("preferencesCategoryAccountUsage"),value:t(usageItemLabels[usageItem]),content:<>

    <fieldset><legend>{t("preferencesUsageItem")}</legend>{(Object.keys(usageItemLabels) as UsageBarMode[]).map(value => <label key={value}><input type="radio" name="usage-item" value={value} checked={usageItem === value} onChange={() => update({usageItem: value === "follow" ? undefined : value})} />{t(usageItemLabels[value])}</label>)}</fieldset>
    <p>{t("preferencesUsageFollowHelp")}</p>
    <label>{t("preferencesUsageProvider")}<select value={preferences.usageProvider ?? ""} disabled={usageItem === "hidden"} onChange={e => update({usageProvider: e.target.value || undefined})}>
      <option value="">{t("preferencesUsageProviderHost")}</option>
      {usageProviders.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      {[...usageAccounts, ...(preferences.usageProvider ? [{id: preferences.usageProvider, name: providerName(preferences.usageProvider)}] : [])].filter((account, index, all) => !usageProviders.some(([id]) => id === account.id) && all.findIndex(other => other.id === account.id) === index).map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
    </select></label>
    <p>{t("preferencesUsageProviderHelp")}</p>

</>},
...(isAndroidApp() ? [{id:"android-notifications",section:"general",title:t("androidNotificationTitle"),content:<>
    <p>{t("androidNotificationSettingsHelp")}</p>
    <button onClick={() => void invoke('open_notification_settings').catch(() => setError(t("androidNotificationSettingsError")))}>{t("inboxAndroidSettings")}</button>
</>}] : []) as SettingsPage[],
{id:"language",section:"general",title:t("preferencesCategoryLanguage"),value:t(languageLabels[preferences.uiLanguage]),content:<>

    <fieldset className="language-picker" aria-disabled={languageBusy || undefined}>
      <legend>{t('language')}</legend>
      {(Object.entries(languageLabels) as [Preferences['uiLanguage'], typeof languageLabels[keyof typeof languageLabels]][]).map(([value, label]) =>
        <label key={value}><input type="radio" name="ui-language" value={value} checked={preferences.uiLanguage===value} aria-disabled={languageBusy || undefined} onClick={event=>{if(languageBusy)event.preventDefault();}} onKeyDown={event=>{if(languageBusy && ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight',' '].includes(event.key))event.preventDefault();}} onChange={() => {if(!languageBusy)void languageAction(()=>nativeLocale.change(value,current));}}/><span>{t(label)}</span></label>
      )}
    </fieldset>

</>},
{id:"reset",section:"reset",tone:"danger",title:t("preferencesCategoryReset"),content:<>

    <button disabled={languageBusy} onClick={() => {void languageAction(async()=>{
      await applyPreferenceIntent({...defaults,toolbar:[...defaults.toolbar],snippets:[],customTheme:undefined,customThemeInfo:undefined},true,current);
      if(current()) {
        setInputDrafts(previous => Object.fromEntries(
          Object.entries(previous).filter(([name, draft]) => inputDrafts[name as EditablePreference] !== draft)
        ));
        await fontAction(resetFontSelection);
      }
    });}}>{t("preferencesResetPreferences")}</button>
    <p>{t("settingsResetFooter")}</p>

</>},
  ];
  return <section className="preferences-panel" aria-label={t("preferencesTerminalPreferences")}>
    {error && <p role="alert">{uiErrorText(error)}</p>}
    {languageError && <p role="alert">{t(languageError==='settings'?'preferencesSettingsCouldNotBeSavedOnThisDevice':'nativeLocaleSaveFailed')}</p>}
    <SettingsNavigation sections={settingsSections()} footer={footer} pages={[...own,...pages]} initialPage={initialPage} onSelectedChange={onSelectedChange}/>
  </section>;
}
