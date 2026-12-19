import { beforeEach, describe, expect, it, vi } from 'vitest';

const createChatSession = vi.fn();
vi.mock('@/lib/api/ai', () => ({
  createChatSession: (...args: unknown[]) => createChatSession(...args),
  sendChatMessage: vi.fn(),
  submitToolResults: vi.fn(),
}));
vi.mock('@/lib/telemetry/telemetry', () => ({ track: vi.fn() }));

import { useAnalystStore } from './analyst';
import { useCatalogStore } from './catalog';

function setTables(...names: string[]) {
  useCatalogStore.setState({
    tables: names.map((name) => ({ name, columns: [], rowCount: 0 })) as never,
  });
}

describe('analyst starters', () => {
  beforeEach(() => {
    createChatSession.mockReset();
    let n = 0;
    createChatSession.mockImplementation(async () => ({
      session_id: `s${++n}`,
      starter_prompts: ['What are the top regions?'],
    }));
    useAnalystStore.getState().reset();
  });

  it('are offered before the first question', async () => {
    setTables('sales');
    await useAnalystStore.getState().prepare();
    expect(useAnalystStore.getState().starters).toEqual(['What are the top regions?']);
    expect(useAnalystStore.getState().sessionId).toBe('s1');
  });

  it('opens one session however often the panel asks', async () => {
    setTables('sales');
    await Promise.all([
      useAnalystStore.getState().prepare(),
      useAnalystStore.getState().prepare(),
    ]);
    await useAnalystStore.getState().prepare();
    expect(createChatSession).toHaveBeenCalledTimes(1);
  });

  it('opens a fresh session when the tables change before any question', async () => {
    setTables('sales');
    await useAnalystStore.getState().prepare();
    setTables('sales', 'customers');
    await useAnalystStore.getState().prepare();
    expect(useAnalystStore.getState().sessionId).toBe('s2');
  });

  it('does nothing without tables', async () => {
    setTables();
    await useAnalystStore.getState().prepare();
    expect(createChatSession).not.toHaveBeenCalled();
  });
});
