/** The Agent view header scrolls its long title and its chips in a loop. Every timing lives here, so "5 seconds" can change in one place. */
export const DWELL_MS = 5000;
export const TWEEN_MS = 400;
export const IDLE_RESUME_MS = 10000;

/** Where a region rests, start to end: one whole visible width at a time, the last stop exactly at the end. Nothing overflows: `[0]`. */
export function scrollPlan(scrollWidth: number, clientWidth: number): number[] {
  const end = Math.floor(scrollWidth - clientWidth);
  if (!(end >= 1)) return [0];
  const page = Math.max(1, clientWidth);
  const stops = [0];
  for (let left = page; left < end; left += page) stops.push(left);
  return [...stops, end];
}

const interactions = ['pointerdown', 'touchstart', 'touchmove', 'wheel', 'keydown', 'focusin'];
const ease = (p: number) => p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) ** 2;

/**
 * One header region: keyboard focus and a name only while its text overflows, and (when `autoScroll`) the page-by-page loop. No React state is involved, so a tick commits nothing.
 * The loop rests, advances a page, rests at the end and returns to the start; any input, hover or focus hands the region to the user for IDLE_RESUME_MS; reduced motion and a hidden document stop it.
 */
export function watchRegion(node: HTMLElement, label: string, autoScroll: boolean) {
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const hover = window.matchMedia?.('(hover: hover)');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  const overflows = () => node.scrollWidth - node.clientWidth >= 1;
  // scrollLeft runs negative in a right-to-left region; every offset below is the distance from the start edge.
  const sign = () => getComputedStyle(node).direction === 'rtl' ? -1 : 1;
  const runnable = () => autoScroll && !reduce?.matches && !document.hidden && overflows();
  const stop = () => { clearTimeout(timer); if (frame !== undefined) cancelAnimationFrame(frame); timer = frame = undefined; };
  const schedule = (ms: number) => { clearTimeout(timer); timer = setTimeout(step, ms); };

  function tween(to: number) {
    const direction = sign();
    const from = node.scrollLeft * direction;
    let start: number | undefined;
    const tick = (now: number) => {
      start ??= now;
      const progress = Math.min(1, (now - start) / TWEEN_MS);
      node.scrollLeft = direction * (from + (to - from) * ease(progress));
      if (progress < 1) frame = requestAnimationFrame(tick);
      else { frame = undefined; schedule(DWELL_MS); }
    };
    frame = requestAnimationFrame(tick);
  }
  function step() {
    timer = undefined;
    if (!runnable()) return;
    if (node.matches(':focus-within') || (hover?.matches && node.matches(':hover'))) return schedule(IDLE_RESUME_MS);
    const left = node.scrollLeft * sign();
    tween(scrollPlan(node.scrollWidth, node.clientWidth).find(stopAt => stopAt > left + 1) ?? 0);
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
    /** A different title starts again at its start, without a tween. */
    restart() { stop(); node.scrollLeft = 0; refresh(); },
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
