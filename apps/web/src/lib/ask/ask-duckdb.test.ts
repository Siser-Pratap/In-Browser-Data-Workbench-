// @vitest-environment node
/**
 * The whole Ask pipeline against real DuckDB (the Node build of the bundled
 * version), with a scripted model standing in for the language model.
 */
import { createRequire } from 'node:module';
import path from 'node:path';

import type { Table } from 'apache-arrow';
import { beforeAll, expect, it } from 'vitest';

import { arrowToResult } from '@/lib/engine/arrow';

import { askQuestion, type Generator } from './pipeline';

const require = createRequire(import.meta.url);
const dist = path.join(process.cwd(), 'node_modules/@duckdb/duckdb-wasm/dist');

let connection: { query(sql: string): Table };

beforeAll(async () => {
  const duckdb = require(path.join(dist, 'duckdb-node-blocking.cjs'));
  const db = await duckdb.createDuckDB(
    {
      mvp: {
        mainModule: `${dist}/duckdb-mvp.wasm`,
        mainWorker: `${dist}/duckdb-node-mvp.worker.cjs`,
      },
      eh: {
        mainModule: `${dist}/duckdb-eh.wasm`,
        mainWorker: `${dist}/duckdb-node-eh.worker.cjs`,
      },
    },
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
  );
  await db.instantiate();
  connection = db.connect();
  connection.query(`CREATE TABLE customers AS SELECT * FROM (VALUES
    ('Asha', 45000), ('Ravi', 28000), ('Meera', 30000), ('Kabir', 60000)
  ) t(name, yearly_salary)`);
}, 30_000);

it('answers the bonus question with numbers from the data', async () => {
  let answerPrompt = '';
  const model: Generator = {
    label: 'scripted',
    async complete(messages) {
      if (messages[0]?.content.startsWith('You translate')) {
        return [
          'RULES: yearly_salary > 30000; bonus = yearly_salary * 20 / 100',
          '```sql',
          'SELECT COUNT(*) AS customers, SUM("yearly_salary" * 20 / 100) AS total_bonus',
          'FROM "customers" WHERE "yearly_salary" > 30000',
          '```',
        ].join('\n');
      }
      answerPrompt = messages.at(-1)!.content;
      return '2 customers qualify; their bonuses total ₹21,000.';
    },
  };

  const result = await askQuestion({
    question: 'How many customers earn more than 30k a year, and what is a 20% bonus in total?',
    tables: [
      {
        name: 'customers',
        columns: [
          { name: 'name', type: 'VARCHAR' },
          { name: 'yearly_salary', type: 'INTEGER' },
        ],
      },
    ],
    generate: model,
    run: async (sql) => {
      const out = arrowToResult(connection.query(sql), 0);
      return { columns: out.columns.map((c) => c.name), rows: out.rows, truncated: false };
    },
  });

  // Meera earns exactly 30,000: "more than" excludes her.
  expect(result.result.rows).toEqual([[2, 21000]]);
  expect(answerPrompt).toContain('customers | total_bonus\n2 | 21000');
  expect(result.answer).toBe('2 customers qualify; their bonuses total ₹21,000.');
});
