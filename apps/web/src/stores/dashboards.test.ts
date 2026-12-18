import { beforeEach, describe, expect, it, vi } from 'vitest';

// An in-memory stand-in for IndexedDB, keyed by store then id.
const stored = new Map<string, Map<string, { id: string }>>();
vi.mock('@/lib/storage/idb', () => {
  const store = (name: string) => {
    if (!stored.has(name)) stored.set(name, new Map());
    return stored.get(name)!;
  };
  return {
    getAll: async (name: string) => [...store(name).values()],
    put: async (name: string, value: { id: string }) => void store(name).set(value.id, value),
    putMany: async (name: string, values: { id: string }[]) =>
      values.forEach((value) => store(name).set(value.id, value)),
    remove: async (name: string, id: string) => void store(name).delete(id),
    clear: async (name: string) => void store(name).clear(),
  };
});

import { useDashboardStore, type Dashboard } from './dashboards';

function dashboard(id: string, name = id): Dashboard {
  return { id, name, items: [], filters: [], updatedAt: 1 };
}

describe('dashboard store append', () => {
  beforeEach(() => {
    stored.clear();
    useDashboardStore.setState({ dashboards: [], activeId: null, loaded: false });
  });

  it("keeps the visitor's stored dashboards when shared ones are copied in before loading", async () => {
    stored.set('dashboards', new Map([['mine', dashboard('mine')]]));

    await useDashboardStore.getState().append([dashboard('shared')]);

    expect([...stored.get('dashboards')!.keys()].sort()).toEqual(['mine', 'shared']);
    expect(useDashboardStore.getState().dashboards.map((d) => d.id).sort()).toEqual([
      'mine',
      'shared',
    ]);
  });

  it('gives a copied dashboard a fresh id instead of overwriting one with the same id', async () => {
    stored.set('dashboards', new Map([['d1', dashboard('d1', 'Mine')]]));

    await useDashboardStore.getState().append([dashboard('d1', 'Shared')]);

    const all = [...stored.get('dashboards')!.values()] as Dashboard[];
    expect(all).toHaveLength(2);
    expect(all.find((d) => d.id === 'd1')?.name).toBe('Mine');
  });
});
