export type ConnectionProblem = 'lookup' | 'refused' | 'timeout' | 'authentication' | 'hostKey' | 'unknown';

export const connectionGuidanceKeys = {
  lookup: ['connectionLookupTitle', 'connectionLookupHint'],
  refused: ['connectionRefusedTitle', 'connectionRefusedHint'],
  timeout: ['connectionTimeoutTitle', 'connectionTimeoutHint'],
  authentication: ['connectionAuthTitle', 'connectionAuthHint'],
  unknown: ['connectionUnknownTitle', 'connectionUnknownHint'],
} as const;

/** Only structured native kinds and reasons are classified; host error text remains data. */
export function connectionProblem(error: unknown): ConnectionProblem | undefined {
  if (!error || typeof error !== 'object') return;
  const {kind, connectReason} = error as {kind?: unknown; connectReason?: unknown};
  if (kind === 'ssh_error' && (connectReason === 'lookup' || connectReason === 'refused')) return connectReason;
  if (kind === 'ssh_error') return 'unknown';
  if (kind === 'timeout') return 'timeout';
  if (kind === 'authentication_failed') return 'authentication';
  if (kind === 'host_key_changed') return 'hostKey';
}
