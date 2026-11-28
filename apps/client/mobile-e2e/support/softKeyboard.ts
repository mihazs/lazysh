import {browser} from '@wdio/globals';
import {inNative} from './contexts';
import {adbFor, imeWithHardKeyboard, setImeWithHardKeyboard} from './device';

/** TYPE_INPUT_METHOD of AccessibilityWindowInfo. */
const INPUT_METHOD_WINDOW = 2;

/** Whether the soft keyboard is on screen. */
export const keyboardShown = () => inNative(() => browser.isKeyboardShown());

/** The soft keyboard's top edge on the screen in device pixels, or null while no keyboard window is open. */
export async function keyboardTop(): Promise<number | null> {
  const windows = await inNative(() => browser.execute('mobile: listWindows', {filters: {type: INPUT_METHOD_WINDOW}, skipScreenshots: true})) as {rect: {y: number}}[];
  return windows.length ? Math.min(...windows.map(window => window.rect.y)) : null;
}

/**
 * Registers the hooks of a spec that measures the keyboard window itself. An emulator reports a hardware keyboard, and then Android
 * calls the keyboard shown without drawing it: no window exists to measure and a request to hide it is not honoured. The setting
 * is put back after the spec, and the device journal puts it back if the run dies first.
 */
export function withKeyboardWindow() {
  const adb = () => adbFor(process.env.ANDROID_SERIAL ?? '');
  let previous: string | undefined;
  before(async () => { previous = await imeWithHardKeyboard(adb()); await setImeWithHardKeyboard(adb(), '1'); });
  after(async () => { if (previous !== undefined) await setImeWithHardKeyboard(adb(), previous); });
}
