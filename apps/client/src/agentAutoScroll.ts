/** The Agent view header scrolls its long title and its chips in a loop. Every timing lives here, so "5 seconds" can change in one place. */
export const DWELL_MS = 5000;
export const TWEEN_MS = 400;
export const IDLE_RESUME_MS = 10000;

/** Where a region rests, top to bottom: one whole-line page at a time, the last stop exactly at the end. Nothing overflows: `[0]`. */
export function scrollPlan(scrollHeight: number, clientHeight: number, lineHeight: number): number[] {
  const end = Math.floor(scrollHeight - clientHeight);
  if (!(end >= 1)) return [0];
  const page = Math.max(1, lineHeight > 0 ? Math.floor(clientHeight / lineHeight) * lineHeight || lineHeight : clientHeight);
  const stops = [0];
  for (let top = page; top < end; top += page) stops.push(top);
  return [...stops, end];
}

const interactions = ['pointerdown', 'touchstart', 'touchmove', 'wheel', 'keydown', 'focusin'];
const ease = (p: number) => p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) ** 2;

/**
 * One header region: keyboard focus and a name only while its text overflows, and (when `autoScroll`) the page-by-page loop. No React state is involved, so a tick commits nothing.
 * The loop rests, advances a page, rests at the end and returns to the top; any input, hover or focus hands the region to the user for IDLE_RESUME_MS; reduced motion and a hidden document stop it.
 */
export function watchRegion(node: HTMLElement, label: string, autoScroll: boolean) {
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const hover = window.matchMedia?.('(hover: hover)');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  const overflows = () => node.scrollHeight - node.clientHeight >= 1;
  const runnable = () => autoScroll && !reduce?.matches && !document.hidden && overflows();
  const stop = () => { clearTimeout(timer); if (frame !== undefined) cancelAnimationFrame(frame); timer = frame = undefined; };
  const schedule = (ms: number) => { clearTimeout(timer); timer = setTimeout(step, ms); };

  function tween(to: number) {
    const from = node.scrollTop;
    let start: number | undefined;
    const tick = (now: number) => {
      start ??= now;
      const progress = Math.min(1, (now - start) / TWEEN_MS);
      node.scrollTop = from + (to - from) * ease(progress);
      if (progress < 1) frame = requestAnimationFrame(tick);
      else { frame = undefined; schedule(DWELL_MS); }
    };
    frame = requestAnimationFrame(tick);
  }
  function step() {
    timer = undefined;
    if (!runnable()) return;
    if (node.matches(':focus-within') || (hover?.matches && node.matches(':hover'))) return schedule(IDLE_RESUME_MS);
    const top = node.scrollTop;
    tween(scrollPlan(node.scrollHeight, node.clientHeight, parseFloat(getComputedStyle(node).lineHeight)).find(stopAt => stopAt > top + 1) ?? 0);
  }
  const interrupt = () => { stop(); if (runnable()) schedule(IDLE_RESUME_MS); };
  const hoverIn = (event: PointerEvent) => { if (event.pointerType === 'mouse') interrupt(); };
  const nameIt = (on: boolean) => {
    if (on) { node.tabIndex = 0; node.setAttribute('role', 'group'); node.setAttribute('aria-label', label); return; }
    for (const name of ['tabindex', 'role', 'aria-label']) node.removeAttribute(name);
  };
  // Idempotent: a text-only update (the relative time) must not restart the rest.
  const refresh = () => {
    nameIt(overflows());
    if (!runnable()) stop();
    else if (timer === undefined && frame === undefined) schedule(DWELL_MS);
  };

  const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(refresh);
  resize?.observe(node);
  const mutation = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(refresh);
  mutation?.observe(node, {childList: true, characterData: true, subtree: true});
  for (const name of interactions) node.addEventListener(name, interrupt, {passive: true});
  node.addEventListener('pointerenter', hoverIn);
  reduce?.addEventListener?.('change', refresh);
  document.addEventListener('visibilitychange', refresh);
  refresh();

  return {
    /** A different title starts again at its top, without a tween. */
    restart() { stop(); node.scrollTop = 0; refresh(); },
    destroy() {
      stop();
      resize?.disconnect(); mutation?.disconnect();
      for (const name of interactions) node.removeEventListener(name, interrupt);
      node.removeEventListener('pointerenter', hoverIn);
      reduce?.removeEventListener?.('change', refresh);
      document.removeEventListener('visibilitychange', refresh);
      nameIt(false);
    },
  };
}
