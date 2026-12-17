/** The files a shell command's own text says it writes, for a "changed" card on a call that carries no diff. Pure.
 * Only plain forms count: `>` and `>>` redirects, `tee`, `touch`, `rm`, `mv`, `cp` and `sed -i`. A path that depends on the shell
 * (`$VAR`, `*`, `~`, a subshell) is dropped, and so is every relative path after a `cd`, because it no longer names the agent's folder.
 * shortcut: no `sh -c`, `xargs`, heredoc bodies, `find -exec`, `perl -i` or `git apply`; add a form here only with a recorded command that needs it. */
export type ShellChange = {path: string; gone: boolean};

type Token = {op: string} | {word: string; plain: boolean};
const OPERATORS = ['&&', '||', '&>', '>>', '>|', ';', '|', '&', '>', '<', '\n', '(', ')'];

function tokenize(command: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < command.length) {
    const c = command[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    const op = OPERATORS.find(candidate => command.startsWith(candidate, i));
    if (op) {
      i += op.length;
      if ((op === '>' || op === '>>') && command[i] === '&') { // `2>&1`: a descriptor copy, not a file
        i++; while (i < command.length && /\w/.test(command[i])) i++;
        continue;
      }
      tokens.push({op});
      continue;
    }
    let word = '', plain = true, quoted = false;
    while (i < command.length && !' \t'.includes(command[i]) && !OPERATORS.some(candidate => command.startsWith(candidate, i))) {
      const d = command[i];
      if (d === "'" || d === '"') {
        const end = command.indexOf(d, i + 1);
        if (end < 0) return tokens; // unterminated quote: stop rather than guess
        const inner = command.slice(i + 1, end);
        if (d === '"' && /[$`\\]/.test(inner)) plain = false;
        word += inner; quoted = true; i = end + 1;
      } else if (d === '\\') { plain = false; i += 2; }
      else {
        if (/[$`*?[\]{}~!]/.test(d)) plain = false;
        word += d; i++;
      }
    }
    // `2>err.log`: the descriptor number belongs to the redirect
    if (!quoted && /^\d+$/.test(word) && command[i] === '>') continue;
    tokens.push({word, plain});
  }
  return tokens;
}

type Word = {word: string; plain: boolean};
const WRAPPERS = new Set(['sudo', 'command', 'builtin', 'nohup', 'time']);
const SED_SCRIPT = ['-e', '-f', '--expression', '--file'];
const SEPARATORS = ['&&', '||', ';', '|', '&', '\n', '(', ')'];
const REDIRECTS = ['>', '>>', '>|', '&>'];

/** The non-option words of one command; undefined when the form is not one this reader understands. */
function operands(args: Word[], name: string): Word[] | undefined {
  const out: Word[] = [];
  let options = true, scripted = false;
  for (let i = 0; i < args.length; i++) {
    const {word} = args[i];
    if (options && word === '--') { options = false; continue; }
    if (!options || !word.startsWith('-') || word === '-') { out.push(args[i]); continue; }
    const flag = word.split('=')[0];
    if (name === 'sed' && SED_SCRIPT.includes(flag)) { scripted = true; if (!word.includes('=')) i++; }
    else if ((name === 'cp' || name === 'mv') && (flag === '-t' || flag === '--target-directory')) return undefined; // the target is not the last operand
  }
  return name === 'sed' && !scripted ? out.slice(1) : out;
}

export function shellChanges(command: string): ShellChange[] {
  // shortcut: a heredoc body is not parsed, so only the command line that opens it counts; read the body when a recorded command needs it
  const text = /<<-?\s*['"]?\w/.test(command) ? command.split('\n')[0] : command;
  const found = new Map<string, boolean>();
  let moved = false;
  const add = (target: Word | undefined, gone = false) => {
    if (!target?.plain || !target.word || target.word.startsWith('/dev/') || (moved && !target.word.startsWith('/'))) return;
    found.set(target.word, gone); // the last operation on a path decides
  };
  const segments: Token[][] = [[]];
  for (const token of tokenize(text)) {
    if ('op' in token && SEPARATORS.includes(token.op)) segments.push([]);
    else segments.at(-1)!.push(token);
  }
  for (const tokens of segments) {
    const words: Word[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (!('op' in token)) words.push(token);
      else if (REDIRECTS.includes(token.op)) { const target = tokens[++i]; if (target && 'word' in target) add(target); }
      else if (token.op === '<') i++;
    }
    while (words.length && (/^\w+=/.test(words[0].word) || WRAPPERS.has(words[0].word))) words.shift();
    const name = words[0]?.word.split('/').pop();
    if (name === 'cd' || name === 'pushd' || name === 'popd') { moved = true; continue; }
    if (!name || !['rm', 'touch', 'tee', 'mv', 'cp', 'sed'].includes(name)) continue;
    const args = words.slice(1), list = operands(args, name);
    if (!list || (name === 'sed' && !args.some(arg => /^-[a-zA-Z]*i|^--in-place/.test(arg.word)))) continue;
    if (name === 'cp') { if (list.length >= 2) add(list.at(-1)); }
    else if (name !== 'mv' || list.length >= 2) list.forEach((operand, index) => add(operand, name === 'rm' || (name === 'mv' && index < list.length - 1)));
  }
  return [...found].map(([path, gone]) => ({path, gone}));
}
