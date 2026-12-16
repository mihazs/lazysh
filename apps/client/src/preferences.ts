import {readAndroidPreferences, writeAndroidPreferences} from "./androidPreferencesStore";
import {LocalUiError} from './i18n/localError';
import {isUiLanguage, t, type UiLanguage} from './i18n/core';
import {parseNavigationShortcuts, type NavigationShortcutChoices} from './navigationShortcuts';
import { useSyncExternalStore } from "react";
import { lightExtendedAnsi } from "./terminalPalette";
import { xtermOptions } from "./xtermOptions";
import type { TerminalBackendId, TerminalPreferences, TerminalTheme } from "./terminalAdapter";
import { themeColors, themeInfo, importedTheme, type ThemeInfo, type ThemeColors } from "./themeImport";
import type { UsageBarMode } from "./usageAgentProvider";

export const themes = {
  forest: { background: "#101311", foreground: "#d9e0d6", cursor: "#c4eb89", selectionBackground: "#40543a", black: "#1d231f", red: "#f48781", green: "#b9df83", yellow: "#e4ce8b", blue: "#8caee4", magenta: "#c4a1dd", cyan: "#8ccfc1", white: "#d9e0d6", brightBlack: "#788478", brightRed: "#ffb0a6", brightGreen: "#d0f0a6", brightYellow: "#f3e0ac", brightBlue: "#b1caf0", brightMagenta: "#dfc3ef", brightCyan: "#b0e8de", brightWhite: "#f3f5ee" },
  midnight: { background: "#101622", foreground: "#dee6f3", cursor: "#9fc6ff", selectionBackground: "#354763" },
  paper: { background: "#faf8f2", foreground: "#242822", cursor: "#375c29", selectionBackground: "#cbdac0" },
} satisfies Record<string, TerminalTheme>;
export const toolbarKeys = ["esc", "ctrl", "meta", "shift", "altgr", "tab", "c", "d", "enter", "backspace", "paste", "attach", "keyboard", "dpad", "agents", "workspaces", "arrows", "left", "up", "down", "right", "Home", "End", "PageUp", "PageDown", "Insert", "Delete", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12", "|", "/", "\\", "-", "_", "~", "`", "!", "@", "#", "$", "%", "^", "&", "*", "(", ")", "[", "]", "{", "}", "<", ">", "=", "+", ":", ";", "?", ",", ".", "\"", "'"] as const;
export type ToolbarKey = typeof toolbarKeys[number];
export function toolbarKeyLabel(key: ToolbarKey): string {
  return key === "arrows" ? t("terminalArrowsKey") : key === "meta" ? "Alt" : key === "altgr" ? "AltGr" : key === "shift" ? "Shift" : key === "agents" ? t("appAgents") : key === "workspaces" ? t("navigationWorkspaces") : key;
}
/** Toolbar keys that open a navigation view instead of typing. */
export const toolbarNavigationActions = {agents: "openAgents", workspaces: "openWorkspaces"} as const satisfies Partial<Record<ToolbarKey, GestureAction>>;
/** Row separator stored inside `toolbar`. Older clients drop unknown entries, so they read the same keys as one row. */
export const toolbarRowBreak = "row-break";
export type ToolbarEntry = ToolbarKey | typeof toolbarRowBreak;
/** Earlier default toolbars; a stored copy was never customized, so it moves to the current default. */
const legacyToolbars: readonly (readonly string[])[] = [
  ["esc", "ctrl", "tab", "c", "d", "paste", "left", "up", "down", "right"],
  ["esc", "ctrl", "meta", "shift", "tab", "paste", "attach", "left", "up", "down", "right", "c", "d"],
  ["keyboard", "attach", "esc", "tab", "paste", "/", "Home", "up", "End", toolbarRowBreak, "shift", "ctrl", "meta", "c", "d", "left", "down", "right"],
  ["keyboard", "attach", "esc", "tab", "paste", "/", "Home", "up", "End", toolbarRowBreak, "shift", "ctrl", "meta", "c", "d", "enter", "left", "down", "right"],
];
export const maxToolbarRows = 3;
/** Terminal toolbar key height in CSS pixels: below the minimum a key is too small to hit, above the maximum two rows crowd a phone's screen. */
export const toolbarKeyHeights = {min: 28, max: 56, step: 2, default: 32} as const;
/** Rows of the stored toolbar, including empty rows; at most `maxToolbarRows`. */
export function toolbarRows(toolbar: readonly ToolbarEntry[]): ToolbarKey[][] {
  const rows: ToolbarKey[][] = [[]];
  for (const entry of toolbar) {
    if (entry !== toolbarRowBreak) rows[rows.length - 1].push(entry);
    else if (rows.length < maxToolbarRows) rows.push([]);
  }
  return rows;
}
export function toolbarFromRows(rows: readonly (readonly ToolbarKey[])[]): ToolbarEntry[] {
  return rows.slice(0, maxToolbarRows).flatMap((row, index): ToolbarEntry[] => index ? [toolbarRowBreak, ...row] : [...row]);
}
function parseToolbar(value: unknown): ToolbarEntry[] {
  if (!Array.isArray(value)) return [...defaults.toolbar];
  if (legacyToolbars.some(legacy => value.length === legacy.length && value.every((item, index) => item === legacy[index]))) return [...defaults.toolbar];
  const seen = new Set<ToolbarKey>();
  let breaks = 0;
  return value.filter((item): item is ToolbarEntry => {
    if (item === toolbarRowBreak) {
      if (breaks >= maxToolbarRows - 1) return false;
      breaks++;
      return true;
    }
    if (!toolbarKeys.includes(item as ToolbarKey) || seen.has(item as ToolbarKey)) return false;
    seen.add(item as ToolbarKey);
    return true;
  });
}
export const gestureActions = ["none", "auto", "left", "right", "pageUp", "pageDown", "escape", "tab", "find", "compose", "paste", "keyboard", "hideKeyboard", "copy", "backspace", "interrupt", "nextSession", "previousSession", "openAgents", "openWorkspaces", "bottomMenu", "agentView", "nextTab", "previousTab", "nextPane", "previousPane", "zoomPane", "fontSize", "nextZellijTab", "previousZellijTab", "nextZellijPane", "previousZellijPane", "custom"] as const;
/** Actions that need a slot-specific meaning: level-aware defaults and pinch text sizing. */
const slotOnlyActions: readonly GestureAction[] = ["auto", "fontSize"];
/** Actions any discrete gesture, D-pad corner or toolbar long-press can run. */
export const discreteGestureActions = gestureActions.filter(action => !slotOnlyActions.includes(action));
/** Two-finger swipes and header pulls also offer the level-aware default. */
export const levelAwareGestureActions = gestureActions.filter(action => action !== "fontSize");
export const gestureDirections = ["left", "right", "up", "down"] as const;
export const bodyGestureSlots = ["tap", "doubleTap", "tripleTap", "swipeLeft", "swipeRight"] as const;
/** Multiplexer pinch and header pull depths; stored with the body gestures, which older clients ignore. */
export const levelGestureSlots = ["pinch", "pullShallow", "pullDeep"] as const;
export const gestureSlots = [...bodyGestureSlots, "twoLeft", "twoRight", "twoUp", "twoDown", "cornerLeft", "cornerRight", ...levelGestureSlots] as const;
export type GestureSlot = typeof gestureSlots[number];
export type ToolbarAlternate = {action: GestureAction; keys?: string};
/** Modifier keys keep their tap and lock cycle and Arrows is four keys; every other key can carry a long-press action. */
export function toolbarKeyHasAlternate(key: ToolbarKey) { return key !== "ctrl" && key !== "meta" && key !== "shift" && key !== "altgr" && key !== "arrows"; }
export const gestureLabelKeys = {"none":"gestureNoAction","auto":"gestureLevelAware","nextTab":"gestureNextTab","previousTab":"gesturePreviousTab","nextPane":"gestureNextPane","previousPane":"gesturePreviousPane","zoomPane":"gestureZoomPane","fontSize":"gestureFontSize","left":"gestureArrowLeft","right":"gestureArrowRight","pageUp":"gesturePageUp","pageDown":"gesturePageDown","escape":"gestureEscape","tab":"gestureTab","find":"gestureFindInHistory","compose":"gestureComposeText","paste":"gesturePasteClipboard","keyboard":"gestureShowKeyboard","hideKeyboard":"gestureHideKeyboard","copy":"gestureCopySelection","backspace":"gestureBackspace","interrupt":"gestureInterruptCtrlC","nextSession":"gestureNextLazyshSession","previousSession":"gesturePreviousLazyshSession","openAgents":"gestureOpenAgents","openWorkspaces":"gestureOpenWorkspaces","bottomMenu":"gestureBottomMenu","agentView":"gestureAgentView","nextZellijTab":"gestureNextZellijTab","previousZellijTab":"gesturePreviousZellijTab","nextZellijPane":"gestureNextZellijPane","previousZellijPane":"gesturePreviousZellijPane","custom":"gestureCustomKeyChord"} as const satisfies Record<GestureAction, import('./i18n/core').UiKey>;
export type GestureAction = typeof gestureActions[number];
export const edgeGestureIds = ["leftMenu", "bottomMenu", "viewSwitch"] as const;
export type EdgeGestureId = typeof edgeGestureIds[number];
/** How deep a swipe's starting band reaches, in dp: from the screen edge, or from just past the system's own gesture zone on gesture navigation. */
export const edgeGestureZone = {min: 16, max: 96, step: 2, default: 40} as const;
/** How the gestures start: `auto` uses bands inside Android's system zones and true edge swipes elsewhere. */
export const gestureModes = ["auto", "handles", "edges", "off"] as const;
export type GestureModePreference = typeof gestureModes[number];
export type EdgeGestureSettings = Record<EdgeGestureId, boolean> & {zoneWidth: number; mode: GestureModePreference};
/** Accept the retired `showLines` field from older settings while keeping the other preferences. */
export type StoredEdgeGestures = Omit<EdgeGestureSettings, "mode"> & {mode?: GestureModePreference; showLines?: boolean};
const edgeGestureDefaults: EdgeGestureSettings = {leftMenu: true, bottomMenu: true, viewSwitch: true, zoneWidth: edgeGestureZone.default, mode: "auto"};
/** The saved edge gesture settings with the defaults filled in. */
export function edgeGestureSettings(p: Pick<Preferences, "edgeGestures">): EdgeGestureSettings { return {...edgeGestureDefaults, ...p.edgeGestures}; }
function parseEdgeGestures(value: unknown): StoredEdgeGestures | undefined {
  const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const zone = source.zoneWidth;
  const parsed: EdgeGestureSettings = {
    ...Object.fromEntries(edgeGestureIds.map(id => [id, source[id] !== false])) as Record<EdgeGestureId, boolean>,
    zoneWidth: typeof zone === "number" && Number.isInteger(zone) && zone >= edgeGestureZone.min && zone <= edgeGestureZone.max ? zone : edgeGestureZone.default,
    mode: gestureModes.find(mode => mode === source.mode) ?? edgeGestureDefaults.mode,
  };
  return (Object.keys(parsed) as (keyof EdgeGestureSettings)[]).every(name => parsed[name] === edgeGestureDefaults[name]) ? undefined : parsed;
}
export type Preferences = {
  version: 1;
  theme: keyof typeof themes | "custom";
  appTheme: keyof typeof themes | "custom";
  customThemeInfo?: ThemeInfo;
  uiLanguage: UiLanguage;
  sessionLayout: "list" | "cards";
  /** The view a connected session opens in when it has no choice of its own; absent means Terminal. Omitted at the default so older sync peers accept the snapshot. */
  defaultSessionView?: "agent";
  customTheme?: ThemeColors;
  fontSize: number;
  fontFamily: string;
  cjkFallback: string;
  cursorStyle: "bar" | "block" | "underline";
  cursorBlink: boolean;
  scrollback: number;
  optionAsMeta: boolean;
  screenReader: boolean;
  /** Keys in order, with `toolbarRowBreak` separating up to `maxToolbarRows` rows. */
  toolbar: ToolbarEntry[];
  snippets: { label: string; text: string }[];
  chords: { label: string; keys: string }[];
  pinchZoom: boolean;
  gestures: Record<typeof gestureDirections[number], GestureAction>;
  bodyGestures: Record<typeof bodyGestureSlots[number] | typeof levelGestureSlots[number], GestureAction>;
  /** Custom chords per gesture slot; also holds the changed Agents and Workspaces keyboard chords, which clients that predate them ignore. */
  gestureChords: Partial<Record<GestureSlot, string>> & NavigationShortcutChoices;
  /** Long-press actions per toolbar key; omitted when empty so older sync peers accept the snapshot. */
  toolbarAlternates?: Partial<Record<ToolbarKey, ToolbarAlternate>>;
  /** Toolbar key height in CSS pixels; omitted at the default so older sync peers accept the snapshot. */
  toolbarKeyHeight?: number;
  /** Edge-swipe gestures and their zone width in dp; synced, and omitted at the defaults so older sync peers accept the snapshot. */
  edgeGestures?: StoredEdgeGestures;
  /** Android only: ask the soft keyboard to act as a plain key source in the terminal (private mode); omitted when off, and kept on this device. */
  privateKeyboard?: boolean;
  /** The key rows were hidden or shown on purpose on this device; omitted until then so the automatic desktop behaviour still applies. */
  toolbarHidden?: boolean;
  /** How the terminal composer shows: the default full-height sheet, or a movable panel that leaves the terminal as it is. Device-local, like the toolbar key height. */
  composerLayout?: "floating";
  /** The multiplexer tab strip on this device: omitted for Auto (phones, when the session has more than one tab), else forced on or off. */
  tabStrip?: "on" | "off";
  /** The terminal engine new sessions ask for on this device (an open session keeps its engine); omitted for Auto, so the registry picks and records why. Device-local, like the tab strip. */
  terminalEngine?: TerminalBackendId;
  dpadCorners: {left: GestureAction; right: GestureAction};
  autoHideToolbar: boolean;
  /** The composer's primary action submits the pasted draft with a separate Enter. */
  composerSendEnter: boolean;
  dismissKeyboardOnOverscroll: boolean;
  /** What the status bar's usage item shows; absent means it follows the agent in the current pane. Omitted at the default so older sync peers accept the snapshot. */
  usageItem?: UsageBarMode;
  /** Report entry id of the account shown when the item is fixed, or when no agent is detected; absent means the host's default account. */
  usageProvider?: string;
};
export const defaults: Preferences = {
  version: 1, uiLanguage: "system", theme: "forest", appTheme: "forest", sessionLayout: "list", fontSize: 14,
  fontFamily: "'SFMono-Regular', Consolas, 'Liberation Mono', monospace",
  cjkFallback: "'Noto Sans Mono CJK SC', 'PingFang SC', 'Microsoft YaHei', monospace",
  cursorStyle: "bar", cursorBlink: true, scrollback: 5000,
  optionAsMeta: false, screenReader: false, dismissKeyboardOnOverscroll: false,
  // Two full rows of nine: the Arrows component draws an inverted T, Up between Home and End with Left, Down and Right under them. Find, Copy and the saved snippets are on the pages after the keys.
  toolbar: ["keyboard", "attach", "esc", "tab", "paste", "/", "Home", "arrows", "End", toolbarRowBreak, "shift", "ctrl", "meta", "c", "d", "enter"], snippets: [],
  chords: [], pinchZoom: true, gestures: {left: "auto", right: "auto", up: "auto", down: "auto"}, autoHideToolbar: false, composerSendEnter: true,
  bodyGestures: {tap: "none", doubleTap: "none", tripleTap: "none", swipeLeft: "none", swipeRight: "none", pinch: "auto", pullShallow: "auto", pullDeep: "auto"}, gestureChords: {}, dpadCorners: {left: "interrupt", right: "backspace"},
};
const key = "lazysh.preferences.v1";
const event = "lazysh-preferences";

export const parseTheme = themeColors;

export function parsePreferences(value: unknown): Preferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...defaults };
  const p = value as Record<string, unknown>;
  if (p.version !== 1) return { ...defaults };
  const number = (name: string, min: number, max: number, fallback: number) => typeof p[name] === "number" && Number.isInteger(p[name]) && p[name] >= min && p[name] <= max ? p[name] as number : fallback;
  let customTheme: ThemeColors | undefined;
  let customThemeInfo: ThemeInfo | undefined;
  const gestureChords: Preferences["gestureChords"] = {};
  if (p.gestureChords && typeof p.gestureChords === "object") {
    Object.assign(gestureChords, parseNavigationShortcuts(p.gestureChords as Record<string, unknown>));
    for (const slot of gestureSlots) {
      const keys = (p.gestureChords as Record<string, unknown>)[slot];
      try {if (typeof keys === "string") {parseChord(keys); gestureChords[slot] = keys;}} catch { /* Invalid imported chords never become gesture input. */ }
    }
  }
  const action = (source: unknown, slot: string, fallback: GestureAction, allowed: readonly GestureAction[] = discreteGestureActions): GestureAction => {
    const value = source && typeof source === "object" ? (source as Record<string, unknown>)[slot] : undefined;
    return allowed.includes(value as GestureAction) ? value as GestureAction : fallback;
  };
  const toolbarAlternates: Partial<Record<ToolbarKey, ToolbarAlternate>> = {};
  if (p.toolbarAlternates && typeof p.toolbarAlternates === "object" && !Array.isArray(p.toolbarAlternates)) {
    for (const [name, value] of Object.entries(p.toolbarAlternates as Record<string, unknown>)) {
      const key = name as ToolbarKey;
      if (!toolbarKeys.includes(key) || !toolbarKeyHasAlternate(key)) continue;
      const alternate = action(value, "action", "none");
      const keys = alternate === "custom" ? (value as Record<string, unknown>).keys : undefined;
      if (alternate === "none") continue;
      toolbarAlternates[key] = {action: alternate};
      // Like a gesture slot, a custom action keeps waiting for a valid saved chord.
      try {if (typeof keys === "string") {parseChord(keys); toolbarAlternates[key] = {action: alternate, keys};}} catch { /* Invalid imported chords never become toolbar input. */ }
    }
  }
  try { if (p.customTheme) customTheme = parseTheme(p.customTheme); } catch { /* Invalid stored themes fall back to a bundled theme. */ }
  try { if (customTheme && p.customThemeInfo) {customThemeInfo = themeInfo(p.customThemeInfo); customTheme = importedTheme({v:1,...customThemeInfo,colors:customTheme}).colors;} } catch {customThemeInfo = undefined;}
  const edgeGestures = parseEdgeGestures(p.edgeGestures);
  const usageItem = p.usageItem === "fixed" || p.usageItem === "hidden" ? p.usageItem : undefined;
  const usageProvider = typeof p.usageProvider === "string" && p.usageProvider.length >= 1 && p.usageProvider.length <= 160 && !/[\x00-\x1f\x7f]/.test(p.usageProvider) ? p.usageProvider : undefined;
  const toolbarKeyHeight = number("toolbarKeyHeight", toolbarKeyHeights.min, toolbarKeyHeights.max, toolbarKeyHeights.default);
  return {
    version: 1,
    uiLanguage: isUiLanguage(p.uiLanguage) ? p.uiLanguage : "system",
    sessionLayout: p.sessionLayout === "cards" ? "cards" : "list",
    theme: customTheme && (p.customThemeInfo === undefined || p.theme === "custom") ? "custom" : typeof p.theme === "string" && Object.hasOwn(themes, p.theme) ? p.theme as Preferences["theme"] : defaults.theme,
    appTheme: p.appTheme === "custom" && customTheme && customThemeInfo ? "custom" : typeof p.appTheme === "string" && Object.hasOwn(themes, p.appTheme) ? p.appTheme as Preferences["appTheme"] : defaults.appTheme,
    ...(customTheme ? { customTheme } : {}),
    ...(customThemeInfo ? { customThemeInfo } : {}),
    fontSize: number("fontSize", 10, 32, defaults.fontSize),
    fontFamily: typeof p.fontFamily === "string" && p.fontFamily.length > 0 && p.fontFamily.length <= 256 && !/[;{}\x00-\x1f]/.test(p.fontFamily) ? p.fontFamily : defaults.fontFamily,
    cjkFallback: typeof p.cjkFallback === "string" && p.cjkFallback.length > 0 && p.cjkFallback.length <= 256 && !/[;{}\x00-\x1f]/.test(p.cjkFallback) ? p.cjkFallback : defaults.cjkFallback,
    cursorStyle: p.cursorStyle === "bar" || p.cursorStyle === "block" || p.cursorStyle === "underline" ? p.cursorStyle : defaults.cursorStyle,
    cursorBlink: typeof p.cursorBlink === "boolean" ? p.cursorBlink : defaults.cursorBlink,
    scrollback: number("scrollback", 100, 20000, defaults.scrollback),
    optionAsMeta: p.optionAsMeta === true,
    screenReader: p.screenReader === true,
    autoHideToolbar: p.autoHideToolbar === true,
    composerSendEnter: p.composerSendEnter !== false,
    dismissKeyboardOnOverscroll: p.dismissKeyboardOnOverscroll === true,
    pinchZoom: p.pinchZoom !== false,
    bodyGestures: Object.fromEntries([
      ...bodyGestureSlots.map(slot => [slot, action(p.bodyGestures, slot, defaults.bodyGestures[slot])]),
      ...levelGestureSlots.map(slot => [slot, action(p.bodyGestures, slot, defaults.bodyGestures[slot], slot === "pinch" ? gestureActions : levelAwareGestureActions)]),
    ]) as Preferences["bodyGestures"],
    gestureChords,
    ...(Object.keys(toolbarAlternates).length ? {toolbarAlternates} : {}),
    ...(toolbarKeyHeight !== toolbarKeyHeights.default ? {toolbarKeyHeight} : {}),
    ...(edgeGestures ? {edgeGestures} : {}),
    ...(p.privateKeyboard === true ? {privateKeyboard: true} : {}),
    ...(typeof p.toolbarHidden === "boolean" ? {toolbarHidden: p.toolbarHidden} : {}),
    ...(p.defaultSessionView === "agent" ? {defaultSessionView: "agent" as const} : {}),
    ...(usageItem ? {usageItem} : {}),
    ...(usageProvider ? {usageProvider} : {}),
    ...(p.composerLayout === "floating" ? {composerLayout: "floating" as const} : {}),
    ...(p.tabStrip === "on" || p.tabStrip === "off" ? {tabStrip: p.tabStrip} : {}),
    ...(p.terminalEngine === "native" || p.terminalEngine === "xterm" ? {terminalEngine: p.terminalEngine} : {}),
    dpadCorners: {left: action(p.dpadCorners, "left", "interrupt"), right: action(p.dpadCorners, "right", "backspace")},
    gestures: Object.fromEntries(gestureDirections.map(direction => [direction, action(p.gestures, direction, defaults.gestures[direction], levelAwareGestureActions)])) as Preferences["gestures"],
    chords: Array.isArray(p.chords) ? p.chords.filter((chord): chord is {label: string; keys: string} => {
      if (!chord || typeof chord !== "object" || typeof chord.label !== "string" || chord.label.length < 1 || chord.label.length > 32 || typeof chord.keys !== "string") return false;
      try { parseChord(chord.keys); return true; } catch { return false; }
    }).map(({label, keys}) => ({label, keys})) : [],
    toolbar: parseToolbar(p.toolbar),
    snippets: Array.isArray(p.snippets) ? p.snippets.filter((s): s is {label: string; text: string} => !!s && typeof s === "object" && typeof s.label === "string" && s.label.length > 0 && s.label.length <= 32 && typeof s.text === "string" && s.text.length > 0 && s.text.length <= 2048 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s.text)).map(({label, text}) => ({label, text})) : [],
  };
}
/** Settings that describe this device's screen stay on it: sync neither uploads them nor lets a download replace them. */
export function syncablePreferences(value: Preferences): Omit<Preferences, "toolbarKeyHeight" | "privateKeyboard" | "toolbarHidden" | "composerLayout" | "tabStrip" | "terminalEngine"> {
  const {toolbarKeyHeight: _height, privateKeyboard: _keyboard, toolbarHidden: _hidden, composerLayout: _layout, tabStrip: _strip, terminalEngine: _engine, ...shared} = value;
  return shared;
}
export function keepDevicePreferences(imported: unknown, local: Preferences): unknown {
  return imported && typeof imported === "object" && !Array.isArray(imported) ? {...imported, toolbarKeyHeight: local.toolbarKeyHeight, privateKeyboard: local.privateKeyboard, toolbarHidden: local.toolbarHidden, composerLayout: local.composerLayout, tabStrip: local.tabStrip, terminalEngine: local.terminalEngine} : imported;
}
let cached: Preferences | undefined;
let nativeUiLanguage: UiLanguage | undefined;
let androidStorage = false;
let androidRead: Promise<void> | undefined;
let writes = Promise.resolve();

/** Migrate the existing web preference on the first write. Render only after loading an already committed Android snapshot. */
export function prepareAndroidPreferences(): Promise<void> {
  androidStorage = true;
  androidRead ??= readAndroidPreferences().then(value => {
    if (value !== undefined) publishPreferences(parsePreferences(value), true);
  }).catch(error => {
    androidRead = undefined;
    throw error;
  });
  return androidRead;
}
export function getPreferences(): Preferences {
  if (!cached) {
    try { cached = parsePreferences(JSON.parse(localStorage.getItem(key) ?? "null")); }
    catch { cached = { ...defaults }; }
  }
  if (nativeUiLanguage && cached.uiLanguage!==nativeUiLanguage) cached={...cached,uiLanguage:nativeUiLanguage};
  return cached;
}
function publishPreferences(value: Preferences, durable = false) {
  if (nativeUiLanguage) value.uiLanguage = nativeUiLanguage;
  try {localStorage.setItem(key, JSON.stringify(value));}
  catch (error) {if (!durable) throw error;}
  cached = value;
  window.dispatchEvent(new Event(event));
}

export function savePreferences(value: Preferences | ((previous: Preferences) => Preferences), current: () => boolean = () => true): void | Promise<void> {
  const next = () => {
    if (!current()) throw new Error('Preference write cancelled');
    return parsePreferences(typeof value === "function" ? value(getPreferences()) : value);
  };
  if (!androidStorage) {
    publishPreferences(next());
    return;
  }
  const task = writes.then(async () => {
    await prepareAndroidPreferences();
    const preferences = next();
    await writeAndroidPreferences(preferences);
    publishPreferences(preferences, true);
  });
  writes = task.catch(() => {});
  return task;
}

/** Only a successful native getter/setter may establish the cosmetic language mirror. */
export function mirrorNativeUiLanguage(choice: UiLanguage) {
  nativeUiLanguage = choice;
  const value = {...getPreferences(), uiLanguage: choice};
  publishPreferences(value, true);
}
export function afterPreferenceSave(result: boolean | Promise<boolean>, saved: () => void) {
  if (result === true) saved();
  else if (result !== false) void result.then(ok => {if (ok) saved();});
}

function subscribe(listener: () => void) {
  const stored = (e: StorageEvent) => {
    if (e.key !== key && e.key !== null) return;
    cached = undefined;
    // On Android a storage event is an in-app edit of LocalStorage (the instrumentation seeds settings this way); keep the durable copy in step so a restart does not restore an older snapshot over it.
    if (androidStorage) {
      const edited = getPreferences();
      writes = writes.then(() => writeAndroidPreferences(edited)).catch(() => {});
    }
    listener();
  };
  window.addEventListener(event, listener);
  window.addEventListener("storage", stored);
  return () => { window.removeEventListener(event, listener); window.removeEventListener("storage", stored); };
}
export function usePreferences() { return useSyncExternalStore(subscribe, getPreferences, () => defaults); }
/** Backend-neutral terminal preferences for the stored preferences. */
export function terminalPreferences(p: Preferences, fontFamily = `${p.fontFamily}, ${p.cjkFallback}`): TerminalPreferences {
  const colors: ThemeColors | undefined = p.theme === 'custom' ? p.customTheme : themes[p.theme];
  const {bold, ...theme} = colors ?? {};
  const light = p.theme === 'paper' || (p.theme === 'custom' && p.customThemeInfo?.mode === 'light');
  // Bundled and pre-metadata palettes retain their existing bright-bold default.
  const legacy = p.theme !== 'custom' || !p.customThemeInfo;
  const boldColor = terminalBoldColor(p);
  return { fontSize: p.fontSize, fontFamily, cursorStyle: p.cursorStyle, cursorBlink: p.cursorBlink, scrollbackLines: p.scrollback, optionAsMeta: p.optionAsMeta, screenReader: p.screenReader, brightBold: bold !== undefined || legacy, ...(boldColor ? {boldColor} : {}), theme: {...theme, ...(light ? {extendedAnsi: lightExtendedAnsi()} : {})} };
}
export function terminalOptions(p: Preferences, fontFamily?: string) {
  return xtermOptions(terminalPreferences(p, fontFamily));
}
export function terminalBoldColor(p: Preferences): string | undefined {
  const bold = p.theme === 'custom' ? p.customTheme?.bold : undefined;
  return bold?.startsWith('#') ? bold : undefined;
}

export function decodeClipboardRequest(data: string): string | undefined {
  const separator = data.indexOf(";");
  if (separator < 0 || !/^[cs]*$/.test(data.slice(0, separator))) return;
  const encoded = data.slice(separator + 1);
  // Clipboard queries are never answered; only bounded writes can be offered for consent.
  if (encoded === "?" || encoded.length > 87384 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return;
  try {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    if (bytes.length > 65536) return;
    return new TextDecoder("utf-8", {fatal: true}).decode(bytes);
  } catch { return; }
}

export function parseChord(source: string): string { return parseChordSteps(source).join(""); }

export function parseChordSteps(source: string): string[] {
  if (!source.trim() || source.length > 128) throw new LocalUiError('validationEnterUpTo8KeyStepsForExampleCtrl');
  if (source.startsWith("text:")) {
    const text = source.slice(5);
    if (!text || /[\x00-\x1f\x7f]/.test(text)) throw new LocalUiError('validationLiteralShortcutsNeedPrintableTextAddAnEnterKey');
    return [text];
  }
  if (/^\s*,|,\s*$|,\s*,/.test(source)) throw new LocalUiError('validationEveryChordStepNeedsAKeyUseTextFor');
  const steps = source.trim().split(/[\s,]+/);
  if (steps.length > 8) throw new LocalUiError('validationAChordCanContainAtMost8Steps');
  return steps.map(step => {
    let remainder = step;
    const modifiers: string[] = [];
    for (;;) {
      const prefix = /^(Ctrl|Control|Alt|Opt|Option|Shift|C|M|S)[+-]/i.exec(remainder);
      if (!prefix) break;
      modifiers.push(/^(c|ctrl|control)$/i.test(prefix[1]) ? "ctrl" : /^(s|shift)$/i.test(prefix[1]) ? "shift" : "alt");
      remainder = remainder.slice(prefix[0].length);
    }
    const aliases: Record<string, string> = {Esc: "Escape", BSpace: "Backspace", dash: "-", plus: "+", comma: ","};
    const key = Object.hasOwn(aliases, remainder) ? aliases[remainder] : remainder;
    if (new Set(modifiers).size !== modifiers.length || modifiers.some(modifier => !["ctrl", "alt", "shift"].includes(modifier))) throw new LocalUiError('validationInvalidModifiersInValue1', step);
    const ctrl = modifiers.includes("ctrl"), alt = modifiers.includes("alt"), shift = modifiers.includes("shift");
    const modifier = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0);
    const arrows: Record<string, string> = {Left: "D", Right: "C", Up: "A", Down: "B", Home: "H", End: "F"};
    if (Object.hasOwn(arrows, key)) return modifier === 1 ? `\x1b[${arrows[key]}` : `\x1b[1;${modifier}${arrows[key]}`;
    const tilde: Record<string, number> = {Insert: 2, Delete: 3, PageUp: 5, PageDown: 6, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24};
    if (Object.hasOwn(tilde, key)) return `\x1b[${tilde[key]}${modifier === 1 ? "" : `;${modifier}`}~`;
    if (/^F[1-4]$/.test(key)) {
      const code = "PQRS"[Number(key.slice(1)) - 1];
      return modifier === 1 ? `\x1bO${code}` : `\x1b[1;${modifier}${code}`;
    }
    const named: Record<string, string> = {Enter: "\r", Escape: "\x1b", Tab: "\t", Backspace: "\x7f", Space: " "};
    const isNamed = Object.hasOwn(named, key);
    let value = isNamed ? named[key] : key;
    if (!isNamed && (key.length !== 1 || !/^[!-~]$/.test(key))) throw new LocalUiError('validationUnknownKeyValue1', key);
    if (shift && key === "Enter" && !ctrl && !alt) return "\x1b[13;2u";
    if (shift && key === "Tab") return alt ? "\x1b\x1b[Z" : "\x1b[Z";
    if (shift && /^[a-z]$/i.test(value)) value = value.toUpperCase();
    else if (shift && !isNamed) throw new LocalUiError('validationUseTheResultingCharacterInsteadOfShiftValue1', key);
    if (ctrl) {
      if (key === "Backspace") value = "\b";
      else if (key === "-") value = "\x1f";
      else if (value === " " || value === "@") value = "\x00";
      else if (/^[a-z\[\\\]\^_]$/i.test(value)) value = String.fromCharCode(value.toUpperCase().charCodeAt(0) & 31);
      else if (value === "?") value = "\x7f";
      else if (!isNamed) throw new LocalUiError('validationCtrlIsUnsupportedForValue1', key);
    }
    return alt ? `\x1b${value}` : value;
  });
}
