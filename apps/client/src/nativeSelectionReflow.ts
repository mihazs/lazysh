import type {NativeCoreBridge} from './nativeCoreBridge';
import type {TerminalRange} from './terminalAdapter';
import {logicalOffset, reflowedCell} from './terminalSelectionAnchor';

type Ask = NonNullable<NativeCoreBridge['query']>;

/** One end of a selection as the core places it: how far into its logical line, and how many lines start above that line. */
export type EndAnchor = {offset: number; ordinal: number};

/**
 * Where each end of `range` sits in its logical line, asked of the core while the lines still wrap at `columns`
 * (#3667). The offset and the ordinal survive a re-wrap, which moves the rows but not the text or its place among
 * the lines.
 */
export const anchorSelection = (ask: Ask, range: TerminalRange, columns: number): Promise<EndAnchor[]> =>
  Promise.all([range.start, range.end].map(async cell => {
    const [line, ordinal] = await Promise.all([ask({kind: 'lineAt', row: cell.y}), ask({kind: 'lineOrdinal', row: cell.y})]);
    return {offset: logicalOffset(cell, line.start.y, columns), ordinal};
  }));

/** The cells the anchors name once the lines wrap at `columns`; `undefined` when a line is not there any more. */
export async function reflowedSelection(ask: Ask, [start, end]: EndAnchor[], columns: number): Promise<TerminalRange | undefined> {
  const [first, last] = await Promise.all([start, end].map(async ({offset, ordinal}) => {
    const line = await ask({kind: 'lineNth', ordinal});
    return line && reflowedCell(offset, line.start.y, columns);
  }));
  return first && last ? {start: first, end: last} : undefined;
}
