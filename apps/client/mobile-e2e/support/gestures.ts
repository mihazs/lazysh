import {$, browser} from '@wdio/globals';
import type {ChainablePromiseElement} from 'webdriverio';
import {inNative, inWebView} from './contexts';

/** Device pixels on the screen, the unit of the native touch pointer (the WebView reports CSS pixels). */
export interface ScreenPoint {x: number; y: number}

/** Moves one finger through real Android touch events: the system sees an edge swipe exactly as it would from a person. */
export function swipe(from: ScreenPoint, to: ScreenPoint, durationMs = 250) {
  return inNative(() => browser.action('pointer', {parameters: {pointerType: 'touch'}})
    .move({x: Math.round(from.x), y: Math.round(from.y)}).down().pause(30)
    .move({duration: durationMs, x: Math.round(to.x), y: Math.round(to.y)}).up().perform());
}

/** The size of the screen in device pixels. */
export const screenSize = () => inNative(() => browser.getWindowSize());

/** The element once the page has rendered it: right after a connect the terminal is not in the DOM yet, and `execute` does not wait for its argument. */
async function rendered(element: () => ChainablePromiseElement) {
  const node = element();
  await node.waitForExist({timeoutMsg: 'The element to measure was never rendered'});
  return node;
}

const nativeWebView = () => $('android=new UiSelector().className("android.webkit.WebView")', {strict: false});

function webBox(element: () => ChainablePromiseElement) {
  return inWebView(async () => browser.execute(node => {
    const {x, y, width, height} = node.getBoundingClientRect();
    const viewport = window.visualViewport;
    return {
      box: {x, y, width, height},
      ratio: window.devicePixelRatio,
      viewport: {height: viewport?.height ?? window.innerHeight, offsetTop: viewport?.offsetTop ?? 0},
    };
  }, await rendered(element)));
}

/** Map an unrounded WebView CSS box to physical screen pixels. */
function projectWebBox({box, ratio, viewport}: Awaited<ReturnType<typeof webBox>>, origin: ScreenPoint) {
  return {x: origin.x + box.x * ratio, y: origin.y + (box.y + viewport.offsetTop) * ratio, width: box.width * ratio, height: box.height * ratio};
}

/** Where a WebView element is on the screen in device pixels. Its lookup runs inside the WebView context. */
export async function screenBox(element: () => ChainablePromiseElement) {
  const measurement = await webBox(element);
  return projectWebBox(measurement, await inNative(() => nativeWebView().getLocation()));
}

/** Capture the projected element and the native accessibility extent during the same observation. */
export async function screenBoxGeometry(element: () => ChainablePromiseElement) {
  const measurement = await webBox(element);
  const native = await inNative(async () => browser.getElementRect(await nativeWebView().elementId));
  return {css: measurement, native, screen: projectWebBox(measurement, native)};
}

/** One real touch at a screen point in device pixels, as a finger tap: it focuses the element under it and raises the soft keyboard. */
export const tapAt = ({x, y}: ScreenPoint) => inNative(() => browser.execute('mobile: clickGesture', {x, y}));
/** Holds a finger down at a point for `ms`, then lifts it. */
export const holdAt = ({x, y}: ScreenPoint, ms: number) => inNative(() => browser.execute('mobile: longClickGesture', {x, y, duration: ms}));
