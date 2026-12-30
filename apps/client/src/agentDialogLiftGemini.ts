import {clip, lastWhere, limits, none, unliftable, type Lift} from './agentDialogLift';

/** Gemini CLI 0.72.0 (`src/test/agentDialogs`): a dialog is a box at the bottom of the screen with numbered rows, `●` on the highlighted one. Display only, and fail
 * closed (`/rewind`'s pages, which are answered, are read first): a list that is not whole (a row missing from the numbering, no highlight) is `unliftable`. A boxed text with no highlighted row is not a dialog. */
const option = /^(● | {2})(\d{1,2})\. (\S.*)$/;

function liftList(lines: readonly string[]): Lift {
  let bottom = lines.length;
  while (--bottom >= 0 && !/^ ?╰─+╯$/.test(lines[bottom]));
  // Only a status row or two may follow: a box further up is history, not an open dialog.
  if (bottom < 0 || lines.slice(bottom + 1).filter(Boolean).length > 2) return none;
  let top = bottom;
  while (--top >= 0 && /^ ?│.*│$/.test(lines[top]));
  if (top < 0 || !/^ ?╭─+╮$/.test(lines[top])) return none;
  const inner = lines.slice(top + 1, bottom).map(line => line.trim().slice(1, -1).trimEnd());
  if (!inner.some(row => /^\s*● \d{1,2}\. /.test(row))) return none;
  const first = inner.findIndex(row => option.test(row.trimStart()) || /^\s*● /.test(row));
  const column = inner[first].indexOf('●') >= 0 ? inner[first].indexOf('●') : inner[first].search(/\S/) - 2;
  const options: {label: string; detail?: string}[] = [], marked: number[] = [];
  let at = first;
  for (; at < inner.length && inner[at].trim(); at++) {
    const found = option.exec(inner[at].slice(column));
    if (found) {
      if (Number(found[2]) !== options.length + 1) return unliftable;
      if (found[1] === '● ') marked.push(options.length);
      options.push({label: clip(found[3].trim())});
    } else {
      const last = options.at(-1);
      if (!last || inner[at].search(/\S/) <= column + 2) return unliftable;
      last.detail = clip([last.detail, inner[at].trim()].filter(Boolean).join(' '));
    }
  }
  const heading = inner.slice(0, first).map(row => row.trim()).filter(Boolean);
  const [title = '', ...body] = heading;
  if (!title || marked.length !== 1 || options.length < 2 || options.length > limits.options || body.length > limits.body) return unliftable;
  const hint = inner.slice(at).map(row => row.trim()).filter(Boolean);
  const name = clip(title.replace(/^\? /, ''));
  return {kind: 'dialog', dialog: Object.freeze({title: name, body: body.map(clip), options: Object.freeze(options), highlighted: marked[0], hint: hint.map(clip),
    signature: JSON.stringify([name, body, options, hint]), rows: Object.freeze(lines.slice(top, bottom + 1))})};
}

/** The two pages of Gemini CLI 0.72.0's `/rewind` (`src/test/agentDialogs/gemini-0.72.0-rewind*.txt`): the list of prompts and the choice of what to restore. Both are one round box
 * that ends the screen, with `●` on the highlighted row. Any other screen is `none`, and a rewind page of another shape is `unliftable`. */
const boxed = /^│(.*)│$/, marker = /^● /;
/** The row under each prompt of the list: what the turn changed. It tells one prompt from a paragraph of a longer one. */
const change = /^(?:No files have been changed|Cancel rewind and stay here|(?:\d+ files? changed|.*\S [+-]\d+)(?: [+-]\d+)*)$/;

function liftRewind(lines: readonly string[]): Lift {
  const bottom = lastWhere(lines, line => line !== '');
  const top = lastWhere(lines, (line, index) => index < bottom && /^╭─+╮$/.test(line));
  if (top < 0 || !/^╰─+╯$/.test(lines[bottom])) return none;
  const inside = lines.slice(top + 1, bottom).map(line => boxed.exec(line)?.[1].trim());
  const head = inside.findIndex(row => !!row);
  if (inside[head] !== '> Rewind' && inside[head] !== 'Confirm Rewind') return none;
  if (inside.includes(undefined)) return unliftable;
  const rows = inside as string[];
  const lifted = (title: string, body: readonly string[], options: readonly {label: string; detail?: string}[], highlighted: number, hint: readonly string[], identity: unknown): Lift =>
    ({kind: 'dialog', dialog: Object.freeze({title, body: body.map(clip), options: Object.freeze(options), highlighted, hint, signature: JSON.stringify([title, identity, options, hint]), rows: Object.freeze(lines.slice(top, bottom + 1))})});
  if (rows[head] === '> Rewind') {
    const footer = rows.findIndex(row => row.startsWith('(Use Enter to select a message,'));
    const hint = rows.slice(footer).filter(Boolean).join(' ');
    if (footer < 0 || !hint.endsWith('expand/collapse)')) return unliftable;
    const groups = rows.slice(head + 1, footer).reduce<string[][]>((all, row) => {
      if (row) all.at(-1)!.push(row); else if (all.at(-1)!.length) all.push([]);
      return all;
    }, [[]]).filter(group => group.length);
    const marked = groups.flatMap((group, index) => marker.test(group[0]) ? [index] : []);
    if (marked.length !== 1 || groups.length > limits.options || groups.some(group => group.length < 2 || !change.test(group.at(-1)!))) return unliftable;
    const options = groups.map(group => ({label: clip(group.slice(0, -1).join(' ').replace(marker, '')), detail: clip(group.at(-1)!)}));
    return lifted('Rewind', [], options, marked[0], [hint], null);
  }
  const action = rows.indexOf('Select an action:');
  const choices = rows.slice(action + 1).filter(Boolean).map(row => /^(● )?(\d)\. (\S.*)$/.exec(row));
  // The files and line counts sit in an inner box, whose frame is not text.
  const body = rows.slice(head + 1, Math.max(action, 0)).map(row => row.replace(/^[│┌└][─┐┘]*|│$/g, '').trim()).filter(Boolean);
  if (action < 0 || !body.length || body.length > limits.body || choices.some((found, index) => !found || found[2] !== String(index + 1)) ||
    choices.filter(found => found?.[1]).length !== 1 || choices.at(-1)?.[3] !== 'Do nothing (esc)') return unliftable;
  // The body counts the time since the prompt, so only its first row (the file, or that there is none) says which page this is.
  return lifted('Confirm Rewind', body, choices.map(found => ({label: clip(found![3])})), choices.findIndex(found => found![1]), [], body[0]);
}

export function liftGeminiDialog(screen: readonly string[]): Lift {
  const lines = screen.map(line => line.trimEnd());
  const rewind = liftRewind(lines);
  return rewind.kind === 'none' ? liftList(lines) : rewind;
}
