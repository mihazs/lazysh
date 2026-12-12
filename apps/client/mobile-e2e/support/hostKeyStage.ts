export type HostKeyStage = 'review' | 'form-error' | 'submit-disabled' | 'form-ready' | 'terminal' | 'other' | 'unavailable';

/** Only fixed labels leave this diagnostic; the page may contain credentials. */
export function hostKeyStage(value: unknown): HostKeyStage {
  if (!value || typeof value !== 'object') return 'unavailable';
  const sample = value as Record<string, unknown>;
  if (!['review', 'form', 'alertVisible', 'disabled', 'terminal'].every(key => typeof sample[key] === 'boolean')) return 'unavailable';
  if (sample.review === true) return 'review';
  if (sample.form === true) {
    if (sample.alertVisible === true) return 'form-error';
    return sample.disabled === true ? 'submit-disabled' : 'form-ready';
  }
  return sample.terminal === true ? 'terminal' : 'other';
}


export const hostKeyProblems = ['lookup', 'refused', 'timeout', 'authentication', 'hostKey', 'unknown'] as const;
// WebDriver interprets a truthy top-level error field as a protocol failure.
export function readHostKeyStage(problems: string[]) {
  const shown = (node: Element | null) => !!node && node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
  const form = document.querySelector('form .destination')?.closest('form') ?? null;
  const alert = form?.querySelector('[role="alert"]') ?? null;
  const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]') ?? null;
  const problem = alert?.getAttribute('data-connection-problem');
  return {review: shown(document.querySelector('[data-testid="host-key-fingerprint"]')),
    form: shown(form) && shown(submit), alertVisible: shown(alert), disabled: submit?.disabled ?? false,
    terminal: shown(document.querySelector('.terminal-canvas')),
    problem: problems.find(reason => reason === problem) ?? 'unclassified'};
}

export type HostKeyObservation = {stage: HostKeyStage; done: boolean; problem?: typeof hostKeyProblems[number] | 'unclassified'};

/** A visible error is terminal only when the form is idle; an unavailable read never proves a failure reason. */
export function hostKeyObservation(value: unknown): HostKeyObservation {
  const stage = hostKeyStage(value);
  if (stage !== 'form-error') return {stage, done: stage === 'review'};
  const sample = value as Record<string, unknown>;
  const problem = hostKeyProblems.find(reason => reason === sample.problem) ?? 'unclassified';
  return {stage, problem, done: sample.disabled === false};
}

/** A failed diagnostic must not replace or indefinitely delay the original test failure. */
async function within<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work().catch(() => fallback), new Promise<T>(resolve => {timer = setTimeout(() => resolve(fallback), 2_000);})]);
  } catch {
    return fallback;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const boundedHostKeyStage = (sample: () => Promise<unknown>) => within(() => sample().then(hostKeyStage), 'unavailable' as HostKeyStage);

type AdbRun = (...args: string[]) => Promise<string>;
export type DeviceEvidence = {adb: 'device' | 'offline' | 'missing' | 'unknown'; app: 'alive' | 'dead' | 'unknown'; webviews: number | 'unknown'};

// `adb get-state` fails with the reason on stderr: a lost emulator reads "device offline", a vanished one "not found".
async function adbState(adb: AdbRun): Promise<DeviceEvidence['adb']> {
  try { return (await adb('get-state')).trim() === 'device' ? 'device' : 'unknown'; } catch (error) {
    const text = String((error as {stderr?: unknown}).stderr ?? '');
    return /offline/.test(text) ? 'offline' : /not found|no devices/.test(text) ? 'missing' : 'unknown';
  }
}

/**
 * Why the page could not be sampled, seen from outside it: an `unavailable` stage with an offline device or a dead app is a lost
 * emulator or process that every later spec of the shard inherits, not a host key problem. Fixed labels and a count only.
 */
export async function deviceEvidence(adb: AdbRun, appPackage: string): Promise<DeviceEvidence> {
  const [state, pids, sockets] = await Promise.all([
    within(() => adbState(adb), 'unknown' as DeviceEvidence['adb']),
    within(() => adb('shell', `pidof ${appPackage} || echo -`).then(out => out.trim()), ''),
    within(() => adb('shell', 'grep -c webview_devtools_remote /proc/net/unix || true').then(out => out.trim()), ''),
  ]);
  return {
    adb: state,
    app: /^\d+(\s+\d+)*$/.test(pids) ? 'alive' : pids === '-' ? 'dead' : 'unknown',
    webviews: /^\d{1,3}$/.test(sockets) ? Number(sockets) : 'unknown',
  };
}
