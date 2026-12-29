import {clip, lastWhere, limits, unliftable, type Lift} from './agentDialogLift';
import type {StyledRun} from './terminalAdapter';

/** OpenCode's `question` prompt, which is not a modal: it takes the composer's place as a `┃` panel headed `Questions` (recorded from OpenCode 2.6.7,
 * `src/test/agentDialogs/opencode-2.6.7-question*.ansi.txt`). One question is a numbered list that Enter submits; several have a tab row, Enter confirms
 * each and the last tab submits them all. The highlighted row is told by the text colour of its number alone: every other number has the dim colour of the
 * footer words. A multiple-choice list (Enter toggles), a typed answer and a panel the terminal clips (no footer) are never lifted. */
const head = /^\s*┃ {2}Questions$/;
const numbered = /^ {2}(\d+)\. (.*)$/;
/** The row that opens a text field in the terminal: it is not offered on the card. */
const ownAnswer = 'Type your own answer';

export function liftOpenCodeQuestion(lines: readonly string[], styled?: readonly (readonly StyledRun[])[]): Lift | undefined {
  const top = lastWhere(lines, line => head.test(line));
  // Only the panel at the bottom of the screen: a message that quotes it has the composer under it.
  if (top < 0 || lines.slice(top).some(line => line && !line.trimStart().startsWith('┃'))) return undefined;
  if (!styled) return unliftable;
  const paragraphs: {at: number; text: string}[][] = [[]];
  let end = top;
  for (let at = top + 1; at < lines.length; at++) {
    const text = lines[at].replace(/^\s*┃/, '');
    if (text.trim()) {paragraphs.at(-1)!.push({at, text}); end = at;} else if (paragraphs.at(-1)!.length) paragraphs.push([]);
  }
  const blocks = paragraphs.filter(block => block.length);
  const footer = blocks.pop() ?? [];
  const keys = footer.map(row => row.text).join(' ');
  if (!/^ {2}(?:↑↓|⇆)/.test(footer[0]?.text ?? '') || !/\bdismiss\b/.test(keys) || /\btoggle\b/.test(keys)) return unliftable;
  if (keys.includes('⇆') && !/\bSubmit$/.test(blocks.shift()?.map(row => row.text).join(' ') ?? '')) return unliftable;
  const rows = Object.freeze(lines.slice(top, end + 1));
  const finish = (body: readonly string[], options: readonly {label: string; detail?: string}[], highlighted: number): Lift => {
    if (!body.length || body.length > limits.body || !options.length || options.length > limits.options || highlighted < 0) return unliftable;
    const title = 'Questions';
    return {kind: 'dialog', dialog: Object.freeze({id: 'question', title, body: body.map(clip), options: Object.freeze(options), highlighted, hint: [],
      signature: JSON.stringify([title, body, options]), rows})};
  };
  const prose = (list: typeof blocks) => list.flatMap(block => block.map(row => row.text.trim()));
  // The last tab of several questions lists the answers over Enter.
  if (!keys.includes('↑↓')) return keys.includes('⇆') && /\bsubmit\b/.test(keys) ? finish(prose(blocks), [{label: 'Submit'}], 0) : unliftable;
  if (!/\b(?:submit|confirm)\b/.test(keys)) return unliftable;
  /** The text colour of each character of a row, or nothing when the styled row is not that row. */
  const inks = (at: number) => styled[at]?.map(run => run.text).join('').trimEnd() === lines[at]
    ? styled[at].flatMap(run => Array<string | undefined>(run.text.length).fill(run.color)) : [];
  const inkOf = (at: number, word: string) => inks(at)[lines[at].indexOf(word)];
  const dim = footer.map(row => inkOf(row.at, 'dismiss')).find(color => color !== undefined);
  if (dim === undefined) return unliftable;
  const options: {label: string; detail?: string}[] = [], marked: number[] = [];
  for (const {at, text} of blocks.pop() ?? []) {
    const match = numbered.exec(text);
    if (match) {
      if (Number(match[1]) !== options.length + 1) return unliftable;
      const ink = inkOf(at, `${match[1]}.`);
      if (ink === undefined) return unliftable;
      if (ink !== dim) marked.push(options.length);
      options.push({label: match[2].trim()});
      continue;
    }
    const option = options.at(-1);
    if (!option || !/^ {5}/.test(text)) return unliftable;
    // Under its number a row is the dim description, or the rest of a label too long for the pane.
    if (inkOf(at, text.trim()) === dim) option.detail = [option.detail, text.trim()].filter(Boolean).join(' ');
    else if (option.detail === undefined) option.label += ` ${text.trim()}`;
    else return unliftable;
  }
  if (marked.length !== 1) return unliftable;
  // A previously chosen row is ticked ` ✓`; an answer typed in the terminal takes the place of the last row, with no space before its tick.
  const last = options.at(-1);
  if (last?.label === ownAnswer) options.pop(); else if (last && last.detail === undefined) return unliftable;
  const named = options.map(option => ({label: clip(option.label.replace(/ ✓$/, '')), ...option.detail ? {detail: clip(option.detail)} : {}}));
  return finish(prose(blocks), named, marked[0] < named.length ? marked[0] : -1);
}
