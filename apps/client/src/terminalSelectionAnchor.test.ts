import {describe, expect, it} from 'vitest';
import {cellsBetween, logicalOffset, reflowedCell} from './terminalSelectionAnchor';

describe('selection anchors', () => {
  it('moves an endpoint to the same character when its line is wrapped at another width', () => {
    // 20 columns, the line starts at row 3: the cell (4, 5) is the 44th character.
    const offset = logicalOffset({x: 4, y: 5}, 3, 20);
    expect(offset).toBe(44);
    expect(reflowedCell(offset, 3, 10)).toEqual({x: 4, y: 7});
    expect(reflowedCell(offset, 8, 50)).toEqual({x: 44, y: 8});
    expect(reflowedCell(offset, 3, 20)).toEqual({x: 4, y: 5});
  });

  it('counts the cells between two endpoints at a width', () => {
    expect(cellsBetween({x: 5, y: 1}, {x: 2, y: 2}, 10)).toBe(7);
    expect(cellsBetween({x: 2, y: 1}, {x: 6, y: 1}, 10)).toBe(4);
  });
});
