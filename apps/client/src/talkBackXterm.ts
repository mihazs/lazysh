import type {Disposable} from './terminalAdapter';

/**
 * What Android TalkBack needs that xterm.js's screen-reader mode does not give it (#1329), for the
 * xterm.js terminal inside `host`:
 * - xterm appends to one live region until the next key press, and TalkBack reads the whole region
 *   again on every change, so steady output was repeated from the start: keep only the newest text.
 * - xterm's row tree takes no pointer events, so explore by touch found no row: the
 *   `data-talkback` rule in styles.css turns them on.
 */
export function mountTalkBackXterm(host: HTMLElement): Disposable {
  let region: Element | null = null, shown = '';
  // Mutation callbacks run before the next accessibility update, so TalkBack only ever sees the trimmed text.
  const observer = new MutationObserver(() => {
    const current = host.querySelector('.xterm-accessibility .live-region');
    if (current !== region) { region = current; shown = ''; }
    const text = region?.textContent ?? '';
    if (!region || text === shown) return;
    shown = shown && text.startsWith(shown) ? text.slice(shown.length) : text;
    if (shown !== text) region.textContent = shown;
  });
  observer.observe(host, {childList: true, characterData: true, subtree: true});
  host.setAttribute('data-talkback', '');
  return {dispose() { observer.disconnect(); host.removeAttribute('data-talkback'); }};
}
