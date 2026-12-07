import {useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject} from 'react';
import {useKeyboardInset} from './useKeyboardInset';

/**
 * The full-screen editor of the Agent composer. It is the same composer element in a CSS layer over the viewport, so the text, the caret,
 * the scroll, the history and every control are the ones already there; this only holds the open state, lets Escape and the
 * Android Back close it, keeps the page behind it out of reach and lifts it above a keyboard that covers it.
 */
export function useComposerExpand(box: RefObject<HTMLElement | null>, field: RefObject<HTMLTextAreaElement | null>) {
  const [expanded, setExpanded] = useState(false);
  const open = useRef(false);
  open.current = expanded;
  const focusField = useCallback(() => field.current?.focus({preventScroll: true}), [field]);
  const collapse = useCallback(() => {setExpanded(false); focusField();}, [focusField]);
  useKeyboardInset(box, expanded, '--composer-keyboard');
  useEffect(() => {
    const layer = box.current;
    if (!expanded || !layer) return;
    // The layer is the one modal dialog on top, as Modal is: the page behind it takes no focus or reading.
    const behind = [...(layer.parentElement?.children ?? [])].filter(item => item !== layer && !item.hasAttribute('inert'));
    for (const item of behind) item.setAttribute('inert', '');
    const back = (event: Event) => {
      if ([...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].at(-1) !== layer) return;
      event.preventDefault(); event.stopImmediatePropagation(); collapse();
    };
    window.addEventListener('lazysh-workspace-back', back, true);
    return () => {window.removeEventListener('lazysh-workspace-back', back, true); for (const item of behind) item.removeAttribute('inert');};
  }, [expanded, box, collapse]);
  return {
    expanded, collapse,
    /** For a caller that may hold an older render: closes the layer only if it is open (a send from it). */
    dismiss: () => {if (open.current) collapse();},
    expand: () => {setExpanded(true); focusField();},
    // A palette's own Escape stops here first, so Escape closes the layer only when nothing inside it took it.
    onKeyDown: (event: KeyboardEvent) => {
      if (expanded && event.key === 'Escape' && !event.nativeEvent.isComposing) {event.preventDefault(); event.stopPropagation(); collapse();}
    },
  };
}
