/** The file changes a recorded edit call carries in its own input, as diff lines. Pure.
 * Claude Code's `Edit` and `MultiEdit` record the replaced and the new text, `Write` the whole file (Cursor, Amp, Droid, Kimi, Pi and Copilot CLI name their edit, create and delete tools or fields differently but carry the same texts), `NotebookEdit` the new cell source,
 * and a patch (`*** Update File:` blocks) or a unified diff (`--- a/x`, `+++ b/x`, `@@` hunks) is read as written.
 * A call whose input holds none of these has no diff card. */
import type {ToolCall} from './agentToolCall';

export type DiffLine = {kind: '+' | '-' | ' '; text: string};
export type FileOp = 'create' | 'edit' | 'delete' | 'rename';
/** `from` is the old path of a rename; `path` is always the file as it is after the change (or the deleted file). */
export type FileChange = {path: string; op: FileOp; from?: string; lines: DiffLine[]; added: number; removed: number};

const CONTEXT = 2;
const split = (text: string) => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));

/** The lines of one replacement: the lines both texts share at the start and the end are context, the rest is removed and added.
 * shortcut: no line matching inside the changed middle, which is as small as the agent's own old and new strings; use a real diff if a call ever carries whole files. */
export function replacement(before: string, after: string): DiffLine[] {
  const old = split(before), now = split(after);
  let head = 0;
  while (head < old.length && head < now.length && old[head] === now[head]) head++;
  let foot = 0;
  while (foot < old.length - head && foot < now.length - head && old[old.length - 1 - foot] === now[now.length - 1 - foot]) foot++;
  return [
    ...old.slice(Math.max(0, head - CONTEXT), head).map(text => ({kind: ' ' as const, text})),
    ...old.slice(head, old.length - foot).map(text => ({kind: '-' as const, text})),
    ...now.slice(head, now.length - foot).map(text => ({kind: '+' as const, text})),
    ...old.slice(old.length - foot, old.length - foot + CONTEXT).map(text => ({kind: ' ' as const, text})),
  ];
}

const str = (value: unknown) => (typeof value === 'string' ? value : undefined);
const change = (path: string, lines: DiffLine[], op: FileOp = 'edit', from?: string): FileChange => ({path, op, from, lines, added: lines.filter(line => line.kind === '+').length, removed: lines.filter(line => line.kind === '-').length});

const PATCH_OPS = {Add: 'create', Update: 'edit', Delete: 'delete'} as const;

function patches(text: string): FileChange[] {
  const files: {path: string; op: FileOp; from?: string; lines: DiffLine[]}[] = [];
  for (const line of text.split('\n')) {
    const file = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(line), move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (file) files.push({path: file[2].trim(), op: PATCH_OPS[file[1] as keyof typeof PATCH_OPS], lines: []});
    else if (move && files.length) Object.assign(files.at(-1)!, {op: 'rename', from: files.at(-1)!.path, path: move[1].trim()});
    else if (files.length && /^[+\- ]/.test(line)) files.at(-1)!.lines.push({kind: line[0] as DiffLine['kind'], text: line.slice(1)});
  }
  return files.map(file => change(file.path, file.lines, file.op, file.from));
}

const NONE = '/dev/null';

/** Git quotes unusual path bytes using C escapes and octal UTF-8. Reject invalid encodings rather than naming another file. */
function gitPath(value: string): string | undefined {
  if (!value.startsWith('"')) return value && !value.includes('\0') ? value : undefined;
  if (!value.endsWith('"') || value.length < 2) return;
  const input = value.slice(1, -1), bytes: number[] = [], encoder = new TextEncoder();
  const escapes: Record<string, number> = {a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92};
  for (let at = 0; at < input.length;) {
    if (input[at] !== '\\') {
      if (input[at] === '"') return;
      const point = input.codePointAt(at)!;
      bytes.push(...encoder.encode(String.fromCodePoint(point))); at += point > 0xffff ? 2 : 1;
      continue;
    }
    const escape = input[++at];
    if (escape && Object.hasOwn(escapes, escape)) {bytes.push(escapes[escape]); at++; continue;}
    const octal = input.slice(at, at + 3);
    if (!/^[0-3][0-7]{2}$/.test(octal)) return;
    bytes.push(parseInt(octal, 8)); at += 3;
  }
  try {
    const path = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(new Uint8Array(bytes));
    return path && !path.includes('\0') ? path : undefined;
  } catch {return;}
}

const unprefix = (name: string) => {
  const quoted = name.startsWith('"') ? /^("(?:\\.|[^"\\])*")(?:\t.*)?$/.exec(name)?.[1] : name.replace(/\t.*$/, '');
  return quoted === undefined ? undefined : gitPath(quoted)?.replace(/^[ab]\//, '');
};

/** One `--- old` / `+++ new` pair per file; each hunk's own line counts say where it ends, so a removed line that starts with `-- ` is not a header. */
function unifiedDiff(text: string): FileChange[] {
  const rows = text.split('\n'), files: FileChange[] = [];
  for (let at = 0; at < rows.length; at++) {
    if (rows[at].startsWith('diff --git ')) {
      let end = at + 1;
      while (end < rows.length && !rows[end].startsWith('diff --git ')) end++;
      const section = rows.slice(at + 1, end), from = section.filter(row => row.startsWith('rename from ')), to = section.filter(row => row.startsWith('rename to '));
      if (section.includes('similarity index 100%') && from.length === 1 && to.length === 1 && !section.some(row => row.startsWith('--- ') || row.startsWith('+++ ') || row.startsWith('@@ '))) {
        const old = gitPath(from[0].slice(12)), path = gitPath(to[0].slice(10));
        if (old && path && old !== path) files.push(change(path, [], 'rename', old));
      }
    }
    const head = /^--- (.+)$/.exec(rows[at]), next = /^\+\+\+ (.+)$/.exec(rows[at + 1] ?? '');
    if (!head || !next) continue;
    const [before, after] = [head[1], next[1]], lines: DiffLine[] = [];
    for (at += 2; at < rows.length; at++) {
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(rows[at]);
      if (!hunk) break;
      if (lines.length) lines.push({kind: ' ', text: '…'});
      let [old, now] = [Number(hunk[1] ?? 1), Number(hunk[2] ?? 1)];
      while ((old > 0 || now > 0) && at + 1 < rows.length) {
        const row = rows[++at];
        if (row.startsWith('\\')) continue;
        const kind = row[0] === '+' || row[0] === '-' ? row[0] : ' ';
        if (kind !== '+') old--;
        if (kind !== '-') now--;
        lines.push({kind, text: row.slice(1)});
      }
    }
    at--;
    const [from, path] = [unprefix(before), unprefix(after)];
    if (!from || !path) continue;
    files.push(from === NONE ? change(path, lines, 'create') : path === NONE ? change(from, lines, 'delete') : from !== path ? change(path, lines, 'rename', from) : change(path, lines));
  }
  return files;
}

export function fileChanges(call: ToolCall): FileChange[] {
  if (call.kind !== 'edit') return [];
  const {input} = call;
  const path = str(input.file_path) ?? str(input.filePath) ?? str(input.path) ?? str(input.notebook_path) ?? '';
  if (call.name.toLowerCase() === 'str_replace_based_edit_tool' && input.command !== 'str_replace') {
    if (call.status !== 'ok' || !path) return [];
    const text = input.command === 'create' ? str(input.file_text) : input.command === 'insert' && Number.isSafeInteger(input.insert_line) && (input.insert_line as number) >= 0 ? str(input.insert_text) : undefined;
    return text === undefined ? [] : [change(path, split(text).map(text => ({kind: '+' as const, text})), input.command === 'create' ? 'create' : 'edit')];
  }
  const name = call.name.toLowerCase();
  if (name === 'delete' || name === 'delete_file') return call.status === 'ok' && path ? [change(path, [], 'delete')] : [];
  const patch = str(input.command) ?? str(input.input) ?? str(input.patch) ?? str(input.patchText) ?? str(input.diff) ?? str(input.unified_diff);
  if (patch?.includes('*** Begin Patch') || patch?.includes('*** Update File:')) return patches(patch);
  const unified = patch ? unifiedDiff(patch) : [];
  if (unified.length) return unified;
  // Kimi's StrReplaceFile carries `edit` as one {old, new} object or a list of them.
  const edits = Array.isArray(input.edits) ? input.edits : Array.isArray(input.edit) ? input.edit : input.edit ? [input.edit] : [input];
  const replaced = edits.flatMap(edit => {
    if (!edit || typeof edit !== 'object' || Array.isArray(edit)) return [];
    const row = edit as Record<string, unknown>, before = str(row.old_string) ?? str(row.old_str) ?? str(row.oldString) ?? str(row.oldText) ?? str(row.old), after = str(row.new_string) ?? str(row.new_str) ?? str(row.newString) ?? str(row.newText) ?? str(row.new);
    return before !== undefined && after !== undefined ? [replacement(before, after)] : [];
  });
  if (replaced.length) return [change(path, replaced.flatMap((lines, index) => (index ? [{kind: ' ' as const, text: '…'}, ...lines] : lines)))];
  const written = str(input.content) ?? str(input.contents) ?? str(input.file_text) ?? str(input.new_source);
  // A whole-file write is a create only when the tool says so (Claude Code: "File created successfully"); an overwrite is an edit.
  return written !== undefined ? [change(path, split(written).map(text => ({kind: '+' as const, text})), name === 'create' || name === 'create_file' || /\bcreated\b/i.test(call.output ?? '') ? 'create' : 'edit')] : [];
}
