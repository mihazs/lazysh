import { useEffect, useRef, useState } from 'react';
import { captureAccess, useProtectedInvoke } from './access';
import { captureUiError, type UiErrorCause } from './i18n/localError';

/**
 * State shared by the session-free model pages: the one native request id the page owns, a publish guard
 * for access revocation and unmount, and an unmount that cancels only that request, never other native work.
 */
export function useOwnedNativeRequest(cancelCommand: string) {
  const [error, setError] = useState<UiErrorCause>('');
  const invoke = useProtectedInvoke();
  const access = useRef(captureAccess()).current;
  const mounted = useRef(true);
  const request = useRef('');
  const canPublish = () => mounted.current && access.current();
  const fail = (cause: unknown) => { if (canPublish()) setError(captureUiError(cause)); };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const requestId = request.current; request.current = '';
      if (requestId) void invoke(cancelCommand, { requestId }).catch(() => {});
    };
  }, []);
  return { invoke, canPublish, request, error, setError, fail };
}
