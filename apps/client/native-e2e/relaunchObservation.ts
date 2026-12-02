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
