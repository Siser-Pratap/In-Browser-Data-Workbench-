import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PersistedDataset } from '@/lib/files/opfs';

// An in-memory OPFS: stored files by name, plus the manifest.
const files = new Map<string, number>();
let manifest: PersistedDataset[] = [];
let names = 0;
vi.mock('@/lib/files/opfs', () => ({
  blobNameFor: (table: string, format: string) => `${table}.${++names}.${format}`,
  saveFile: async (name: string, bytes: Uint8Array) => {
    files.set(name, bytes.byteLength);
    return true;
  },
  deleteFile: async (name: string) => void files.delete(name),
  readManifest: async () => manifest,
  writeManifest: async (entries: PersistedDataset[]) => {
    manifest = entries;
  },
}));

const importFile = vi.fn();
vi.mock('@/lib/engine/engine', () => ({
  getEngine: () => ({ init: async () => undefined, importFile }),
  forceStopEngine: vi.fn(),
  resetEngine: vi.fn(),
}));
vi.mock('@/lib/telemetry/telemetry', () => ({ track: vi.fn() }));
vi.mock('@/lib/files/xlsx', () => ({ readSheetRows: vi.fn() }));

import { useDatasetStore } from './datasets';

const options = { table: 'sales', format: 'csv' } as const;
const csv = (text: string) => new File([text], 'sales.csv');

describe('re-importing a table', () => {
  beforeEach(() => {
    files.clear();
    manifest = [];
    names = 0;
    importFile.mockReset();
    useDatasetStore.setState({ status: 'idle', datasets: [], activeTable: null });
  });

  it('keeps the stored copy when the new file fails to import', async () => {
    importFile.mockResolvedValueOnce({ table: 'sales', rowCount: 1, columns: [] });
    await useDatasetStore.getState().importFile(csv('a\n1'), options as never);
    const first = manifest[0]!.blobName;

    importFile.mockRejectedValueOnce(new Error('bad file'));
    await expect(
      useDatasetStore.getState().importFile(csv('broken'), options as never),
    ).rejects.toThrow('bad file');

    expect(manifest.map((entry) => entry.blobName)).toEqual([first]);
    expect([...files.keys()]).toEqual([first]);
  });

  it('swaps to the new file, and removes the old one, once the import works', async () => {
    importFile.mockResolvedValue({ table: 'sales', rowCount: 1, columns: [] });
    await useDatasetStore.getState().importFile(csv('a\n1'), options as never);
    const first = manifest[0]!.blobName;
    await useDatasetStore.getState().importFile(csv('a\n2'), options as never);

    expect(manifest).toHaveLength(1);
    expect(manifest[0]!.blobName).not.toBe(first);
    expect([...files.keys()]).toEqual([manifest[0]!.blobName]);
  });
});
