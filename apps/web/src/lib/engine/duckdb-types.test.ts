// @vitest-environment node
/**
 * Values as the bundled DuckDB-WASM really returns them, read with the same
 * code the grid uses. Runs the synchronous Node build of the same version.
 */
import { createRequire } from 'node:module';
import path from 'node:path';

import type { Table } from 'apache-arrow';
import { beforeAll, describe, expect, it } from 'vitest';

import { compileChart } from '@/lib/charts/compile';
import { DEFAULT_OPTIONS } from '@/lib/charts/spec';

import { arrowToResult, batchesToResult, formatInterval, timeOfDay } from './arrow';

const require = createRequire(import.meta.url);
const dist = path.join(process.cwd(), 'node_modules/@duckdb/duckdb-wasm/dist');

type Connection = { query(sql: string): Table };
let connection: Connection;

beforeAll(async () => {
  const duckdb = require(path.join(dist, 'duckdb-node-blocking.cjs'));
  const db = await duckdb.createDuckDB(
    {
      mvp: { mainModule: `${dist}/duckdb-mvp.wasm`, mainWorker: `${dist}/duckdb-node-mvp.worker.cjs` },
      eh: { mainModule: `${dist}/duckdb-eh.wasm`, mainWorker: `${dist}/duckdb-node-eh.worker.cjs` },
    },
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
  );
  await db.instantiate();
  connection = db.connect();
}, 30_000);

describe('values from DuckDB', () => {
  it('shows times of day as clock times', () => {
    const result = arrowToResult(
      connection.query("SELECT TIME '13:45:30.5' AS t, TIME '00:00:07' AS midnight"),
      0,
    );
    expect(result.rows[0]).toEqual(['13:45:30.5', '00:00:07']);
  });

  it('shows intervals instead of their bytes', () => {
    const result = arrowToResult(
      connection.query(
        `SELECT INTERVAL '1 day 2 hours 3 minutes' AS a, INTERVAL 14 MONTH AS b,
                INTERVAL '-90.5 seconds' AS c, NULL::INTERVAL AS d, INTERVAL 0 DAY AS e`,
      ),
      0,
    );
    expect(result.rows[0]).toEqual([
      '1 day 02:03:00',
      '1 year 2 months',
      '-00:01:30.5',
      null,
      '00:00:00',
    ]);
  });

  it('reads intervals past the first row and across batches', () => {
    const table = connection.query(
      "SELECT INTERVAL (i) DAY AS d FROM range(3) t(i)",
    );
    expect(arrowToResult(table, 0).rows.map((row) => row[0])).toEqual([
      '00:00:00',
      '1 day',
      '2 days',
    ]);
  });

  it('labels a result cut off only when rows really were left out', () => {
    const table = connection.query('SELECT * FROM range(5) t(i)');
    const exact = batchesToResult(table.schema, table.batches, 0, 5);
    expect(exact.rowCount).toBe(5);
    expect(exact.truncated).toBe(false);
    const cut = batchesToResult(table.schema, table.batches, 0, 4);
    expect(cut.rowCount).toBe(4);
    expect(cut.truncated).toBe(true);
  });
});

describe('formatting helpers', () => {
  it('formats times and intervals', () => {
    expect(timeOfDay(3600 * 23 + 59 * 60 + 59.25)).toBe('23:59:59.25');
    expect(formatInterval(-1, 0, 0n)).toBe('-1 month');
    expect(formatInterval(0, 3, 1_000_000_000n)).toBe('3 days 00:00:01');
  });
});

describe('charts over DuckDB', () => {
  it('keeps the latest points of a line chart over its limit, in time order', () => {
    const sql = compileChart({
      version: 1,
      id: 'c',
      type: 'line',
      query: "SELECT DATE '2024-01-01' + i::INT AS day, i AS total FROM range(10) t(i)",
      encoding: { x: 'day', y: 'total', aggregate: 'sum', series: null, size: null },
      options: { ...DEFAULT_OPTIONS, limit: 3 },
    });
    const rows = arrowToResult(connection.query(sql), 0).rows;
    expect(rows.map((row) => row[0])).toEqual(['2024-01-08', '2024-01-09', '2024-01-10']);
  });
});
