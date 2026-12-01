import type {useProtectedInvoke} from './access';
import {parseHerdrObserved,type HerdrDestination} from './ChatTerminalInput';
import {LocalUiError} from './i18n/localError';

type Invoke = ReturnType<typeof useProtectedInvoke>;

/** Keep touch history requests separate from terminal input and ordinary mouse wheels. */
export async function observeHerdrHistory(invoke: Invoke, sessionId: string): Promise<HerdrDestination> {
  const destination = parseHerdrObserved(await invoke('herdr_chat', {sessionId, action:{kind:'observe'}}));
  if (!destination) throw new LocalUiError('unavailable');
  return destination;
}

export function scrollHerdrHistory(invoke: Invoke, sessionId: string, destination: HerdrDestination, x: number, y: number, lines: number) {
  return invoke('herdr_chat', {sessionId, action:{kind:'scroll_history', destination, x, y, lines}});
}
