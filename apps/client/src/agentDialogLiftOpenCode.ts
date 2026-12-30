import {clip, lastWhere, limits, none, unliftable, type Lift} from './agentDialogLift';
import {liftOpenCodeQuestion} from './agentDialogLiftOpenCodeQuestion';
import type {StyledRun} from './terminalAdapter';

/** A read-only lift of the modal OpenCode 2.3.2 has open (Update available, Select model, Connect an integration, Sessions, Themes, Select agent, MCP servers, Help).
 *
 * OpenCode draws a modal as a panel with a title and `esc` on its first row, a search box and a list, or a text and its buttons. The highlighted row, or the
 * highlighted button, is marked by its background colour alone, so the plain text of the screen cannot say which it is. Both are read together: the rows of text
 * and the same rows as runs of one background colour (`TerminalAdapter.readStyledRows`). A backend that cannot read styles has no highlight: the modal is
 * `unliftable`, never a guess. The shapes were captured from OpenCode 2.3.2 in a real tmux pane (`src/test/agentDialogs/opencode-2.3.2-*.ansi.txt`).
 *
 * The panel is the background of the run that holds the title. The highlight is a run of another background that sits between two panel runs of its row
 * (the composer behind the modal has backgrounds too, but never inside the panel). A list row is wide, a button is not. A heading of a group (`Popular`, `Today`)
 * is bold on the panel; a row of hints under a blank row is the footer. */
const titleRow = /^(\S.*?)\s{2,}esc(?:\/enter)?$/;
const hints = /\b(?:ctrl|shift|alt)\+\S|\bspace$/;
/** The row `Update available` offers Skip and Update on: choosing Update installs a new version of OpenCode. */
const updateTitle = /^Update available$/;
/** A window of a list shows as many rows as the terminal has, far more than the dialogs of the other agents list. */
const listOptions = 40;
const screenTitle = /^ {2,}\S.*? {3,}esc(?:\/enter)?$/;
/** The title row of a modal that searches in it has no blank row under it on a narrow screen. */
const searchTitle = /\bSearch (?:timeline|actions) {3,}esc\b/;

type Cell = Readonly<{accent?: StyledRun; text: string; heading: boolean; runs: readonly StyledRun[]}>;
const blank = (run: StyledRun) => !run.text.trim();

/** One row of the modal: its text on the panel (the highlight included), and the run that highlights it, if any. Runs of one background are one run here; `runs` keeps the weights. */
function cell(runs: readonly StyledRun[], panel: string): Cell {
  const merged = runs.reduce<StyledRun[]>((all, run) => {
    const before = all.at(-1);
    if (before?.background === run.background) all[all.length - 1] = {...before, text: before.text + run.text}; else all.push(run);
    return all;
  }, []);
  const at = merged.findIndex((run, index) => !blank(run) && run.background !== '' && run.background !== panel && merged[index - 1]?.background === panel && merged[index + 1]?.background === panel);
  const accent = at >= 0 ? merged[at] : undefined;
  const text = merged.filter(run => run === accent || run.background === panel).map(run => run.text).join('');
  return {accent, text, heading: !accent && runs.some(run => run.background === panel && run.bold && !blank(run)), runs};
}

/** `/timeline` and its Message Actions (recorded from OpenCode 2.6.7) put the search box in the title row, and mark the highlighted row with `┃` before a highlight that runs to the panel's edge. */
const searchTitles: Readonly<Record<string, string>> = {'Search timeline': 'Timeline', 'Search actions': 'Message Actions'};
const actionRow = /^(Jump to|Revert|Copy|Fork) (\S.*)$/;
const promptRow = /^(.*?\S)\s{2,}(\S.*)$/;

function liftSearchList(lines: readonly string[], styled: readonly (readonly StyledRun[])[], top: number, title: string, panel: string): Lift {
  const options: {label: string; detail?: string}[] = [];
  let highlighted = -1, last = top;
  for (let index = top + 1; index < styled.length; index++) {
    const runs = styled[index], at = runs.findIndex(run => run.background === panel);
    if (at < 0) break;
    // Runs after the panel's first are the highlight (behind the `┃`) or what the modal covers.
    let end = at;
    while (runs[end + 1]?.background === panel) end++;
    const own = runs.slice(at, end + 1).map(run => run.text).join(''), accent = own.trim() === '┃' ? runs[end + 1] : undefined;
    let text = own.trim();
    if (accent) {
      text = '';
      for (let next = end + 1; runs[next]?.background === accent.background; next++) text += runs[next].text;
      text = text.trim();
    }
    if (!text) {if (options.length) break; continue;}
    if (accent) highlighted = options.length;
    const [, label = text, detail] = (title === 'Message Actions' ? actionRow : promptRow).exec(text) ?? [];
    options.push({label: clip(label), ...detail ? {detail: clip(detail)} : {}});
    last = index;
  }
  // The host compares a block of at least three rows with text that starts on one: a list of one prompt reaches up into what it covers.
  let from = top;
  while (from > 0 && lines.slice(from, last + 1).filter(Boolean).length < 3) from--;
  const block = lines.slice(from, last + 1), seen = block.slice(block.findIndex(Boolean));
  if (highlighted < 0 || options.length > listOptions || seen.some(line => /[\u0000-\u001f\u007f]/.test(line))) return unliftable;
  return {kind: 'dialog', dialog: Object.freeze({title, body: [], options: Object.freeze(options), highlighted, hint: [], signature: JSON.stringify([title, options]), rows: Object.freeze(seen)})};
}

const modalRow = (runs: readonly StyledRun[], panel: string) => runs.some(run => run.background === panel);

/** The permission prompt is not a modal: it takes the composer's place, with three buttons side by side (recorded from OpenCode 2.6.7). */
const permissionHead = /^\s*┃\s+△ Permission required$/;
const permissionButtons = ['Allow once', 'Always allow', 'Reject'];
const permissionRow = /^\s*┃\s+Allow once\s+Always allow\s+Reject(?:\s|$)/;
/** The panel shows 8 rows of a command and clips the rest without a mark (measured with a 31-line command), so a full panel may hide part of it. */
const permissionWindow = 8;

function liftPermission(lines: readonly string[], styled?: readonly (readonly StyledRun[])[]): Lift | undefined {
  const top = lastWhere(lines, line => permissionHead.test(line));
  // Only the panel at the bottom of the screen: a message that quotes it has the composer under it.
  if (top < 0 || lines.slice(top).some(line => line && !line.trimStart().startsWith('┃'))) return undefined;
  const at = lines.findIndex((line, index) => index > top && permissionRow.test(line));
  // A narrow terminal puts the key hints on their own row under the buttons.
  const end = lines.findIndex((line, index) => at >= 0 && index >= at && /⇆ select\s+enter conf/.test(line));
  const body = lines.slice(top + 1, at).map(line => line.replace(/^\s*┃\s*/, '')).filter(Boolean);
  if (!styled || at < 0 || end < 0 || end > at + 2 || !body.length || body.length >= permissionWindow) return unliftable;
  const text = styled[at].map(run => run.text).join(''), backgrounds = styled[at].flatMap(run => Array<string>(run.text.length).fill(run.background));
  const colours = permissionButtons.map(label => backgrounds[text.indexOf(label)]);
  const highlighted = colours.findIndex(colour => colours.filter(other => other === colour).length === 1);
  // With `Always allow` highlighted the panel lists what it would keep instead of the command: the card cannot say what it would approve.
  if (highlighted < 0 || highlighted === 1 || new Set(colours).size !== 2) return unliftable;
  const title = 'Permission required', hint = [clip(lines[end].replace(/^\s*┃\s*/, '').replace(/\s{2,}/g, ' · '))];
  const options = permissionButtons.map(label => ({label, ...label === 'Always allow' ? {unavailable: true as const} : {}}));
  return {kind: 'dialog', dialog: Object.freeze({id: 'permission', title, body: body.map(clip), options: Object.freeze(options), highlighted, hint, across: true, noCancel: true,
    signature: JSON.stringify([title, body, hint]), rows: Object.freeze(lines.slice(top, end + 1))})};
}

export function liftOpenCodeDialog(screen: readonly string[], styled?: readonly (readonly StyledRun[])[]): Lift {
  const lines = screen.map(line => line.trimEnd());
  const permission = liftPermission(lines, styled);
  if (permission) return permission;
  // Before the modals: a footer wrapped in a narrow pane ends in `esc`, as a modal's title row does.
  const question = liftOpenCodeQuestion(lines, styled);
  if (question) return question;
  // Without styles the modal is recognized by its title row only, to say that it waits in the terminal.
  const waits = lines.some((line, index) => screenTitle.test(line) && !lines[index + 1] || searchTitle.test(line));
  if (!styled) return waits ? unliftable : none;
  let top = -1, panel = '';
  for (let index = styled.length - 1; index >= 0 && top < 0; index--) {
    for (const background of new Set(styled[index].map(run => run.background))) {
      if (!background || !titleRow.test(styled[index].filter(run => run.background === background).map(run => run.text).join('').trim())) continue;
      top = index; panel = background; break;
    }
  }
  if (top < 0) return waits ? unliftable : none;
  const head = titleRow.exec(cell(styled[top], panel).text.trim())![1];
  if (searchTitles[head]) return liftSearchList(lines, styled, top, searchTitles[head], panel);
  const cells: Cell[] = [];
  for (let index = top + 1; index < styled.length && modalRow(styled[index], panel); index++) cells.push(cell(styled[index], panel));
  const width = cell(styled[top], panel).text.length;
  const last = lastWhere(cells, row => !!row.text.trim());
  const rows = cells.slice(0, last + 1);
  const picked = rows.filter(row => row.accent);
  if (last < 0 || picked.length !== 1) return unliftable;
  // The modal's blank rows separate its groups.
  const groups: Cell[][] = [[]];
  for (const row of rows) if (row.text.trim()) groups.at(-1)!.push(row); else if (groups.at(-1)!.length) groups.push([]);
  if (!groups.at(-1)!.length) groups.pop();
  const footer = groups.length > 1 && !groups.at(-1)!.some(row => row.accent) && hints.test(groups.at(-1)!.map(row => row.text.trim()).join(' ')) ? groups.pop()!.map(row => clip(row.text.trim().replace(/\s{2,}/g, ' · '))) : [];
  const accent = picked[0].accent!;
  const title = clip(head), text = (row: Cell) => row.text.trim();
  const seen = lines.slice(top, top + 1 + last + 1);
  if (seen.some(line => /[\u0000-\u001f\u007f]/.test(line))) return unliftable;
  const finish = (body: readonly string[], options: {label: string; detail?: string; installs?: true}[], highlighted: number, across?: true, more?: true | false): Lift => {
    if (options.length < 1 || options.length > listOptions || body.length > limits.body || highlighted < 0) return unliftable;
    const hint = footer.slice(0, limits.hint);
    return {kind: 'dialog', dialog: Object.freeze({title, body: body.map(clip), options: Object.freeze(options), highlighted, hint, ...(across ? {across} : {}), ...(more ? {more: true as const} : {}),
      signature: JSON.stringify([title, body, options, hint]), rows: Object.freeze(seen)})};
  };
  if (accent.text.length < width * 0.8) {
    // A button row: the buttons are the words apart by two spaces; the text above it is the body.
    const at = groups.findIndex(group => group.some(row => row.accent));
    if (at < 1 || groups[at].length !== 1) return unliftable;
    const labels = text(groups[at][0]).split(/\s{2,}/);
    const options = labels.map(label => ({label: clip(label), ...updateTitle.test(head) && label === 'Update' ? {installs: true as const} : {}}));
    const body = groups.slice(0, at).flatMap(group => group.map(text));
    return finish(body, options, labels.indexOf(accent.text.trim()), true);
  }
  // A list: a search box in a group of its own, then groups of rows, each with an optional bold heading, the highlighted row in one of them.
  const [search, ...lists] = groups;
  if (search?.length !== 1 || !lists.length || search[0].accent) return unliftable;
  const options: {label: string; detail?: string}[] = [];
  let highlighted = -1;
  for (const group of lists) for (const [index, row] of group.entries()) {
    // A heading names its group and is not a row the arrows stop on; a bold row anywhere else is a shape this profile does not know.
    if (row.heading) {if (index === 0) continue; return unliftable;}
    if (row.accent) highlighted = options.length;
    const [label, ...detail] = text(row).replace(/^● /, '').split(/ {2,}/);
    options.push({label: clip(label), ...detail.length ? {detail: clip(detail.join(' '))} : {}});
  }
  // shortcut: a window of 12 rows or more is taken to scroll (measured on OpenCode 2.3.2 at 40 rows: Select model and Themes do); upgrade when a version tells it on screen.
  return finish([], options, highlighted, undefined, lists.flat().length + lists.length - 1 >= 12);
}
