import {clip, limits, type LiftedDialog} from './agentDialogLift';

const header = '• Queued follow-up inputs';
export const codexAsyncTextPlaceholder = 'Type your answer';
const openHint = /^(?:shift\+←|⇧←) to answer$/;
const countRow = /^\? ([1-9]\d?) (question|questions)$/;
/** A new follow-up counts down on the queue row. The number changes every second, so it is no part of what was read. */
const countdown = /^( {2}\? [1-9]\d? questions?) · \d{1,3}s$/;
const footer = /^enter submit (?:\^\]|ctrl\+\]|⌃\]) skip (?:shift\+→|⇧→) (?:main prompt|prev question)(?: (?:shift\+←|⇧←) (?:next question|queued messages))?$/;
const choice = /^ {2}([› ]) (\d{1,2})\. (\S.*)$/;

type Rows = Readonly<{rows: readonly string[]; signature: string}>;
export type CodexAsyncScreen = Readonly<
  | ({kind: 'queue'; count: number} & Rows)
  | ({kind: 'text'; questionId: string; title: string; body: readonly string[]; value?: string; wrapped?: boolean} & Rows)
  | {kind: 'choice'; dialog: LiftedDialog}
  | {kind: 'unknown'; rows: readonly string[]}
>;

/** Codex's async prompt stack is not a blocking request_user_input list. The queue has no question text in its live block;
 * Shift+Left opens it. The expanded form has its own confirmed footer, not the ordinary question's Enter/Esc footer. */
export function readCodexAsyncScreen(screen: readonly string[]): CodexAsyncScreen | undefined {
  const lines = screen.map(line => line.trimEnd().replace(countdown, '$1'));
  const headers = lines.flatMap((row, index) => row === header ? [index] : []);
  if (!headers.length) return undefined;
  const start = headers.at(-1)!;
  let last = lines.length - 1;
  while (last >= 0 && !lines[last]) last--;
  let rows = lines.slice(start, last + 1);
  const unknown = {kind: 'unknown' as const, rows: rows.slice(0, 40)};
  if (headers.length !== 1 || rows.length > 60) return unknown;
  const count = countRow.exec(rows[1]?.trim() ?? '');
  if (count && (Number(count[1]) === 1 ? count[2] === 'question' : count[2] === 'questions') &&
      openHint.test(rows[2]?.trim() ?? '') && rows.slice(3).filter(Boolean).length <= 8) {
    const seen = rows.slice(0, 3);
    return {kind: 'queue', count: Number(count[1]), rows: seen, signature: JSON.stringify(seen)};
  }
  // The captured expanded footer can wrap at phone width; accept only the observed complete key sequence.
  let foot = rows.length - 1;
  while (foot >= 0 && !/^ {2}enter submit\b/.test(rows[foot])) foot--;
  if (foot < 3) return unknown;
  let end = -1;
  for (let index = foot + 1; index <= rows.length; index++) {
    if (rows[index - 1] && rows.slice(index).filter(Boolean).length <= 2 &&
      footer.test(rows.slice(foot, index).map(row => row.trim()).join(' ').replace(/\s+/g, ' '))) end = index;
  }
  if (end < 0) return unknown;
  rows = rows.slice(0, end);
  const body = rows.slice(1, foot);
  const firstChoice = body.findIndex(row => choice.test(row));
  if (firstChoice < 0) {
    // A blank row separates the question from the input. A draft over several rows cannot be read back exactly (a wrap and a
    // typed newline look alike), so it is never submitted or cleared, only shown with the form's own navigation.
    let last = body.length - 1;
    while (last >= 0 && !body[last]) last--;
    let field = last;
    while (field > 0 && body[field - 1]) field--;
    const draft = body.slice(field, last + 1);
    if (field < 2 || !draft.every(row => /^ {2}\S/.test(row))) return unknown;
    const question = body.slice(0, field).map(row => row.trim()).filter(Boolean);
    const progress = /^\d+ of \d+$/.test(question[0] ?? '') ? question.shift() : undefined;
    if (!question.length) return unknown;
    const prompt = question.join(' '), details = progress ? [progress] : [];
    const value = draft.map(row => row.slice(2)).join('\n');
    return {kind: 'text', questionId: JSON.stringify([prompt, progress]), title: clip(prompt), body: details, ...(value === codexAsyncTextPlaceholder ? {} : {value}), ...(draft.length > 1 ? {wrapped: true} : {}), rows,
      signature: JSON.stringify([question, details, rows.slice(foot)])};
  }
  const prompt = body.slice(0, firstChoice).map(row => row.trim()).filter(Boolean);
  const progress = /^\d+ of \d+$/.test(prompt[0] ?? '') ? prompt.shift() : undefined;
  if (!prompt.length) return unknown;
  const items: {label: string; marked: boolean; number: number}[] = [];
  for (const row of body.slice(firstChoice)) {
    if (!row) continue;
    const match = choice.exec(row);
    if (match) items.push({marked: match[1] === '›', number: Number(match[2]), label: match[3]});
    else if (/^ {7,}\S/.test(row) && items.length) items[items.length - 1].label += ' ' + row.trim();
    else return unknown;
  }
  if (items.length < 2 || items.length > limits.options || items.some((item, index) => item.number !== index + 1) ||
      items.filter(item => item.marked).length !== 1) return unknown;
  const options = items.map(item => ({label: clip(item.label)}));
  const title = clip(prompt.join(' ')), details = progress ? [progress] : [];
  return {kind: 'choice', dialog: {title, body: details, options, highlighted: items.findIndex(item => item.marked), hint: [],
    noCancel: true, asyncQuestion: true, signature: JSON.stringify([prompt, details, items.map(item => item.label), rows.slice(foot)]), rows}};
}

/** A possible single-line edited Other. Only the host's visible-caret proof makes it editable. */
export function codexEditedOtherValue(dialog:LiftedDialog):string|undefined {
  const index=dialog.options.length-1,value=dialog.options[index]?.label;
  if(!dialog.asyncQuestion||dialog.highlighted!==index||!value||value==='Other (write an answer)'||/\p{Cc}/u.test(value)||value.trim()!==value)return undefined;
  const row=dialog.rows.indexOf(`  › ${index+1}. ${value}`),foot=dialog.rows.findIndex(line=>/^ {2}enter submit\b/.test(line));
  if(row<0||foot<=row||dialog.rows.slice(row+1,foot).some(Boolean))return undefined;
  return value;
}

/** A custom choice changes only the selected final Other row. An unrelated or wrapped screen is never a submit target. */
export function readCodexOtherEcho(before: LiftedDialog, text: string, rows: readonly string[]): {kind:'waiting'} | {kind:'changed'} | {kind:'ready';rows:readonly string[]} {
  const index=before.options.length-1, prefix=`  › ${index+1}. `, marker=prefix+'Other';
  const at=before.rows.indexOf(marker), now=readCodexAsyncScreen(rows);
  if (!before.asyncQuestion || before.highlighted!==index || before.options[index]?.label!=='Other' ||
      at<0 || before.rows.lastIndexOf(marker)!==at || now?.kind!=='choice' || now.dialog.highlighted!==index ||
      now.dialog.rows.length!==before.rows.length || !now.dialog.rows.every((row,i)=>i===at || row===before.rows[i])) return {kind:'changed'};
  const value=now.dialog.rows[at];
  if (!value.startsWith(prefix)) return {kind:'changed'};
  const edited=value.slice(prefix.length);
  return edited===text ? {kind:'ready',rows:now.dialog.rows} : edited==='Other' || (edited && text.startsWith(edited)) ? {kind:'waiting'} : {kind:'changed'};
}

/** Navigation is offered solely for the actions printed by the recognized expanded form. */
export function codexAsyncNavigation(rows:readonly string[]) {
  const foot=rows.findIndex(row=>/^ {2}enter submit\b/.test(row));
  const hint=rows.slice(foot).map(row=>row.trim()).join(' ').replace(/\s+/g,' ');
  if(foot<0 || !footer.test(hint)) return undefined;
  return {previous:hint.includes('prev question'),next:hint.endsWith('next question')};
}
