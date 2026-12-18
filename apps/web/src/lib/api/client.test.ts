import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./config', () => ({
  API_PREFIX: '/api/v1',
  apiBaseUrl: () => 'http://api.test',
  apiConfigured: () => true,
}));

import { refreshSession } from './client';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('refreshSession', () => {
  it('holds a lock shared with other tabs while the refresh cookie is in flight', async () => {
    const held: string[] = [];
    const request = vi.fn(async (name: string, work: () => Promise<unknown>) => {
      held.push(name);
      return work();
    });
    vi.stubGlobal('navigator', { locks: { request } });
    const fetchMock = vi.fn(async () => {
      expect(held).toEqual(['workbench-auth-refresh']);
      return new Response(JSON.stringify({ access_token: 'new' }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(refreshSession()).resolves.toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('still refreshes in browsers without Web Locks', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ access_token: 'new' }), { status: 200 })),
    );
    await expect(refreshSession()).resolves.toBe(true);
  });
});
