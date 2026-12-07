import {accessSnapshot, subscribeAccess} from './access';

/** The newest messages of a conversation the Agent view has read, kept for this page's lifetime so that coming back to it
 * (another agent in Herdr, another session, a reconnect) shows the last known content at once while the host is asked again.
 * Memory only, never storage: a conversation can hold secrets, as the composer history does. An access-epoch change drops it. */
export type CachedConversation<M, A, Q, W, S> = Readonly<{messages: readonly M[]; older: boolean; activity?: A; queued: Q; work?: W; session?: S}>;
const LIMIT = 8;
export const CACHED_MESSAGES = 100;

const entries = new Map<string, CachedConversation<never, never, never, never, never>>();
/** The conversation each terminal's Agent view last found bound to its pane, so a revisit can start reading it while the binding is checked again. */
const bindings = new Map<string, unknown>();
let epoch = accessSnapshot().epoch;
subscribeAccess(() => {const next = accessSnapshot().epoch; if (next !== epoch) {entries.clear(); bindings.clear(); epoch = next;}});

export const conversationKey = (sessionId: string, source: {agent: string; path: string; reference?: true; transcriptSessionId?: string; herdr?: {herdrSession: string; paneId: string; terminalId: string}}, inlineImages: boolean) =>
  JSON.stringify([sessionId, source.agent, source.path, source.transcriptSessionId ?? null, source.reference ?? false, source.herdr ? [source.herdr.herdrSession, source.herdr.paneId, source.herdr.terminalId] : null, inlineImages]);

export function cachedConversation<M, A, Q, W, S>(key: string): CachedConversation<M, A, Q, W, S> | undefined {
  const found = entries.get(key);
  if (!found) return;
  // Least recently used goes first.
  entries.delete(key); entries.set(key, found);
  return found as unknown as CachedConversation<M, A, Q, W, S>;
}
export function rememberConversation<M, A, Q, W, S>(key: string, value: CachedConversation<M, A, Q, W, S>) {
  entries.delete(key);
  entries.set(key, {...value, messages: value.messages.slice(-CACHED_MESSAGES)} as unknown as CachedConversation<never, never, never, never, never>);
  while (entries.size > LIMIT) entries.delete(entries.keys().next().value!);
}
export const forgetConversations = () => {entries.clear(); bindings.clear();};
export const rememberBinding = (sessionId: string, binding: unknown) => {bindings.delete(sessionId); bindings.set(sessionId, binding); while (bindings.size > LIMIT) bindings.delete(bindings.keys().next().value!);};
export const forgetBinding = (sessionId: string) => bindings.delete(sessionId);
export const cachedBinding = <B>(sessionId: string) => bindings.get(sessionId) as B | undefined;
