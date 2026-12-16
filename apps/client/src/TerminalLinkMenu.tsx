import {useEffect, useId, useLayoutEffect, useRef, useState} from 'react';
import {t, useUi} from './i18n/core';
import './TerminalLinkMenu.css';

/**
 * What a held or right-clicked URL in the terminal offers. The full address is the header, so the user sees exactly what
 * they open. On a phone it is a sheet over the visual viewport's bottom edge (above an open soft keyboard) that never takes
 * focus from the terminal; elsewhere it is a popover at the pointer that takes focus and gives it back when closed.
 */
export default function TerminalLinkMenu({url, x, y, sheet, onCopy, onOpen, onOpenHost, onClose}: {
  url: string; x: number; y: number; sheet: boolean;
  onCopy: () => void; onOpen: () => void; onOpenHost?: () => void; onClose: (restoreFocus: boolean) => void;
}) {
  useUi();
  const root = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [place, setPlace] = useState<{left: number; top: number} | null>(null);
  const [inset, setInset] = useState(0);
  const placed = place !== null;
  // The popover opens at the pointer, flipped and clamped so every edge stays on screen.
  useLayoutEffect(() => {
    if (sheet) return;
    const position = () => {
      const box = root.current?.getBoundingClientRect();
      if (!box) return;
      const edge = 8;
      const bottom = window.innerHeight - box.height - edge;
      setPlace({
        left: Math.max(edge, Math.min(x, window.innerWidth - box.width - edge)),
        top: Math.max(edge, Math.min(y > bottom ? y - box.height : y, bottom)),
      });
    };
    position();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [sheet, x, y, url]);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!sheet || !viewport) return;
    const follow = () => setInset(Math.max(0, window.innerHeight - viewport.offsetTop - viewport.height));
    follow();
    viewport.addEventListener('resize', follow); viewport.addEventListener('scroll', follow);
    return () => { viewport.removeEventListener('resize', follow); viewport.removeEventListener('scroll', follow); };
  }, [sheet]);
  // Only once it is placed: a hidden element cannot take focus.
  useEffect(() => { if (!sheet && placed) root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus(); }, [sheet, placed]);
  // A press elsewhere, Escape or a key meant for the terminal closes it; a key inside the menu is the menu's own.
  useEffect(() => {
    const outside = (event: Event) => !(event.target instanceof Node && root.current?.contains(event.target));
    const press = (event: Event) => { if (outside(event)) onClose(false); };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(true); }
      else if (outside(event)) onClose(false);
    };
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', press, true); document.removeEventListener('keydown', key, true); };
  }, [onClose]);
  const act = (action: () => void) => () => { action(); onClose(!sheet); };
  const move = (event: React.KeyboardEvent) => {
    const items = [...root.current!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    items[(next + items.length) % items.length].focus();
  };
  // The sheet must leave focus where it is, or the soft keyboard closes and the terminal moves.
  const keepFocus = sheet ? (event: React.SyntheticEvent) => event.preventDefault() : undefined;
  return <div ref={root} className="terminal-link-menu" data-sheet={sheet || undefined} style={sheet ? {bottom: inset} : place ?? {left: x, top: y, visibility: 'hidden'}}>
    <p id={titleId} className="terminal-link-url">{url}</p>
    <div role="menu" aria-labelledby={titleId} onKeyDown={move}>
      <button type="button" role="menuitem" onMouseDown={keepFocus} onPointerDown={keepFocus} onClick={act(onCopy)}>{t('terminalLinkCopy')}</button>
      <button type="button" role="menuitem" onMouseDown={keepFocus} onPointerDown={keepFocus} onClick={act(onOpen)}>{t('terminalLinkOpen')}</button>
      {onOpenHost && <button type="button" role="menuitem" onMouseDown={keepFocus} onPointerDown={keepFocus} onClick={act(onOpenHost)}>{t('terminalLinkOpenHost')}</button>}
    </div>
  </div>;
}
