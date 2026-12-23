import {vi} from 'vitest';

/** The display the window is on: `matchMedia` resolution queries tell their listeners when a move changes whether they match. */
export function displays(ratio = 1) {
  const queries = new Map<EventTarget, string>();
  vi.stubGlobal('devicePixelRatio', ratio);
  vi.stubGlobal('matchMedia', (media: string) => {
    const query = Object.assign(new EventTarget(), {media});
    queries.set(query, media);
    return query;
  });
  return {
    moveTo(next: number) {
      const before = `(resolution: ${window.devicePixelRatio}dppx)`;
      vi.stubGlobal('devicePixelRatio', next);
      for (const [query, media] of [...queries]) if (media === before) query.dispatchEvent(new Event('change'));
    },
  };
}
