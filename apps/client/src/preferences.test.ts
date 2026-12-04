// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { defaults, decodeClipboardRequest, edgeGestureSettings, keepDevicePreferences, parseChord, parseChordSteps, parsePreferences, parseTheme, syncablePreferences, terminalOptions, toolbarFromRows, toolbarKeyHeights, toolbarKeys, toolbarRowBreak, toolbarRows } from "./preferences";

describe("terminal preferences trust boundary", () => {
  it('keeps past-bottom keyboard dismissal opt-in for old, invalid and stored settings',()=>{
    for(const value of [undefined,null,false,1,'true',{}])expect(parsePreferences({...defaults,dismissKeyboardOnOverscroll:value}).dismissKeyboardOnOverscroll).toBe(false);
    expect(defaults.dismissKeyboardOnOverscroll).toBe(false);
    expect(parsePreferences(JSON.parse(JSON.stringify({...defaults,dismissKeyboardOnOverscroll:true}))).dismissKeyboardOnOverscroll).toBe(true);
  });
  it('follows the current agent by default and for every setting stored before the usage item had a choice',()=>{
    expect(defaults.usageItem).toBeUndefined();expect(defaults.usageProvider).toBeUndefined();
    // A pre-existing stored snapshot has neither key: it reads as "follow", the same as a fresh install.
    const {usageItem:_item,usageProvider:_provider,...stored}=JSON.parse(JSON.stringify({...defaults,fontSize:18}));
    const parsed=parsePreferences(stored);
    expect(parsed.usageItem).toBeUndefined();expect(parsed.usageProvider).toBeUndefined();expect(parsed.fontSize).toBe(18);
  });
  it('keeps only known usage item modes and a bounded provider id',()=>{
    for(const mode of ['fixed','hidden'] as const)expect(parsePreferences({...defaults,usageItem:mode}).usageItem).toBe(mode);
    for(const value of ['follow','always',true,1,null,{}])expect(parsePreferences({...defaults,usageItem:value}).usageItem).toBeUndefined();
    expect(parsePreferences({...defaults,usageItem:'fixed',usageProvider:'openai'}).usageProvider).toBe('openai');
    expect(parsePreferences({...defaults,usageProvider:'custom:acme'}).usageProvider).toBe('custom:acme');
    for(const value of ['',7,null,'x'.repeat(161),'a\nb'])expect(parsePreferences({...defaults,usageProvider:value}).usageProvider).toBeUndefined();
    expect(syncablePreferences(parsePreferences({...defaults,usageItem:'hidden',usageProvider:'kimi'}))).toMatchObject({usageItem:'hidden',usageProvider:'kimi'});
  });
  it('opens sessions in Terminal unless Agent is chosen, and leaves the default out of the synced snapshot',()=>{
    expect(defaults.defaultSessionView).toBeUndefined();
    for(const value of ['terminal','both','Agent',true,1,null,{}])expect(parsePreferences({...defaults,defaultSessionView:value}).defaultSessionView).toBeUndefined();
    const chosen=parsePreferences(JSON.parse(JSON.stringify({...defaults,defaultSessionView:'agent'})));
    expect(chosen.defaultSessionView).toBe('agent');
    expect(syncablePreferences(chosen).defaultSessionView).toBe('agent');
    expect(Object.hasOwn(JSON.parse(JSON.stringify(syncablePreferences(parsePreferences(defaults)))),'defaultSessionView')).toBe(false);
  });
  it('stores a changed Agents or Workspaces keyboard chord among the gesture chords, where clients without it import the same settings and keep the defaults',()=>{
    expect(defaults.gestureChords).toEqual({});
    const saved=parsePreferences(JSON.parse(JSON.stringify({...defaults,fontSize:18,gestureChords:{twoUp:'C-b',navigationAgents:'b',navigationWorkspaces:'off'}})));
    expect(saved.gestureChords).toEqual({navigationAgents:'B',navigationWorkspaces:'off',twoUp:'C-b'});
    expect(syncablePreferences(saved).gestureChords).toEqual(saved.gestureChords);
    // The snapshot adds no top-level field, so a client that predates rebinding accepts it and reads only its gesture slots.
    expect(Object.keys(syncablePreferences(saved)).sort()).toEqual(Object.keys(syncablePreferences(defaults)).sort());
    expect(parsePreferences({...defaults,gestureChords:{navigationAgents:'A',navigationWorkspaces:'W'}}).gestureChords).toEqual({});
    for(const gestureChords of [{navigationAgents:'P'},{navigationAgents:'Y'},{navigationWorkspaces:'F'},{navigationAgents:'1'},{navigationAgents:7},{navigationAgents:'B',navigationWorkspaces:'B'},{navigationAgents:'W'}])
      expect(parsePreferences({...defaults,gestureChords}).gestureChords,JSON.stringify(gestureChords)).toEqual({});
  });
  it('preserves Shift+Enter as a modified key instead of ordinary submission',()=>{
    expect(parseChord('Shift+Enter')).toBe('\x1b[13;2u');
    expect(parseChord('S-Enter')).toBe('\x1b[13;2u');
    expect(parseChord('Enter')).toBe('\r');
    expect(parseChord('Ctrl+Enter')).toBe('\r');
    expect(parseChord('Alt+Enter')).toBe('\x1b\r');
    expect(parseChord('Ctrl+Shift+Enter')).toBe('\r');
  });
  it('preserves keystroke boundaries and treats literal Unicode/spaces as one step',()=>{
    expect(parseChordSteps('C-b, S-t')).toEqual(['\x02','T']);
    expect(parseChordSteps('F12, M-h Enter')).toEqual(['\x1b[24~','\x1bh','\r']);
    expect(parseChordSteps('text: 你好,, 😀 ')).toEqual([' 你好,, 😀 ']);
    expect(parseChord('F12, M-h Enter')).toBe(parseChordSteps('F12, M-h Enter').join(''));
  });
  it('round-trips explicit Zellij gesture actions and defaults new two-finger, pinch and pull slots to level-aware actions', () => {
    const prefs=parsePreferences(JSON.parse(JSON.stringify({...defaults,
      bodyGestures:{...defaults.bodyGestures,swipeLeft:'nextZellijTab',swipeRight:'previousZellijTab'},
      gestures:{...defaults.gestures,left:'nextZellijPane',right:'previousZellijPane'},
    })));
    expect(prefs.bodyGestures.swipeLeft).toBe('nextZellijTab');
    expect(prefs.bodyGestures.swipeRight).toBe('previousZellijTab');
    expect(prefs.gestures.left).toBe('nextZellijPane');
    expect(prefs.gestures.right).toBe('previousZellijPane');
    expect(parsePreferences({version:1}).gestures).toEqual({left:'auto',right:'auto',up:'auto',down:'auto'});
    expect(parsePreferences({version:1}).bodyGestures).toEqual({tap:'none',doubleTap:'none',tripleTap:'none',swipeLeft:'none',swipeRight:'none',pinch:'auto',pullShallow:'auto',pullDeep:'auto'});
    // Explicit choices stored by earlier versions are kept, including "none".
    expect(parsePreferences({version:1,gestures:{left:'none',right:'none',up:'none',down:'none'}}).gestures).toEqual({left:'none',right:'none',up:'none',down:'none'});
  });
  it('uses the extended light palette only for Paper or explicit light metadata', () => {
    const colors = {background:'#ffffff',foreground:'#111111',red:'#123456',brightRed:'#abcdef'};
    const legacy = parsePreferences({...defaults, customTheme:colors});
    const light = parsePreferences({...legacy, customThemeInfo:{name:'Light',mode:'light'}});
    const dark = parsePreferences({...light, customThemeInfo:{name:'Dark',mode:'dark'}});
    for (const p of [light, {...defaults,theme:'paper' as const}]) expect(terminalOptions(p).theme?.extendedAnsi).toHaveLength(240);
    for (const p of [defaults,legacy,dark]) expect(terminalOptions(p).theme?.extendedAnsi).toBeUndefined();
    expect(terminalOptions(light).theme).toMatchObject(colors);
    expect(terminalOptions(light).theme?.extendedAnsi).not.toBe(terminalOptions(light).theme?.extendedAnsi);
  });
  it("preserves the list default for old or invalid stored layouts", () => {
    for (const sessionLayout of [undefined, null, "grid", "__proto__", [], {cards: true}]) {
      expect(parsePreferences({...defaults, sessionLayout}).sessionLayout).toBe("list");
    }
    expect(parsePreferences({...defaults, sessionLayout: "cards"}).sessionLayout).toBe("cards");
  });
  it("rejects oversized settings, unknown actions and invalid colors", () => {
    const p = parsePreferences({...defaults, fontSize: Infinity, scrollback: 1e9, fontFamily: "monospace;url(evil)", cursorStyle: "invalid", toolbar: ["paste", "run-command", "paste", "esc"], customTheme: {background: "url(evil)", foreground: "#ffffff"}, snippets: [{label: "unsafe", text: "\x1b[31m"}, {label: "project", text: "cd project"}]});
    expect(p.fontSize).toBe(14);
    expect(p.scrollback).toBe(5000);
    expect(p.fontFamily).toBe(defaults.fontFamily);
    expect(p.toolbar).toEqual(["paste", "esc"]);
    expect(p.customTheme).toBeUndefined();
    expect(p.snippets).toEqual([{label: "project", text: "cd project"}]);
    expect(() => parseTheme({background: "#ffffff", foreground: "#101010", surprise: "#000000"})).toThrow();
    expect(() => parseTheme({background: "#ffffff"})).toThrow();
    expect(parsePreferences({...defaults, version: 2})).toEqual(defaults);
  });
  it("applies bounded settings and custom colors to xterm", () => {
    const p = parsePreferences({...defaults, fontSize: 24, scrollback: 20000, optionAsMeta: true, screenReader: true, customTheme: {background: "#ffffff", foreground: "#101010"}});
    expect(terminalOptions(p)).toMatchObject({fontSize: 24, scrollback: 20000, macOptionIsMeta: true, screenReaderMode: true, theme: {background: "#ffffff", foreground: "#101010"}});
    expect(parsePreferences({...defaults, snippets: Array.from({length: 100}, () => ({label: "a", text: "b"}))}).snippets).toHaveLength(100);
  });
});

describe("keyboard chords", () => {
  it("encodes modifiers per step, arrows and function keys", () => {
    expect(parseChord("Ctrl+b n")).toBe("\x02n");
    expect(parseChord("Ctrl+Alt+c Shift+Tab F12 Ctrl+Left")).toBe("\x1b\x03\x1b[Z\x1b[24~\x1b[1;5D");
    expect(parseChord("Space Ctrl+Space Shift+a F1")).toBe(" \x00A\x1bOP");
    expect(parseChord("C-b, S-t")).toBe("\x02T");
    expect(parseChord("M-x Opt+y Esc BSpace dash plus")).toBe("\x1bx\x1by\x1b\x7f-+");
    expect(parseChord("C-dash")).toBe("\x1f");
    expect(parseChord("text:/clear, keep spaces ")).toBe("/clear, keep spaces ");
  });
  it("rejects invalid and unbounded sequences and filters unsafe stored chords", () => {
    for (const sequence of ["", "Ctrl+Ctrl+c", "Meta+c", "Ctrl+1", "Shift+1", "__proto__", "toString", "F13", "a ".repeat(9), "\x1b", "Contrl-b", "C-b,,T", "text:\x1b", "text:"]) expect(() => parseChord(sequence)).toThrow();
    const p = parsePreferences({...defaults, chords: [{label: "next", keys: "Ctrl+b n"}, {label: "bad", keys: "Ctrl+wat"}], gestures: {left: "evil", right: "tab", up: "find"}});
    expect(p.chords).toEqual([{label: "next", keys: "Ctrl+b n"}]);
    expect(p.gestures).toEqual({left: "auto", right: "tab", up: "find", down: "auto"});
  });
  it("keeps gesture chord content bound to a slot and drops malformed imported mappings", () => {
    const preferences = parsePreferences({...defaults, bodyGestures: {...defaults.bodyGestures, doubleTap: "custom", swipeLeft: "nextSession", tap: "unknown"}, gestureChords: {doubleTap: "C-b, T", twoLeft: "Contrl-x", unknown: "C-c"}});
    expect(preferences.bodyGestures).toMatchObject({doubleTap: "custom", swipeLeft: "nextSession", tap: "none"});
    expect(preferences.gestureChords).toEqual({doubleTap: "C-b, T"});
  });
  it("keeps level-aware and text-size actions to the slots that give them a meaning", () => {
    const preferences = parsePreferences({...defaults, bodyGestures: {...defaults.bodyGestures, tap: "auto", swipeLeft: "fontSize", pinch: "fontSize", pullShallow: "fontSize", pullDeep: "zoomPane"}, gestures: {...defaults.gestures, up: "fontSize"}, dpadCorners: {left: "auto", right: "zoomPane"}});
    expect(preferences.bodyGestures).toMatchObject({tap: "none", swipeLeft: "none", pinch: "fontSize", pullShallow: "auto", pullDeep: "zoomPane"});
    expect(preferences.gestures.up).toBe("auto");
    expect(preferences.dpadCorners).toEqual({left: "interrupt", right: "zoomPane"});
  });
  it("stores toolbar long-press actions only for non-modifier keys with known actions and valid chords", () => {
    const stored = JSON.parse(JSON.stringify(parsePreferences({...defaults, toolbarAlternates: {
      esc: {action: "zoomPane"}, "-": {action: "custom", keys: "text:_"}, tab: {action: "custom", keys: "Contrl-x"},
      ctrl: {action: "paste"}, c: {action: "auto"}, d: {action: "none"}, enter: "paste", unknown: {action: "paste"},
    }})));
    expect(stored.toolbarAlternates).toEqual({esc: {action: "zoomPane"}, "-": {action: "custom", keys: "text:_"}, tab: {action: "custom"}});
    // Without long-press actions the snapshot carries no new field, so older sync peers still accept it.
    expect(Object.hasOwn(JSON.parse(JSON.stringify(parsePreferences({...defaults, toolbarAlternates: {ctrl: {action: "paste"}}}))), "toolbarAlternates")).toBe(false);
  });
  it("keeps Agents and Workspaces as toolbar keys and as actions for every discrete slot", () => {
    const stored = JSON.parse(JSON.stringify(parsePreferences({...defaults, toolbar: ["esc", "agents", "workspaces"],
      bodyGestures: {...defaults.bodyGestures, doubleTap: "openAgents", pullShallow: "openWorkspaces"}, gestures: {...defaults.gestures, up: "openWorkspaces"},
      dpadCorners: {left: "openAgents", right: "backspace"}, toolbarAlternates: {esc: {action: "openWorkspaces"}}})));
    expect(stored).toMatchObject({toolbar: ["esc", "agents", "workspaces"], bodyGestures: {doubleTap: "openAgents", pullShallow: "openWorkspaces"},
      gestures: {up: "openWorkspaces"}, dpadCorners: {left: "openAgents"}, toolbarAlternates: {esc: {action: "openWorkspaces"}}});
    // Neither key is a default toolbar key, so existing toolbars keep their layout.
    expect(defaults.toolbar).not.toContain("agents");
    expect(defaults.toolbar).not.toContain("workspaces");
  });
});

describe("OSC52 clipboard requests", () => {
  it("decodes bounded UTF8 writes and never answers remote clipboard queries", () => {
    expect(decodeClipboardRequest("c;5L2g5aW9" )).toBe("你好");
    expect(decodeClipboardRequest("c;" )).toBe("");
    for (const input of ["c;?", "p;YWJj", "c;%%%", "c;/w==", "c;" + "A".repeat(90000), "missing-separator"]) expect(decodeClipboardRequest(input)).toBeUndefined();
  });
});

 it("keeps flat toolbars as one row and validates stored row breaks", () => {
  expect(toolbarRows(parsePreferences({...defaults, toolbar: ["esc", "tab"]}).toolbar)).toEqual([["esc", "tab"]]);
  // The Arrows component is one entry; it draws Up between Home and End and Left, Down and Right under them (see toolbarLayout.test.ts).
  expect(toolbarRows(defaults.toolbar)).toEqual([["keyboard", "attach", "esc", "tab", "paste", "/", "Home", "arrows", "End"], ["shift", "ctrl", "meta", "c", "d", "enter"]]);
  const stored = parsePreferences(JSON.parse(JSON.stringify({...defaults, toolbar: toolbarFromRows([["esc", "ctrl"], [], ["left", "right"]])})));
  expect(toolbarRows(stored.toolbar)).toEqual([["esc", "ctrl"], [], ["left", "right"]]);
  // Duplicates across rows, unknown entries and breaks beyond the third row are dropped without losing keys.
  const hostile = parsePreferences({...defaults, toolbar: ["esc", toolbarRowBreak, "esc", "run", "tab", toolbarRowBreak, "c", toolbarRowBreak, "d", toolbarRowBreak]});
  expect(hostile.toolbar).toEqual(["esc", toolbarRowBreak, "tab", toolbarRowBreak, "c", "d"]);
  expect(toolbarRows(hostile.toolbar)).toEqual([["esc"], ["tab"], ["c", "d"]]);
 });
 it("keeps the toolbar key height within its bounds and stores it only when it differs from the default", () => {
  const stored = (toolbarKeyHeight: unknown) => parsePreferences({...defaults, toolbarKeyHeight}).toolbarKeyHeight;
  expect(Object.hasOwn(parsePreferences({...defaults}), "toolbarKeyHeight")).toBe(false);
  expect(Object.hasOwn(JSON.parse(JSON.stringify(parsePreferences({...defaults, toolbarKeyHeight: toolbarKeyHeights.default}))), "toolbarKeyHeight")).toBe(false);
  for (const height of [toolbarKeyHeights.min, 44, toolbarKeyHeights.max]) expect(stored(height)).toBe(height);
  // Anything else (out of range, fractional, not a number) falls back to the default, which is not stored.
  for (const height of [toolbarKeyHeights.min - 1, toolbarKeyHeights.max + 1, 0, -40, 40.5, NaN, "44", null, [], {}]) expect(stored(height)).toBeUndefined();
  expect(stored(44)).toBe(parsePreferences(JSON.parse(JSON.stringify({...defaults, toolbarKeyHeight: 44}))).toolbarKeyHeight);
 });
 it("keeps the toolbar key height on this device when settings sync", () => {
  const mine = parsePreferences({...defaults, toolbarKeyHeight: 44, snippets: [{label: "a", text: "b"}]});
  // Uploading leaves the height out, so a peer that predates it still accepts the snapshot.
  const uploaded = syncablePreferences(mine);
  expect(Object.hasOwn(uploaded, "toolbarKeyHeight")).toBe(false);
  expect(uploaded.snippets).toEqual(mine.snippets);
  // A download from a device with another height, or none, keeps this device's.
  expect(parsePreferences(keepDevicePreferences({...defaults, toolbarKeyHeight: 56, fontSize: 20}, mine))).toMatchObject({toolbarKeyHeight: 44, fontSize: 20});
  expect(parsePreferences(keepDevicePreferences({...defaults, fontSize: 20}, parsePreferences({...defaults}))).toolbarKeyHeight).toBeUndefined();
  expect(keepDevicePreferences(null, mine)).toBeNull();
 });
 it("defaults the edge gestures on at 40 dp, stores only changes and ignores malformed values", () => {
  expect(edgeGestureSettings(defaults)).toEqual({leftMenu: true, bottomMenu: true, viewSwitch: true, zoneWidth: 40, mode: "auto", showLines: false});
  expect(Object.hasOwn(parsePreferences({...defaults, edgeGestures: {leftMenu: true, zoneWidth: 40}}), "edgeGestures")).toBe(false);
  const saved = parsePreferences(JSON.parse(JSON.stringify({...defaults, edgeGestures: {leftMenu: false, zoneWidth: 64}})));
  expect(edgeGestureSettings(saved)).toEqual({leftMenu: false, bottomMenu: true, viewSwitch: true, zoneWidth: 64, mode: "auto", showLines: false});
  // The gesture style is stored only when it is not the automatic one, and an unknown value falls back to it.
  expect(Object.hasOwn(parsePreferences({...defaults, edgeGestures: {mode: "auto"}}), "edgeGestures")).toBe(false);
  for (const mode of ["handles", "edges", "off"] as const) expect(edgeGestureSettings(parsePreferences({...defaults, edgeGestures: {mode}})).mode).toBe(mode);
  for (const mode of ["swipe", 1, null]) expect(Object.hasOwn(parsePreferences({...defaults, edgeGestures: {mode}}), "edgeGestures")).toBe(false);
  for (const zoneWidth of [0, 15, 97, 30.5, "30", null]) expect(edgeGestureSettings(parsePreferences({...defaults, edgeGestures: {zoneWidth}})).zoneWidth).toBe(40);
  // A zone is stored up to 96 dp, the widest band, and the old 24 dp default stays a choice.
  for (const zoneWidth of [16, 24, 96]) expect(edgeGestureSettings(parsePreferences({...defaults, edgeGestures: {zoneWidth}})).zoneWidth).toBe(zoneWidth);
  expect(edgeGestureSettings(parsePreferences({...defaults, edgeGestures: {bottomMenu: "no", viewSwitch: 0}}))).toMatchObject({bottomMenu: true, viewSwitch: true});
  // It syncs with the other preferences.
  expect(syncablePreferences(saved).edgeGestures).toEqual(saved.edgeGestures);
 });
 it("stores the private keyboard choice only when it is on, and ignores anything but a real true", () => {
  const stored = (privateKeyboard: unknown) => parsePreferences({...defaults, privateKeyboard});
  expect(stored(true).privateKeyboard).toBe(true);
  expect(Object.hasOwn(JSON.parse(JSON.stringify(stored(true))), "privateKeyboard")).toBe(true);
  for (const value of [false, undefined, null, 1, "true", [], {}]) expect(Object.hasOwn(stored(value), "privateKeyboard")).toBe(false);
  expect(Object.hasOwn(parsePreferences({...defaults}), "privateKeyboard")).toBe(false);
 });
 it("keeps the private keyboard choice on this device when settings sync", () => {
  const mine = parsePreferences({...defaults, privateKeyboard: true, toolbarKeyHeight: 44, fontSize: 18});
  // Uploading leaves the choice out: the other device may use another keyboard, and older peers reject unknown fields.
  const uploaded = syncablePreferences(mine);
  expect(Object.hasOwn(uploaded, "privateKeyboard")).toBe(false);
  expect(uploaded.fontSize).toBe(18);
  // A download from a device that has it on, or off, never changes this device's choice.
  expect(parsePreferences(keepDevicePreferences({...defaults, privateKeyboard: false, fontSize: 20}, mine))).toMatchObject({privateKeyboard: true, fontSize: 20});
  expect(Object.hasOwn(parsePreferences(keepDevicePreferences({...defaults, privateKeyboard: true}, parsePreferences({...defaults}))), "privateKeyboard")).toBe(false);
 });
 it("keeps the terminal engine choice on this device: Auto stores nothing, Native or xterm.js are remembered, and none is synced", () => {
  expect(Object.hasOwn(parsePreferences({...defaults}), "terminalEngine")).toBe(false);
  for (const engine of ["native", "xterm"]) expect(parsePreferences(JSON.parse(JSON.stringify(parsePreferences({...defaults, terminalEngine: engine})))).terminalEngine).toBe(engine);
  for (const junk of ["auto", "", "Native", "xterm.js", "webgl", true, 1, null, [], {}]) expect(Object.hasOwn(parsePreferences({...defaults, terminalEngine: junk}), "terminalEngine")).toBe(false);
  const mine = parsePreferences({...defaults, terminalEngine: "native", fontSize: 18});
  // Uploading leaves the choice out: the Rust sync schema refuses unknown fields, and another device may have no native surface.
  const uploaded = syncablePreferences(mine);
  expect(Object.hasOwn(uploaded, "terminalEngine")).toBe(false);
  expect(uploaded.fontSize).toBe(18);
  // A download from a device that chose another engine, or sent none, never changes this device's choice.
  expect(parsePreferences(keepDevicePreferences({...defaults, terminalEngine: "xterm", fontSize: 20}, mine))).toMatchObject({terminalEngine: "native", fontSize: 20});
  expect(parsePreferences(keepDevicePreferences({...defaults, fontSize: 20}, mine)).terminalEngine).toBe("native");
  expect(Object.hasOwn(parsePreferences(keepDevicePreferences({...defaults, terminalEngine: "native"}, parsePreferences({...defaults}))), "terminalEngine")).toBe(false);
 });
 it("remembers a forced tab strip on this device only; Auto stores nothing", () => {
  expect(Object.hasOwn(parsePreferences({...defaults}), "tabStrip")).toBe(false);
  for (const mode of ["on", "off"]) expect(parsePreferences(JSON.parse(JSON.stringify(parsePreferences({...defaults, tabStrip: mode})))).tabStrip).toBe(mode);
  for (const junk of ["auto", "yes", true, 1, null, []]) expect(Object.hasOwn(parsePreferences({...defaults, tabStrip: junk}), "tabStrip")).toBe(false);
  const mine = parsePreferences({...defaults, tabStrip: "off"});
  expect(Object.hasOwn(syncablePreferences(mine), "tabStrip")).toBe(false);
  expect(parsePreferences(keepDevicePreferences({...defaults, tabStrip: "on", fontSize: 20}, mine))).toMatchObject({tabStrip: "off", fontSize: 20});
  expect(Object.hasOwn(parsePreferences(keepDevicePreferences({...defaults, tabStrip: "on"}, parsePreferences({...defaults}))), "tabStrip")).toBe(false);
});
it("remembers a hidden or shown toolbar on this device only, and nothing until it was chosen", () => {
  expect(Object.hasOwn(parsePreferences({...defaults}), "toolbarHidden")).toBe(false);
  for (const hidden of [true, false]) expect(parsePreferences(JSON.parse(JSON.stringify(parsePreferences({...defaults, toolbarHidden: hidden})))).toolbarHidden).toBe(hidden);
  for (const junk of ["true", 1, null, [], {}]) expect(Object.hasOwn(parsePreferences({...defaults, toolbarHidden: junk}), "toolbarHidden")).toBe(false);
  const mine = parsePreferences({...defaults, toolbarHidden: true});
  expect(Object.hasOwn(syncablePreferences(mine), "toolbarHidden")).toBe(false);
  expect(parsePreferences(keepDevicePreferences({...defaults, toolbarHidden: false, fontSize: 20}, mine))).toMatchObject({toolbarHidden: true, fontSize: 20});
  expect(Object.hasOwn(parsePreferences(keepDevicePreferences({...defaults, toolbarHidden: true}, parsePreferences({...defaults}))), "toolbarHidden")).toBe(false);
 });
 it("stores the floating composer view only when chosen, and keeps it on this device when settings sync", () => {
  expect(defaults.composerLayout).toBeUndefined();
  expect(Object.hasOwn(parsePreferences({...defaults}), "composerLayout")).toBe(false);
  for (const value of ["docked", "Floating", true, 1, null, {}]) expect(Object.hasOwn(parsePreferences({...defaults, composerLayout: value}), "composerLayout")).toBe(false);
  const floating = parsePreferences(JSON.parse(JSON.stringify({...defaults, composerLayout: "floating"})));
  expect(floating.composerLayout).toBe("floating");
  // Neither uploaded, so an older peer accepts the snapshot, nor replaced by a download.
  expect(Object.hasOwn(syncablePreferences(floating), "composerLayout")).toBe(false);
  expect(parsePreferences(keepDevicePreferences({...defaults, fontSize: 20}, floating))).toMatchObject({composerLayout: "floating", fontSize: 20});
  expect(Object.hasOwn(parsePreferences(keepDevicePreferences({...defaults, composerLayout: "floating"}, parsePreferences({...defaults}))), "composerLayout")).toBe(false);
 });
 it("lets a client without row support read the same keys from a multi-row toolbar", () => {
  const multiRow = toolbarFromRows([["esc", "ctrl"], ["tab"]]);
  // The previous release's validator: keep known keys only, in order.
  const previous = [...new Set(multiRow.filter(item => (toolbarKeys as readonly string[]).includes(item)))];
  expect(previous).toEqual(["esc", "ctrl", "tab"]);
 });
 it("upgrades only the previous default toolbars and preserves explicit customization", () => {
  expect(parsePreferences({...defaults, toolbar:["esc","ctrl","tab","c","d","paste","left","up","down","right"]}).toolbar).toEqual(defaults.toolbar);
  // The one-row default of the previous release, as saved with any other preference change.
  expect(parsePreferences({...defaults, toolbar:["esc","ctrl","meta","shift","tab","paste","attach","left","up","down","right","c","d"]}).toolbar).toEqual(defaults.toolbar);
  // The compact default of 1.32 and 1.33, which had the More key in the cell that now holds Enter.
  expect(parsePreferences({...defaults, toolbar:["keyboard","attach","esc","tab","paste","/","Home","up","End",toolbarRowBreak,"shift","ctrl","meta","c","d","left","down","right"]}).toolbar).toEqual(defaults.toolbar);
  // The 1.33 default, which had separate arrow keys and an Enter key in place of the More key.
  expect(parsePreferences({...defaults, toolbar:["keyboard","attach","esc","tab","paste","/","Home","up","End",toolbarRowBreak,"shift","ctrl","meta","c","d","enter","left","down","right"]}).toolbar).toEqual(defaults.toolbar);
  // The same keys in another order, or with one removed, are the user's own layout and keep every key.
  for (const toolbar of [["esc","ctrl","meta","shift","tab","paste","attach","left","up","down","right","d","c"], ["esc","ctrl","meta","shift","tab","paste","attach","left","up","down","right","c"]]) expect(parsePreferences({...defaults,toolbar}).toolbar).toEqual(toolbar);
  for (const toolbar of [[], ["meta","F12","attach","shift"]]) expect(parsePreferences({...defaults,toolbar}).toolbar).toEqual(toolbar);
 });
