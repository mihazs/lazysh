import {clip, lastWhere, rule, unliftable, type Lift} from './agentDialogLift';

/** Claude Code 2.1.354's `/release-notes` (`src/test/agentDialogs/claude-2.1.354-release-notes*.txt`): a `Changelog` list of versions, and the page Enter opens for one, whose `❯` moves over
 * its notes. Both say how many rows the pane leaves out. Typing searches the notes: a search box that holds text, or has the keyboard, has another footer and stays read-only. */
const listFooter = /^(?:↑\/↓ to navigate · )?enter to view · esc to close$/;
const versionFooter = /^(?:↑\/↓ to navigate · )?esc to go back$/;
const hidden = /^ {4}([↑↓]) [1-9]\d* more$/;
const versionRow = /^ {2}(❯| ) (\d+\.\d+\.\d+) +(\S.*)$/;
const noteRow = /^ {2}(❯| ) ● (\S.*)$/;

export function liftClaudeChangelog(screen: readonly string[]): Lift | undefined {
  const lines = screen.map(line => line.trimEnd());
  const end = lastWhere(lines, line => listFooter.test(line.trim()) || versionFooter.test(line.trim()));
  const top = lastWhere(lines, (line, index) => index < end && rule.test(line.trim()));
  const titleRow = lines.findIndex((line, index) => index > top && !!line);
  if (end < 0 || top < 0 || lines[titleRow] !== '  Changelog' || lines.slice(end + 1).filter(Boolean).length > 2) return undefined;
  const [head = '', ...content] = lines.slice(titleRow + 1, end).join('\n').replace(/^\n+/, '').split('\n');
  const list = head === '  ⌕ type to search' && listFooter.test(lines[end].trim());
  const version = versionFooter.test(lines[end].trim()) ? /^ {2}(\d+\.\d+\.\d+)$/.exec(head)?.[1] : undefined;
  // A pick carries at most 100 exact rows through both tmux and managed Herdr.
  if ((!list && !version) || end - titleRow >= 100) return unliftable;
  const options: {label: string; detail?: string}[] = [], body: string[] = [];
  const listScroll = {previous: false, next: false};
  let highlighted = -1, heading = '', wraps = false;
  for (const line of content) {
    const direction = hidden.exec(line)?.[1];
    const row = (list ? versionRow : noteRow).exec(line);
    if (row) {
      if (row[1] === '❯') {if (highlighted >= 0) return unliftable; highlighted = options.length;}
      options.push(list ? {label: row[2], detail: clip(row[3])} : {label: clip(row[2]), ...(heading ? {detail: heading} : {})});
    } else if (direction) listScroll[direction === '↑' ? 'previous' : 'next'] = true;
    else if (wraps && /^ {6}\S/.test(line)) options[options.length - 1].label = clip(`${options[options.length - 1].label} ${line.trim()}`);
    else if (!list && /^ {4}[A-Z]/.test(line)) heading = clip(line.trim());
    else if (list && line && (body.length || line.startsWith('  Some versions may be missing.'))) body.push(clip(line.trim()));
    else if (line) return unliftable;
    wraps = !list && (!!row || (wraps && /^ {6}\S/.test(line)));
  }
  if (highlighted < 0 || body.length > 4) return unliftable;
  const title = list ? 'Changelog' : `Changelog ${version}`, hint = [lines[end].trim()];
  return {kind: 'dialog', dialog: Object.freeze({
    id: list ? 'release-notes' : 'claude-release-notes-version', ...(list ? {} : {browse: true as const}), title, body, options: Object.freeze(options), highlighted, hint, listScroll,
    signature: JSON.stringify([title, body, options, hint, listScroll]), rows: Object.freeze(lines.slice(titleRow, end + 1)),
  })};
}
