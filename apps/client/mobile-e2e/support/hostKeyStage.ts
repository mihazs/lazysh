export type HostKeyStage = 'review' | 'form-error' | 'submit-disabled' | 'form-ready' | 'terminal' | 'other' | 'unavailable';

/** Only fixed labels leave this diagnostic; the page may contain credentials. */
export function hostKeyStage(value: unknown): HostKeyStage {
  if (!value || typeof value !== 'object') return 'unavailable';
  const sample = value as Record<string, unknown>;
  if (!['review', 'form', 'error', 'disabled', 'terminal'].every(key => typeof sample[key] === 'boolean')) return 'unavailable';
  if (sample.review === true) return 'review';
  if (sample.form === true) {
    if (sample.error === true) return 'form-error';
    return sample.disabled === true ? 'submit-disabled' : 'form-ready';
  }
  return sample.terminal === true ? 'terminal' : 'other';
}

/** A failed diagnostic must not replace or indefinitely delay the original test failure. */
export async function boundedHostKeyStage(sample: () => Promise<unknown>): Promise<HostKeyStage> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      sample().then(hostKeyStage, () => 'unavailable' as const),
      new Promise<'unavailable'>(resolve => {timer = setTimeout(() => resolve('unavailable'), 2_000);}),
    ]);
  } catch {
    return 'unavailable';
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
