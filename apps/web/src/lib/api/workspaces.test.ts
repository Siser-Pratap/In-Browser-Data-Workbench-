import { describe, expect, it, vi } from 'vitest';

const request = vi.fn();
vi.mock('./client', () => ({
  request: (...args: unknown[]) => request(...args),
  requestWithResponse: vi.fn(),
}));

import { listWorkspaces } from './workspaces';

describe('listWorkspaces', () => {
  it('reads every page, not just the first 50', async () => {
    const all = Array.from({ length: 230 }, (_, i) => ({ id: `w${i}` }));
    request.mockImplementation(async (path: string) => {
      const params = new URL(path, 'http://x').searchParams;
      const limit = Number(params.get('limit'));
      const offset = Number(params.get('offset'));
      return { items: all.slice(offset, offset + limit), total: all.length, limit, offset };
    });
    const list = await listWorkspaces();
    expect(list.items).toHaveLength(230);
    expect(list.total).toBe(230);
    expect(request).toHaveBeenCalledTimes(3);
  });
});
