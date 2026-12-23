// @vitest-environment jsdom
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {mountTalkBackXterm} from './talkBackXterm';

describe('mountTalkBackXterm', () => {
  let host: HTMLElement, region: HTMLElement, dispose: () => void;
  const seen = async () => { await Promise.resolve(); return region.textContent; };
  // What xterm's AccessibilityManager does on each render and on each key press.
  const append = async (text: string) => { region.textContent += text; return seen(); };

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    const support = mountTalkBackXterm(host);
    dispose = () => support.dispose();
    // xterm creates its accessibility tree after the pane has mounted.
    host.innerHTML = '<div class="xterm-accessibility"><div class="live-region" aria-live="assertive"></div></div>';
    region = host.querySelector('.live-region')!;
  });
  afterEach(() => { dispose(); host.remove(); });

  it('leaves only the newest output in the region TalkBack reads out whole', async () => {
    expect(await append('tick 1\n')).toBe('tick 1\n');
    expect(await append('tick 2\ntick 3\n')).toBe('tick 2\ntick 3\n');
    expect(await append('tick 4\n')).toBe('tick 4\n');
    expect(await append('tick 4\n')).toBe('tick 4\n');
  });

  it('starts over after xterm clears the region on a key press', async () => {
    await append('ok\n');
    region.textContent = '';
    expect(await seen()).toBe('');
    expect(await append('ok\ndone\n')).toBe('ok\ndone\n');
  });

  it('marks the terminal for explore by touch and stops both on dispose', async () => {
    expect(host.hasAttribute('data-talkback')).toBe(true);
    dispose();
    expect(host.hasAttribute('data-talkback')).toBe(false);
    await append('one\n');
    expect(await append('two\n')).toBe('one\ntwo\n');
  });
});
