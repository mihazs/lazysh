import './WorkspaceToolsCarousel.css';
import {type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {ChevronLeft, ChevronRight} from 'lucide-react';
import {t, useUi} from './i18n/core';

export type WorkspaceToolPage = {id: string; title: string; content: ReactNode};

/** A mouse drag this far, mostly sideways, turns the page like a finger swipe does. */
const MOUSE_SWIPE = 48;
/** Scrolling that stops for this long has settled, where `scrollend` is unavailable. */
const SETTLE_MS = 120;
/** The longest a page turn may animate before it jumps to its page. */
const TURN_MS = 1000;

const motion = (): ScrollBehavior => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
const pageId = (id: string) => `workspace-tools-page-${id}`;
const tabId = (id: string) => `workspace-tools-tab-${id}`;
const pageKey = 'lazysh.workspaceTools.page';

/** The Workspace tools page last turned to, kept across reconnects and restarts. */
export function rememberedToolsPage() {
  try { return localStorage.getItem(pageKey) ?? undefined; } catch { return undefined; }
}
export function rememberToolsPage(id: string) {
  try { localStorage.setItem(pageKey, id); } catch { /* The sheet still opens on its first page. */ }
}

/**
 * Workspace tools as swipeable pages. Touch swipes use native scroll snapping; mouse
 * drags, the arrows, the page tabs and arrow keys move one page at a time. Only the
 * current page is interactive and exposed to assistive technology.
 */
export function WorkspaceToolsCarousel({pages, initialPage, onPageChange}: {
  pages: WorkspaceToolPage[];
  initialPage?: string;
  onPageChange?: (id: string) => void;
}) {
  useUi();
  const track = useRef<HTMLDivElement>(null);
  const tabs = useRef(new Map<string, HTMLButtonElement>());
  const [selected, setSelected] = useState(() => pages.find(page => page.id === initialPage)?.id ?? pages[0]?.id);
  const found = pages.findIndex(page => page.id === selected);
  /** When the selected page leaves the list, the page at its former position takes over. */
  const lastIndex = useRef(0);
  const current = found >= 0 ? found : Math.max(0, Math.min(lastIndex.current, pages.length - 1));
  lastIndex.current = current;
  const currentRef = useRef(current);
  currentRef.current = current;
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const changed = useRef(onPageChange);
  changed.current = onPageChange;
  const drag = useRef<{x: number; y: number} | null>(null);
  const suppressClick = useRef(false);
  const aligned = useRef(false);
  /**
   * A page turn started by a control, which slow frames and a late `scrollend` from an
   * earlier turn must not mistake for a swipe. Only arriving, its deadline or the user
   * taking over the scroll ends it.
   */
  const turning = useRef<{index: number} | null>(null);

  function select(next: number, focus = false) {
    const list = pagesRef.current;
    const index = Math.max(0, Math.min(list.length - 1, next));
    const page = list[index];
    if (!page) return;
    setSelected(page.id);
    changed.current?.(page.id);
    if (focus) tabs.current.get(page.id)?.focus();
  }

  function align(behavior: ScrollBehavior) {
    const node = track.current;
    if (!node || !node.clientWidth) return;
    const index = currentRef.current;
    const left = index * node.clientWidth;
    const atTarget = Math.abs(node.scrollLeft - left) < 1;
    if (atTarget && (!turning.current || turning.current.index === index)) return;
    // A newer selection can still need to cancel an earlier scroll when the offset has not moved.
    const scrollBehavior = atTarget ? 'auto' : behavior;
    const turn = scrollBehavior === 'smooth' ? {index} : null;
    turning.current = turn;
    if (node.scrollTo) node.scrollTo({left, behavior: scrollBehavior});
    else node.scrollLeft = left;
    // A WebView can drop a smooth scroll without one scroll event, or stop it short of its page.
    if (turn) window.setTimeout(() => {
      if (turning.current !== turn) return;
      turning.current = null;
      align('auto');
    }, TURN_MS);
  }

  /** Size the track to the page in view, blending two pages' heights while a turn passes between them. */
  function fit() {
    const node = track.current;
    if (!node || !node.clientWidth) return;
    const slides = node.children as HTMLCollectionOf<HTMLElement>;
    const position = Math.max(0, Math.min(slides.length - 1, node.scrollLeft / node.clientWidth));
    const from = Math.floor(position), to = Math.min(slides.length - 1, from + 1);
    const start = slides[from]?.offsetHeight ?? 0, end = slides[to]?.offsetHeight ?? start;
    const height = Math.ceil(start + (end - start) * (position - from));
    node.style.height = height > 0 ? `${height}px` : '';
  }

  // A page that leaves the list hands its place over without reporting a turn the user did not make.
  const shown = pages[current]?.id;
  useEffect(() => { if (shown && shown !== selected) setSelected(shown); }, [shown, selected]);

  // Fit the remembered page and reduced-motion turns before the browser can hit-test the new page.
  useLayoutEffect(() => {
    if (!aligned.current || motion() === 'auto') align('auto');
    aligned.current = true;
  }, [current]);
  useEffect(() => { if (motion() === 'smooth') align('smooth'); }, [current]);
  useLayoutEffect(fit);

  useEffect(() => {
    const node = track.current;
    if (!node) return;
    let timer = 0;
    let touching = false;
    const settle = () => {
      window.clearTimeout(timer);
      if (touching || !node.clientWidth) return;
      const index = Math.round(node.scrollLeft / node.clientWidth);
      const turn = turning.current;
      if (turn) {
        // Until the turn arrives or its deadline lands it, the scroll position does not name the page.
        if (index !== turn.index || Math.abs(node.scrollLeft - index * node.clientWidth) >= 1) return;
        turning.current = null;
      }
      if (index !== currentRef.current) select(index);
      else align('auto'); // A WebView can stop between snap points without changing the selected page.
    };
    const scroll = () => { fit(); window.clearTimeout(timer); timer = window.setTimeout(settle, SETTLE_MS); };
    // Scroll events may pause while a finger is still dragging the track.
    const touchStart = () => { touching = true; };
    const touchEnd = (event: TouchEvent) => {
      touching = event.touches.length > 0;
      if (!touching) scroll();
    };
    node.addEventListener('touchstart', touchStart, {passive: true});
    node.addEventListener('touchend', touchEnd, {passive: true});
    node.addEventListener('touchcancel', touchEnd, {passive: true});
    // A wheel or trackpad gesture takes the scroll over from a control's turn.
    const wheel = () => { turning.current = null; };
    node.addEventListener('scroll', scroll, {passive: true});
    node.addEventListener('scrollend', settle);
    node.addEventListener('wheel', wheel, {passive: true});
    // Only a width change moves the snap points; the track's own height comes from fit().
    let width = node.clientWidth, frame = 0;
    const observe = (callback: () => void) => typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(callback);
    const resize = observe(() => { if (node.clientWidth !== width) { width = node.clientWidth; align('auto'); } });
    // Refit a frame later so resizing the track never re-enters the observer loop that reported its pages.
    const content = observe(() => { window.cancelAnimationFrame(frame); frame = window.requestAnimationFrame(fit); });
    resize?.observe(node);
    for (const slide of Array.from(node.children)) content?.observe(slide);
    return () => {
      window.clearTimeout(timer);
      node.removeEventListener('scroll', scroll);
      node.removeEventListener('scrollend', settle);
      node.removeEventListener('wheel', wheel);
      node.removeEventListener('touchstart', touchStart);
      node.removeEventListener('touchend', touchEnd);
      node.removeEventListener('touchcancel', touchEnd);
      window.cancelAnimationFrame(frame);
      resize?.disconnect();
      content?.disconnect();
    };
  }, []);

  function keydown(event: KeyboardEvent<HTMLButtonElement>) {
    const target = {ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: pages.length - 1}[event.key];
    if (target === undefined) return;
    event.preventDefault();
    select(target, true);
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    // A finger or pen on the track takes the scroll over from a control's turn.
    if (event.pointerType !== 'mouse') turning.current = null;
    drag.current = event.pointerType === 'mouse' && event.button === 0 ? {x: event.clientX, y: event.clientY} : null;
  }

  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    drag.current = null;
    if (!start) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    if (Math.abs(dx) < MOUSE_SWIPE || Math.abs(dx) <= Math.abs(dy)) return;
    suppressClick.current = true;
    window.setTimeout(() => { suppressClick.current = false; });
    select(current + (dx < 0 ? 1 : -1));
  }

  const multiple = pages.length > 1;
  const page = pages[current];
  if (!page) return null;
  return (
    <section className="workspace-tools-carousel" aria-roledescription={t('workspaceToolsCarouselRole')} aria-label={t('workspaceToolsPages')}>
      <div className="workspace-tools-pager">
        <h3 className="workspace-tools-page-title" aria-live="polite">{page.title}</h3>
        {multiple && <>
          <button type="button" className="icon-button" aria-label={t('workspaceToolsPreviousPage')} disabled={current === 0} onClick={() => select(current - 1)}>
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <button type="button" className="icon-button" aria-label={t('workspaceToolsNextPage')} disabled={current === pages.length - 1} onClick={() => select(current + 1)}>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </>}
      </div>
      <div
        ref={track}
        className="workspace-tools-track"
        onPointerDown={pointerDown}
        onPointerUp={pointerUp}
        onPointerCancel={() => { drag.current = null; }}
        onClickCapture={event => { if (suppressClick.current) { event.preventDefault(); event.stopPropagation(); } }}
      >
        {pages.map((item, index) => {
          const hidden = index !== current;
          return <div
            key={item.id}
            id={pageId(item.id)}
            className="workspace-tools-page"
            data-tools-page={item.id}
            role={multiple ? 'tabpanel' : 'group'}
            aria-roledescription={t('workspaceToolsSlideRole')}
            aria-label={t('workspaceToolsPagePosition', {page: item.title, current: index + 1, count: pages.length})}
            aria-hidden={hidden || undefined}
            inert={hidden}
          >{item.content}</div>;
        })}
      </div>
      {multiple && <div className="workspace-tools-dots" role="tablist" aria-label={t('workspaceToolsPages')}>
        {pages.map((item, index) => <button
          key={item.id}
          ref={node => { if (node) tabs.current.set(item.id, node); else tabs.current.delete(item.id); }}
          type="button"
          role="tab"
          id={tabId(item.id)}
          aria-controls={pageId(item.id)}
          aria-selected={index === current}
          aria-label={item.title}
          tabIndex={index === current ? 0 : -1}
          onClick={() => select(index)}
          onKeyDown={keydown}
        ><span aria-hidden="true" /></button>)}
      </div>}
    </section>
  );
}
