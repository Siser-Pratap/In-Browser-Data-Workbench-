'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { ApiError } from '@/lib/api/problem';
import { fromSnapshot, toSnapshot, type LocalWorkspace } from '@/lib/api/snapshot';
import type { SnapshotIn, Workspace } from '@/lib/api/types';
import {
  createWorkspace,
  deleteWorkspace,
  getSnapshot,
  listWorkspaces,
  saveSnapshot,
} from '@/lib/api/workspaces';
import { track } from '@/lib/telemetry/telemetry';
import { useDashboardStore } from '@/stores/dashboards';
import { useDatasetStore } from '@/stores/datasets';
import { useHistoryStore } from '@/stores/history';
import { useTabsStore } from '@/stores/tabs';

/**
 * Cloud workspaces: the list, which one is open, and the save/load round trip.
 *
 * Sync is explicit. There is no autosave and no background push, because a
 * local-first tool that silently uploads is exactly the thing this product
 * tells people it isn't — and because "last write wins" is only defensible when
 * the user knows they performed the write.
 *
 * The `etag` is the whole concurrency story. It comes back from every read and
 * every write and is replayed as `If-Match` on the next save; a server that has
 * moved on answers 409, which surfaces here as `conflict` for the UI to resolve
 * rather than being retried or swallowed.
 */

export type CloudStatus = 'idle' | 'listing' | 'saving' | 'loading';

/** A save the server rejected as stale, held so the user can choose. */
export interface Conflict {
  snapshot: SnapshotIn;
  workspaceId: string;
  /** Fingerprint of the local work in `snapshot`. */
  fingerprint?: string;
}

interface CloudState {
  workspaces: Workspace[];
  activeId: string | null;
  etag: string | null;
  status: CloudStatus;
  lastSavedAt: number | null;
  conflict: Conflict | null;
  /**
   * Fingerprint of local work as of the last save or open, to tell whether
   * there's anything unsaved. Null when no cloud workspace is open.
   */
  savedFingerprint: string | null;

  refresh: () => Promise<void>;
  create: (name: string) => Promise<Workspace>;
  save: () => Promise<void>;
  /** Replace local work with a workspace. Callers check `hasUnsavedWork` first. */
  open: (workspaceId: string) => Promise<void>;
  /**
   * Whether opening a workspace would throw away local work: edits since the
   * last save or open, or, with no workspace open, any queries or dashboards.
   */
  hasUnsavedWork: () => Promise<boolean>;
  remove: (workspaceId: string) => Promise<void>;
  /**
   * Resolve a 409: re-save over the server's version, discard and reload, or
   * `dismiss` — close the prompt and keep local work unsaved, deciding later.
   */
  resolveConflict: (choice: 'overwrite' | 'reload' | 'dismiss') => Promise<void>;
  /** Forget cloud state without touching local work (used on sign-out). */
  reset: () => void;
}

/** Collect the current local workspace from the stores that own each part. */
export function collectLocal(): LocalWorkspace {
  return {
    datasets: useDatasetStore.getState().datasets.map((dataset) => ({
      table: dataset.table,
      sourceFilename: dataset.sourceFilename,
      format: dataset.format,
      columns: dataset.columns,
      rowCount: dataset.rowCount,
    })),
    queries: useTabsStore.getState().tabs,
    snippets: useHistoryStore.getState().snippets,
    dashboards: useDashboardStore.getState().dashboards,
  };
}

/**
 * `collectLocal`, after making sure dashboards are loaded.
 *
 * Dashboards load lazily (when their view opens), so collecting before that
 * would save a workspace with none — and opening it later would clear the
 * local copies too.
 */
export async function collectLocalLoaded(): Promise<LocalWorkspace> {
  await useDashboardStore.getState().load();
  return collectLocal();
}

/** A short, stable fingerprint of local work, for "is anything unsaved?". */
function fingerprint(local: LocalWorkspace): string {
  const text = JSON.stringify(toSnapshot(local));
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = (hash * 33) ^ text.charCodeAt(i);
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

/**
 * Replace local work with a pulled snapshot.
 *
 * Tabs and dashboards are replaced outright; snippets are merged by name, the
 * same rule the `.dwb.json` import uses. Datasets are deliberately untouched —
 * the snapshot carries only their metadata, and the actual tables live in this
 * browser's engine. Dropping them because the server didn't send rows would
 * destroy the user's loaded data to satisfy a sync.
 */
async function applyLocal(local: LocalWorkspace): Promise<void> {
  const tabs = useTabsStore.getState();
  tabs.clearAll();
  for (const query of local.queries) {
    const id = tabs.openTab({ name: query.name, sql: query.sql });
    if (query.chart) useTabsStore.getState().setChart(id, query.chart);
  }

  await useDashboardStore.getState().replaceAll(local.dashboards);

  const history = useHistoryStore.getState();
  const existing = new Set(history.snippets.map((snippet) => snippet.name));
  for (const snippet of local.snippets) {
    if (!existing.has(snippet.name)) await history.addSnippet(snippet.name, snippet.sql);
  }
}

export const useCloudStore = create<CloudState>()(
  persist(
    (set, get) => ({
  workspaces: [],
  activeId: null,
  etag: null,
  status: 'idle',
  lastSavedAt: null,
  conflict: null,
  savedFingerprint: null,

  refresh: async () => {
    set({ status: 'listing' });
    try {
      const list = await listWorkspaces();
      set({ workspaces: list.items });
    } finally {
      set({ status: 'idle' });
    }
  },

  create: async (name) => {
    const workspace = await createWorkspace(name);
    set((state) => ({
      workspaces: [workspace, ...state.workspaces],
      activeId: workspace.id,
      // A brand-new workspace has nothing to be stale against.
      etag: null,
      // Nothing has been saved to it yet, so all local work counts as unsaved.
      savedFingerprint: null,
    }));
    track('workspace.cloud_create');
    return workspace;
  },

  save: async () => {
    const { activeId, etag } = get();
    if (!activeId) throw new Error('No cloud workspace is open.');

    const local = await collectLocalLoaded();
    const snapshot = toSnapshot(local);
    set({ status: 'saving' });
    try {
      const result = await saveSnapshot(activeId, snapshot, etag);
      set({
        etag: result.etag,
        lastSavedAt: Date.now(),
        conflict: null,
        savedFingerprint: fingerprint(local),
      });
      track('workspace.cloud_save');
    } catch (error) {
      if (error instanceof ApiError && error.isConflict) {
        set({ conflict: { snapshot, workspaceId: activeId, fingerprint: fingerprint(local) } });
      }
      throw error;
    } finally {
      set({ status: 'idle' });
    }
  },

  open: async (workspaceId) => {
    set({ status: 'loading' });
    try {
      const { snapshot, etag } = await getSnapshot(workspaceId);
      await applyLocal(fromSnapshot(snapshot));
      set({
        activeId: workspaceId,
        etag,
        conflict: null,
        savedFingerprint: fingerprint(await collectLocalLoaded()),
      });
      track('workspace.cloud_open');
    } finally {
      set({ status: 'idle' });
    }
  },

  hasUnsavedWork: async () => {
    const local = await collectLocalLoaded();
    const { activeId, savedFingerprint } = get();
    if (activeId && savedFingerprint) return fingerprint(local) !== savedFingerprint;
    return (
      local.dashboards.length > 0 || local.queries.some((query) => query.sql.trim().length > 0)
    );
  },

  remove: async (workspaceId) => {
    await deleteWorkspace(workspaceId);
    set((state) => ({
      workspaces: state.workspaces.filter((workspace) => workspace.id !== workspaceId),
      ...(state.activeId === workspaceId
        ? { activeId: null, etag: null, savedFingerprint: null }
        : {}),
    }));
  },

  resolveConflict: async (choice) => {
    const conflict = get().conflict;
    if (!conflict) return;

    if (choice === 'dismiss') {
      // Nothing is written or thrown away. The ETag stays stale, so the next
      // save conflicts again and brings the choice back.
      set({ conflict: null });
      return;
    }

    if (choice === 'reload') {
      set({ conflict: null });
      await get().open(conflict.workspaceId);
      return;
    }

    // Overwrite: re-read to learn the server's current version, then save with
    // it. Sending no If-Match at all would work too, but re-reading keeps the
    // etag we hold correct for the *next* save rather than leaving it null.
    set({ status: 'saving' });
    try {
      const { etag } = await getSnapshot(conflict.workspaceId);
      const result = await saveSnapshot(conflict.workspaceId, conflict.snapshot, etag);
      set({
        etag: result.etag,
        lastSavedAt: Date.now(),
        conflict: null,
        savedFingerprint: conflict.fingerprint ?? null,
      });
    } finally {
      set({ status: 'idle' });
    }
  },

  reset: () =>
    set({
      workspaces: [],
      activeId: null,
      etag: null,
      lastSavedAt: null,
      conflict: null,
      status: 'idle',
      savedFingerprint: null,
    }),
    }),
    {
      // Remember which workspace is open, and the version it was at, across
      // reloads. Otherwise edits made after a reload couldn't be saved back:
      // the only way to reselect the workspace was to open it, which replaced
      // those edits.
      name: 'workbench-cloud',
      partialize: (state) => ({
        activeId: state.activeId,
        etag: state.etag,
        lastSavedAt: state.lastSavedAt,
        savedFingerprint: state.savedFingerprint,
      }),
    },
  ),
);
