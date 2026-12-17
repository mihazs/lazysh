import { afterEach, describe, expect, it, vi } from 'vitest';
import { openObjectStore } from './indexedDbOpen';

function fakeOpen() {
  const request: Record<string, any> = { result: { createObjectStore: vi.fn(), close: vi.fn() } };
  const open = vi.fn(() => request);
  vi.stubGlobal('indexedDB', { open });
  return { request, open };
}

describe('openObjectStore', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('creates the store on upgrade and resolves the opened database', async () => {
    const { request, open } = fakeOpen();
    const opened = openObjectStore('db', 'store', 'blocked');
    request.onupgradeneeded();
    request.onsuccess();
    await expect(opened).resolves.toBe(request.result);
    expect(open).toHaveBeenCalledWith('db', 1);
    expect(request.result.createObjectStore).toHaveBeenCalledWith('store');
  });

  it('rejects with the blocked message and closes a database that opens afterwards', async () => {
    const { request } = fakeOpen();
    const opened = openObjectStore('db', 'store', 'storage blocked');
    request.onblocked();
    await expect(opened).rejects.toThrow('storage blocked');
    request.onsuccess();
    expect(request.result.close).toHaveBeenCalledOnce();
  });

  it('rejects with the request error', async () => {
    const { request } = fakeOpen();
    const opened = openObjectStore('db', 'store', 'blocked');
    request.error = new Error('denied');
    request.onerror();
    await expect(opened).rejects.toThrow('denied');
  });
});
