/** Keep the pre-existing deadline while recording whether session deletion settled. */
export async function staleSessionOutcome(session: {deleteSession: () => Promise<unknown>} | undefined, timeout = 5000) {
  if (!session) return 'absent' as const;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      session.deleteSession().then(() => 'completed' as const, () => 'rejected' as const),
      new Promise<'timed-out'>(resolve => { timer = setTimeout(() => resolve('timed-out'), timeout); }),
    ]);
  } finally { clearTimeout(timer); }
}

/** A zombie leader can still have exiting threads that own the single-instance name; a new application would forward to it and never open a WebDriver session. */
export async function applicationRetired(killed: {start: string}, current: {start: string; state: string} | undefined, nameOwned: () => Promise<boolean>) {
  if (current?.start === killed.start && !['Z', 'X'].includes(current.state)) return undefined;
  return await nameOwned() ? undefined : true;
}

/** Fixed labels and bounded elapsed time prevent driver output or session data entering the log. */
export async function observeRelaunch<T>(phase: 'retirement' | 'stale-session' | 'new-session-and-owner', action: () => Promise<T>): Promise<T> {
  const started = performance.now();
  let outcome = 'failed';
  try { const value = await action(); outcome = 'completed'; return value; }
  finally {
    try { console.info(`Owned GUI relaunch: phase=${phase}; outcome=${outcome}; elapsedMs=${Math.min(60000, Math.max(0, Math.round(performance.now() - started)))}`); }
    catch { /* A diagnostic cannot replace the test result. */ }
  }
}

type SessionOpenSample = {
  tauriDriver: boolean;
  webKitDriver: boolean;
  application: boolean;
  singleton: 'present' | 'absent' | 'unavailable';
};

/** When the application process was first and last seen while `opened` was pending, so an early exit reads apart from no start at all. */
// shortcut: an application that lives between two polls reads as never seen; trace the driver's spawn if that receipt recurs.
function watchApplication(running: () => Promise<boolean>, opened: AbortSignal, interval: number) {
  const started = performance.now();
  const elapsed = () => Math.min(60000, Math.round(performance.now() - started));
  let first: number | undefined, last = 0;
  void (async () => {
    while (!opened.aborted) {
      if (await running().catch(() => false)) { last = elapsed(); first ??= last; }
      await new Promise(resolve => setTimeout(resolve, interval));
    }
  })();
  return () => first === undefined ? 'never' : `${first}-${last}ms`;
}

/** A failed POST can leave the driver alive while the application never registers on its private bus. */
export async function observeSessionOpen<T>(open: () => Promise<T>, sample: () => Promise<SessionOpenSample>,
  running: () => Promise<boolean>, interval = 50): Promise<T> {
  const opened = new AbortController();
  const seen = watchApplication(running, opened.signal, interval);
  try { return await open(); }
  catch (error) {
    const applicationSeen = seen();
    let receipt = 'process or bus observation unavailable';
    try {
      const {tauriDriver,webKitDriver,application,singleton} = await sample();
      receipt = `tauriDriver=${tauriDriver}; webKitDriver=${webKitDriver}; application=${application}; singleton=${singleton}`;
    } catch { /* Preserve the WebDriver error if ownership cannot be sampled. */ }
    try { console.info(`Owned GUI session open failed: ${receipt}; applicationSeen=${applicationSeen}`); } catch { /* Keep the original failure. */ }
    throw error;
  } finally { opened.abort(); }
}
