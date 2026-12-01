import {expect, mock, test} from 'bun:test';

// A WebView whose page renders its element only once the lookup has waited for it: a lookup that does not wait gets "wasn't found".
let rendered = false;
let context = 'NATIVE_APP';
const browser = {
  getContext: async () => context,
  switchContext: async (target: string | {title: string}) => { context = typeof target === 'string' ? target : 'WEBVIEW'; },
  execute: async (script: unknown, node?: unknown) => {
    if (node !== undefined) {
      if (!rendered) throw new Error('The element with selector "aria/Terminal for host" you are trying to pass into the execute method wasn\'t found');
      return {x: 10, y: 20, width: 30, height: 40};
    }
    return String(script).includes('devicePixelRatio') ? 2 : 0;
  },
  waitUntil: async (condition: () => Promise<boolean>) => { await condition(); },
  options: {waitforInterval: 1},
};
const $ = () => ({getLocation: async () => ({x: 1, y: 2})});
await mock.module('@wdio/globals', () => ({$, browser}));
const {screenBox} = await import('./gestures');

test('a lookup of an element the page has not rendered yet waits for it and then measures it on the screen', async () => {
  const element = () => ({waitForExist: async () => { rendered = true; }}) as never;
  expect(await screenBox(element)).toEqual({x: 21, y: 42, width: 60, height: 80});
});
