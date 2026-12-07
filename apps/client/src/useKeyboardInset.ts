import {useEffect, type RefObject} from 'react';

/**
 * WebKit keeps the layout viewport under the soft keyboard and shrinks only the visual viewport: sets `property` on the element to
 * the part of it the keyboard covers, so a sheet reserves that room. Android resizes the web view itself, so it stays 0px there.
 */
export function useKeyboardInset(element: RefObject<HTMLElement | null>, enabled: boolean, property: string) {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport || !enabled) return;
    let frameId = 0;
    const update = () => {
      const node = element.current;
      if (!node) return;
      const covered = Math.max(0, Math.round(node.getBoundingClientRect().bottom - (viewport.offsetTop + viewport.height)));
      node.style.setProperty(property, `${covered}px`);
    };
    const schedule = () => {cancelAnimationFrame(frameId); frameId = requestAnimationFrame(update);};
    update();
    viewport.addEventListener('resize', schedule); viewport.addEventListener('scroll', schedule);
    return () => {cancelAnimationFrame(frameId); viewport.removeEventListener('resize', schedule); viewport.removeEventListener('scroll', schedule);};
  }, [element, enabled, property]);
}
