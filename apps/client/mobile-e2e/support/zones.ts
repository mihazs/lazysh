/** What the system reserves at the edges, in device pixels, read from the window manager while the overlay is active. */
export interface SystemZones {left: number; right: number; bottomMandatory: number}

/**
 * The live gesture zones from `dumpsys window displays`. Android 13 names the insets sources `ITYPE_LEFT_GESTURES`,
 * `ITYPE_RIGHT_GESTURES` and `ITYPE_BOTTOM_MANDATORY_GESTURES`; API 36 uses typed sources with a sideHint.
 */
export function parseSystemZones(dump: string): SystemZones {
  // The top-level InsetsSource rows, not their repeated mSource copies, describe the live display.
  const sources = [...dump.matchAll(/^\s*InsetsSource id=\S+ type=(systemGestures|mandatorySystemGestures) frame=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\][^\n]* sideHint=(\w+)/gm)];
  if (sources.length) {
    const sides = sources.filter(row => row[1] === 'systemGestures');
    const bottom = sources.filter(row => row[1] === 'mandatorySystemGestures' && row[6] === 'BOTTOM');
    const width = (row: RegExpMatchArray) => Number(row[4]) - Number(row[2]);
    const height = (row: RegExpMatchArray) => Number(row[5]) - Number(row[3]);
    if (sides.length !== 2 || bottom.length !== 1 || height(bottom[0]) < 0) throw new Error('Incomplete Android gesture inset sources');
    const left = sides.find(row => row[6] === 'LEFT'), right = sides.find(row => row[6] === 'RIGHT');
    if (left && right && width(left) >= 0 && width(right) >= 0) return {left: width(left), right: width(right), bottomMandatory: height(bottom[0])};
    if (sides.every(row => row[6] === 'NONE' && width(row) === 0 && height(row) === 0)) return {left: 0, right: 0, bottomMandatory: height(bottom[0])};
    throw new Error('Android Back gesture sides are ambiguous');
  }
  const frame = (type: string) => {
    const match = new RegExp(`type=ITYPE_${type} frame=\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]`).exec(dump);
    if (!match) throw new Error(`dumpsys window shows no ${type} insets source: the format of this Android version is not read yet`);
    return match.slice(1).map(Number) as [number, number, number, number];
  };
  const [, , leftEdge] = frame('LEFT_GESTURES'), [rightStart, , rightEdge] = frame('RIGHT_GESTURES'), [, bottomStart, , bottomEdge] = frame('BOTTOM_MANDATORY_GESTURES');
  return {left: leftEdge, right: rightEdge - rightStart, bottomMandatory: bottomEdge - bottomStart};
}

/** The package of the window in front, from `dumpsys window displays` (`mCurrentFocus=Window{1a2b u0 package/Activity}`); undefined when nothing has the focus. */
export const parseFocusedPackage = (dump: string) => /mCurrentFocus=Window\{\S+ u\d+ ([\w.]+)\//.exec(dump)?.[1];
