/** The files a shell command's own text says it writes, for a "changed" card on a call that carries no diff. Pure.
 * Only plain forms count: `>` and `>>` redirects, `tee`, `touch`, `rm`, `mv`, `cp` and `sed -i`. A path that depends on the shell
 * (`$VAR`, `*`, `~`, a subshell) is dropped, and so is every relative path after a `cd`, because it no longer names the agent's folder.
 * Also `perl -i`, a `git apply` heredoc patch, and the command inside `sh -c`, `xargs` and `find -exec`.
 * shortcut: no `-delete`, stdin file lists, patches read from a file or other heredoc bodies; add a form here only with a recorded command that needs it. */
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
    else if (name === 'perl' && /^-[a-zA-Z0-9]*[eE]$/.test(word)) { scripted = true; i++; }
    else if ((name === 'cp' || name === 'mv') && (flag === '-t' || flag === '--target-directory')) return undefined; // the target is not the last operand
  }
  return (name === 'sed' || name === 'perl') && !scripted ? out.slice(1) : out;
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const XARGS_VALUED = new Set(['-n', '-P', '-I', '-L', '-d', '-s', '-E', '-a', '-i']);
const EXEC_FLAGS = new Set(['-exec', '-execdir', '-ok', '-okdir']);
const PERL_IN_PLACE = /^-[pnlaw0-9]*i/;

/** The files a `git apply` heredoc patch touches: `+++ b/path` adds or edits, `+++ /dev/null` deletes the `--- a/path` before it. */
function patchFiles(body: string[], strip: boolean): ShellChange[] {
  const files: ShellChange[] = [];
  const clean = (name: string) => (strip ? name.replace(/^[ab]\//, '') : name).split('\t')[0];
  body.forEach((line, index) => {
    if (!line.startsWith('+++ ')) return;
    const target = clean(line.slice(4));
    if (target !== '/dev/null') files.push({path: target, gone: false});
    else if (body[index - 1]?.startsWith('--- ')) files.push({path: clean(body[index - 1].slice(4)), gone: true});
  });
  return files;
}

export function shellChanges(command: string): ShellChange[] {
  const found = new Map<string, boolean>();
  let moved = false;
  const add = (target: Word | undefined, gone = false) => {
    if (!target?.plain || !target.word || target.word.startsWith('/dev/') || (moved && !target.word.startsWith('/'))) return;
    found.set(target.word, gone); // the last operation on a path decides
  };

  /** One simple command; `xargs`, `sh -c` and `find -exec` hand the command they wrap back to it. `body` is a heredoc body, if any. */
  const run = (words: Word[], body: string[]): void => {
    while (words.length && (/^\w+=/.test(words[0].word) || WRAPPERS.has(words[0].word))) words.shift();
    const name = words[0]?.word.split('/').pop();
    const args = words.slice(1);
    if (name === 'cd' || name === 'pushd' || name === 'popd') { moved = true; return; }
    if (name === 'xargs') { // shortcut: the files come from stdin, so only operands written on the command line count
      let k = 0;
      while (k < args.length && args[k].word.startsWith('-') && args[k].word !== '--') k += XARGS_VALUED.has(args[k].word) ? 2 : 1;
      if (args[k]?.word === '--') k++;
      return run(args.slice(k), body);
    }
    if (name && SHELLS.has(name)) {
      const flag = args.findIndex(arg => /^-[a-z]*c$/.test(arg.word));
      const script = flag >= 0 ? args[flag + 1] : undefined;
      if (script?.plain) scan(script.word);
      return;
    }
    if (name === 'find') { // shortcut: `-delete` names no file; only the paths a `-exec` command writes explicitly are read
      for (let i = 0; i < args.length; i++) {
        if (!EXEC_FLAGS.has(args[i].word)) continue;
        const end = args.findIndex((arg, at) => at > i && (arg.word === '+' || arg.word === ';' || (!arg.plain && arg.word === '')));
        run(args.slice(i + 1, end < 0 ? undefined : end), body);
      }
      return;
    }
    if (name === 'git') {
      if (args[0]?.word !== 'apply' || args.some(arg => ['--check', '--stat', '--numstat', '--summary'].includes(arg.word))) return;
      const strip = !args.some(arg => arg.word === '-p0');
      patchFiles(body, strip).forEach(({path, gone}) => add({word: path, plain: true}, gone)); // shortcut: a patch read from a file names no path in the command
      return;
    }
    if (!name || !['rm', 'touch', 'tee', 'mv', 'cp', 'sed', 'perl'].includes(name)) return;
    const list = operands(args, name);
    const inPlace = name === 'sed' ? /^-[a-zA-Z]*i|^--in-place/ : PERL_IN_PLACE;
    if (!list || ((name === 'sed' || name === 'perl') && !args.some(arg => inPlace.test(arg.word)))) return;
    if (name === 'cp') { if (list.length >= 2) add(list.at(-1)); }
    else if (name !== 'mv' || list.length >= 2) list.forEach((operand, index) => add(operand, name === 'rm' || (name === 'mv' && index < list.length - 1)));
  };

  function scan(script: string): void {
    // shortcut: a heredoc body is read only as a `git apply` patch; for any other command only the line that opens it counts
    const heredoc = /<<-?\s*['"]?\w/.test(script);
    const lines = script.split('\n');
    const text = heredoc ? lines[0] : script;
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
      run(words, heredoc ? lines.slice(1) : []);
    }
  }

  scan(command);
  return [...found].map(([path, gone]) => ({path, gone}));
}
