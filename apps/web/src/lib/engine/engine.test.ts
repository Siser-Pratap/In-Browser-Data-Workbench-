import { describe, expect, it, vi } from 'vitest';

vi.mock('@duckdb/duckdb-wasm', () => ({}));

import { DataEngine, QueryKilledError } from './engine';

/**
 * A stand-in for a DuckDB connection whose `send` stays pending until the test
 * finishes it, and which rejects like DuckDB does once its query is cancelled.
 */
class FakeConnection {
  private finish!: (value: unknown) => void;
  private fail!: (error: Error) => void;
  readonly sent: Promise<unknown>;
  closed = false;

  constructor() {
    this.sent = new Promise((resolve, reject) => {
      this.finish = resolve;
      this.fail = reject;
    });
  }

  send = vi.fn(() => this.sent);
  query = vi.fn(async () => undefined);

  async cancelSent(): Promise<boolean> {
    this.fail(new Error('query was interrupted'));
    return true;
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  /** Complete the query with no result set (like DDL). */
  complete(): void {
    this.finish({ schema: undefined, open: async () => undefined, [Symbol.asyncIterator]: async function* () {} });
  }
}

function engineWith(connections: FakeConnection[]): DataEngine {
  const engine = new DataEngine();
  const queue = [...connections];
  const internals = engine as unknown as Record<string, unknown>;
  internals.connection = new FakeConnection();
  internals.db = { connect: async () => queue.shift(), terminate: async () => undefined };
  return engine;
}

describe('DataEngine.runQuery', () => {
  it('runs a script statement by statement on one connection, streaming the last', async () => {
    const a = new FakeConnection();
    const engine = engineWith([a]);

    const run = engine.runQuery("SET threads = 1;\nCREATE TEMP TABLE x AS SELECT ';' AS s;\nSELECT * FROM x; -- done");
    await vi.waitFor(() => expect(a.send).toHaveBeenCalled());

    expect(a.query.mock.calls).toEqual([
      ['SET threads = 1'],
      ["CREATE TEMP TABLE x AS SELECT ';' AS s"],
    ]);
    expect(a.send).toHaveBeenCalledWith('SELECT * FROM x');
    a.complete();
    await expect(run).resolves.toMatchObject({ cancelled: false });
  });

  it('runs concurrent queries on separate connections', async () => {
    const a = new FakeConnection();
    const b = new FakeConnection();
    const engine = engineWith([a, b]);

    const first = engine.runQuery('SELECT 1');
    const second = engine.runQuery('SELECT 2');
    await vi.waitFor(() => expect(b.send).toHaveBeenCalled());

    expect(a.send).toHaveBeenCalledWith('SELECT 1');
    expect(b.send).toHaveBeenCalledWith('SELECT 2');
    a.complete();
    b.complete();
    await expect(first).resolves.toMatchObject({ cancelled: false });
    await expect(second).resolves.toMatchObject({ cancelled: false });
    expect(a.closed && b.closed).toBe(true);
  });

  it('cancels a query that is still inside send, and only that one', async () => {
    const a = new FakeConnection();
    const b = new FakeConnection();
    const engine = engineWith([a, b]);
    const controller = new AbortController();

    const stopped = engine.runQuery('SELECT slow', undefined, controller.signal);
    const other = engine.runQuery('SELECT other');
    await vi.waitFor(() => expect(b.send).toHaveBeenCalled());

    controller.abort();
    await expect(stopped).resolves.toMatchObject({ cancelled: true, rowCount: 0 });

    b.complete();
    await expect(other).resolves.toMatchObject({ cancelled: false });
  });

  it('a force stop ends a query that never yields', async () => {
    const a = new FakeConnection();
    const engine = engineWith([a]);

    const running = engine.runQuery('SELECT forever');
    await vi.waitFor(() => expect(a.send).toHaveBeenCalled());
    expect(engine.isQueryRunning).toBe(true);

    await engine.forceStop();
    await expect(running).rejects.toBeInstanceOf(QueryKilledError);
    expect(engine.isQueryRunning).toBe(false);
  });
});
