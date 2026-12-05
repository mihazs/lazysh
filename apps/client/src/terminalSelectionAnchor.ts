import type {TerminalCell} from './terminalAdapter';

/**
 * A selection endpoint as a distance into its logical line (the soft-wrapped rows that start at `lineStart`), so it can
 * follow the text when a resize wraps the line to another width.
 */
export const logicalOffset = (cell: TerminalCell, lineStart: number, columns: number) => (cell.y - lineStart) * columns + cell.x;

/** The cell `offset` characters into the logical line that now starts at `lineStart`, wrapped at `columns`. */
export const reflowedCell = (offset: number, lineStart: number, columns: number): TerminalCell => ({x: offset % columns, y: lineStart + Math.floor(offset / columns)});

/** Cells from `start` to `end` in a grid `columns` wide: the length xterm.js' `select` takes. */
export const cellsBetween = (start: TerminalCell, end: TerminalCell, columns: number) => (end.y - start.y) * columns + end.x - start.x;
