import {expect, it, vi} from 'vitest';
import {onHostBrowserOpenRequest, requestHostBrowserOpen} from './openRequest';

it('says whether a listener took the request', () => {
  const off = onHostBrowserOpenRequest(() => false);
  expect(requestHostBrowserOpen('s', 'https://example.com/')).toBe(false);
  off();
});

it('hands a web address to the listener and refuses everything else', () => {
  const heard = vi.fn(() => true);
  const off = onHostBrowserOpenRequest(heard);
  expect(requestHostBrowserOpen('s', 'https://example.com/a?b=1#c')).toBe(true);
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'http://user:pw@example.com/', 'https://exa mple.com/', 'ftp://example.com/', `https://example.com/${'a'.repeat(4100)}`, 'about:blank']) {
    expect(requestHostBrowserOpen('s', bad), bad).toBe(false);
  }
  expect(heard.mock.calls).toEqual([[{sessionId: 's', url: 'https://example.com/a?b=1#c'}]]);
  off();
  requestHostBrowserOpen('s', 'https://example.com/');
  expect(heard).toHaveBeenCalledTimes(1);
});
