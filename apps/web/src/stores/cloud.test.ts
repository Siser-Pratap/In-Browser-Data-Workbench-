import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/workspaces', () => ({
  listWorkspaces: vi.fn(),
  createWorkspace: vi.fn(),
  deleteWorkspace: vi.fn(),
  getSnapshot: vi.fn(),
  saveSnapshot: vi.fn(),
}));

import * as api from '@/lib/api/workspaces';
import type { SnapshotIn } from '@/lib/api/types';
import { useCloudStore } from './cloud';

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
