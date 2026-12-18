import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/workspaces', () => ({
  listWorkspaces: vi.fn(),
  createWorkspace: vi.fn(),
  deleteWorkspace: vi.fn(),
  getSnapshot: vi.fn(),
  saveSnapshot: vi.fn(async () => ({ snapshot: {}, etag: '"v2"' })),
}));

// Dashboards stored in the browser, not yet loaded into the store.
const storedDashboards = [{ id: 'dash_1', name: 'Revenue', items: [], filters: [], updatedAt: 1 }];
vi.mock('@/lib/storage/idb', () => ({
  getAll: async (name: string) => (name === 'dashboards' ? storedDashboards : []),
  put: async () => undefined,
  putMany: async () => undefined,
  remove: async () => undefined,
  clear: async () => undefined,
}));

import * as api from '@/lib/api/workspaces';
import type { SnapshotIn } from '@/lib/api/types';
import { useCloudStore } from './cloud';
import { useDashboardStore } from './dashboards';
import { useTabsStore } from './tabs';

beforeEach(() => {
  vi.clearAllMocks();
  useDashboardStore.setState({ dashboards: [], activeId: null, loaded: false });
  useTabsStore.setState({ tabs: [], activeId: null, runtime: {} });
  useCloudStore.getState().reset();
});

describe('resolveConflict', () => {
  it('closing the dialog keeps local work: nothing is loaded or saved', async () => {
    const open = vi.fn();
    useCloudStore.setState({
      open,
      conflict: { workspaceId: 'w1', snapshot: {} as SnapshotIn },
    });

    await useCloudStore.getState().resolveConflict('dismiss');

    expect(useCloudStore.getState().conflict).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(api.getSnapshot).not.toHaveBeenCalled();
    expect(api.saveSnapshot).not.toHaveBeenCalled();
  });
});

describe('save', () => {
  it('includes dashboards even when the Dashboards view was never opened', async () => {
    useCloudStore.setState({ activeId: 'w1', etag: '"v1"' });

    await useCloudStore.getState().save();

    const body = vi.mocked(api.saveSnapshot).mock.calls[0]![1];
    expect(body.dashboards).toHaveLength(1);
  });
});

describe('hasUnsavedWork', () => {
  it('is false right after a save, and true after an edit', async () => {
    useTabsStore.getState().openTab({ name: 'q', sql: 'SELECT 1' });
    useCloudStore.setState({ activeId: 'w1', etag: '"v1"' });
    await useCloudStore.getState().save();

    expect(await useCloudStore.getState().hasUnsavedWork()).toBe(false);

    const tab = useTabsStore.getState().tabs[0]!;
    useTabsStore.getState().setSql(tab.id, 'SELECT 2');
    expect(await useCloudStore.getState().hasUnsavedWork()).toBe(true);
  });

  it('with no workspace open, counts any query or dashboard as unsaved', async () => {
    expect(await useCloudStore.getState().hasUnsavedWork()).toBe(true); // stored dashboard
  });

  it('remembers the open workspace and its version across a reload', () => {
    useCloudStore.setState({ activeId: 'w1', etag: '"v7"' });
    const saved = JSON.parse(localStorage.getItem('workbench-cloud') ?? '{}');
    expect(saved.state).toMatchObject({ activeId: 'w1', etag: '"v7"' });
  });
});
