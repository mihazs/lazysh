/**
 * Where a row's text is faint (SGR 2, as an agent draws a suggested prompt), as the native core and the Herdr and Zellij screens report it: a string
 * with one character per cell (per character, on a host screen), `f` faint text, `t` other text, a space a blank, trailing blanks trimmed (#4121).
 * True when the columns hold text and all of it is faint, as `TerminalAdapter.readFaintRows` says.
 */
export function faintInInk(ink: string | undefined, columns?: {start: number; end: number}): boolean {
  const cells = (ink ?? '').slice(columns?.start, columns?.end);
  return cells.includes('f') && !cells.includes('t');
}
