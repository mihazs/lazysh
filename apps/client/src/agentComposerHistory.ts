/** Prompts sent from the Agent view composer, per conversation, oldest first. Page lifetime only: a prompt can hold secrets. */
const sent = new Map<string, string[]>();
const LIMIT = 50;

export function rememberPrompt(key: string, text: string) {
  const list = (sent.get(key) ?? []).filter(item => item !== text);
  sent.set(key, [...list, text].slice(-LIMIT));
}
export const promptsOf = (key: string): readonly string[] => sent.get(key) ?? [];

/** What a conversation offers to recall: the prompts its transcript holds (typed in the terminal or before a reload) and the ones sent from here,
 * oldest first, each once at its latest place, bounded. */
export function mergePrompts(transcript: readonly string[], sentHere: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const newestFirst: string[] = [];
  for (const prompt of [...transcript, ...sentHere].reverse()) {
    if (!prompt || seen.has(prompt)) continue;
    seen.add(prompt);
    newestFirst.push(prompt);
  }
  return newestFirst.slice(0, LIMIT).reverse();
}

/** Where Up and Down stand: `index` is the recalled prompt, `null` when the composer holds the person's own text.
 * `stash` is the text the person had before the first step back, which stepping forward past the newest prompt gives back. */
export type Recall = Readonly<{index: number | null; text: string; stash?: string}>;

/** Up and Down walk the history only from an empty composer, or while the text is still exactly the recalled prompt,
 * so editing a recalled prompt or typing something new never loses the edit to a stray arrow key. */
export function recall(history: readonly string[], current: Recall, draft: string, direction: 'up' | 'down'): Recall | undefined {
  const walking = current.index !== null && draft === current.text;
  if (!walking && draft !== '') return;
  if (direction === 'up') {
    if (!history.length) return;
    const index = walking ? Math.max(0, current.index! - 1) : history.length - 1;
    return {...(walking ? current : {}), index, text: history[index]};
  }
  if (!walking) return;
  const index = current.index! + 1;
  return index >= history.length ? {index: null, text: current.stash ?? ''} : {...current, index, text: history[index]};
}

/** One step of the on-screen Older and Newer buttons, which (unlike the arrow keys) also start from text the person typed:
 * that text is stashed on the first step back and restored when stepping forward passes the newest prompt. */
export function step(history: readonly string[], current: Recall, draft: string, direction: 'older' | 'newer'): Recall | undefined {
  const walking = current.index !== null && draft === current.text;
  if (direction === 'newer') return walking ? recall(history, current, draft, 'down') : undefined;
  if (!history.length) return;
  const index = walking ? Math.max(0, current.index! - 1) : history.length - 1;
  return {index, text: history[index], stash: walking ? current.stash : draft};
}
