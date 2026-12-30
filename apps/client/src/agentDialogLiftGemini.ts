import {clip, limits, none, unliftable, type Lift} from './agentDialogLift';

/** Gemini CLI 0.72.0 (`src/test/agentDialogs`): a dialog is a box at the bottom of the screen with numbered rows, `●` on the highlighted one. Display only, and fail
 * closed: a list that is not whole (a row missing from the numbering, no highlight) is `unliftable`. A boxed text with no highlighted row is not a dialog. */
const option = /^(● | {2})(\d{1,2})\. (\S.*)$/;

export function liftGeminiDialog(screen: readonly string[]): Lift {
  const lines = screen.map(line => line.trimEnd());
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
