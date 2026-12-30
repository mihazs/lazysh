import {clip, limits, unliftable, type Lift} from './agentDialogLift';

/** Codex's hook screens (`codex-0.180.0-hook-*.txt`), which **Review hooks** and `/hooks` open: a table of the hook events (Enter opens one, Esc closes), then one event's
 * hooks with the highlighted one's details, where Enter does nothing to an untrusted hook (`t` trusts it) and Space turns a trusted one off or on. The footer says which
 * keys the screen takes now, so it also says which key option the card adds. */
const footers = {
  't trust all · enter review · esc close': {view: 'events', key: {label: 'Trust all hooks', key: 't'}},
  'enter details · esc close': {view: 'events'},
  't trust · esc back': {view: 'list', key: {label: 'Trust this hook', key: 't'}},
  'space/enter toggle · esc back': {view: 'list'},
} as const;
const titles = {events: /^ {2}Hooks$/, list: /^ {2}[A-Z][A-Za-z]+ hooks$/};
const header = /^ {2}Event {2,}\S/;
const eventRow = /^([› ]) ([A-Z][A-Za-z]+) +(\S.*)$/;
const hookRow = /^([› ]) (\[[!x ]\]) +(\d+) {2}(\S.*)$/;
/** A field of the highlighted hook (`Command   printf guard`), or a row its value wraps onto. */
const detailRow = /^(?: {2}[A-Z][A-Za-z]+ {2,}| {10,})\S/;

/** `undefined` when the screen has none of these footers, so the other Codex readers go on. */
export function liftCodexHooks(screen: readonly string[]): Lift | undefined {
  const lines = screen.map(line => line.trimEnd());
  const text = lines.flatMap((line, index) => line ? [index] : []);
  // A multiplexer may draw its status rows under the footer.
  const footer = text.slice(-3).find(index => Object.hasOwn(footers, lines[index].trim()));
  if (footer === undefined) return undefined;
  const hint = lines[footer].trim() as keyof typeof footers;
  const found: {view: 'events' | 'list'; key?: {label: string; key: 't' | 'Space'}} = footers[hint];
  const top = text.filter(index => index < footer && titles[found.view].test(lines[index])).pop();
  if (top === undefined) return unliftable;
  const rows = text.filter(index => index > top && index < footer).map(index => lines[index]);
  const events = found.view === 'events', row = events ? eventRow : hookRow;
  let at = events ? rows.findIndex(line => header.test(line)) : rows.findIndex(line => line === '↑' || hookRow.test(line));
  if (at < 0) return unliftable;
  // Above the list: what the screen is for, and (in the table) the warning that hooks wait for a review, each possibly wrapped.
  const about = rows.slice(0, at).map(line => line.trim()).join(' ').split(/ (?=⚠)/);
  const columns = events ? rows[at++].trim().split(/ {2,}/).slice(1) : [];
  const previous = rows[at] === '↑';
  if (previous) at++;
  const items: {marked: boolean; label: string; detail?: string; box?: string}[] = [];
  for (; at < rows.length && row.test(rows[at]); at++) {
    const cells = row.exec(rows[at])!;
    items.push(events
      ? {marked: cells[1] === '›', label: cells[2], detail: cells[3].split(/ {2,}/).map((value, index) => columns[index] && columns[index] !== 'Description' ? `${columns[index]} ${value}` : value).join(' · ')}
      : {marked: cells[1] === '›', label: clip(`${cells[2]} ${cells[3]}. ${cells[4]}`), box: cells[2]});
  }
  const next = rows[at] === '↓';
  if (next) at++;
  const details = rows.slice(at);
  const highlighted = items.findIndex(item => item.marked);
  if (items.length < 1 || items.length >= limits.options || items.filter(item => item.marked).length !== 1 ||
    (events ? details.length > 0 : !details.length || !details.every(line => detailRow.test(line)))) return unliftable;
  const key = found.key ?? (hint === 'space/enter toggle · esc back'
    ? {label: items[highlighted].box === '[x]' ? 'Turn this hook off' : 'Turn this hook on', key: 'Space' as const} : undefined);
  const options = [...items.map(({label, detail}) => ({label, ...(detail ? {detail: clip(detail)} : {})})), ...(key ? [key] : [])];
  const title = lines[top].trim(), body = [...about, ...details.map(line => line.trim())].map(clip);
  const listScroll = previous || next ? {previous, next} : undefined;
  return {kind: 'dialog', dialog: Object.freeze({id: events ? 'codex-hook-events' : 'codex-hook-list', title, body, options: Object.freeze(options), highlighted, hint: [hint],
    ...(events ? {} : {browse: true as const}), ...(listScroll ? {listScroll} : {}), signature: JSON.stringify([title, body, options, hint, listScroll]), rows: Object.freeze(lines.slice(top, footer + 1))})};
}
