/**
 * What the model is told about the loaded tables, and how its query runs.
 *
 * Column names alone are often not enough to map "salary" onto `annual_ctc`,
 * so each column carries up to three example values. With the in-browser
 * model these never leave the device; with the server fallback they go to the
 * workbench's own server, which the panel says before the user picks it.
 */

import { getEngine } from '@/lib/engine/engine';
import { quoteIdent, type CatalogTable } from '@/lib/engine/types';

import type { RunQuery } from './pipeline';
import type { TableContext } from './prompts';

const SAMPLE_ROWS = 3;
const MAX_SAMPLE_CHARS = 40;
const MAX_TABLES = 12;
/** Enough to state an answer and show a small table; aggregates need far fewer. */
export const ANSWER_ROW_CAP = 50;

export async function tableContext(tables: CatalogTable[]): Promise<TableContext[]> {
  const engine = getEngine();
  return Promise.all(
    tables.slice(0, MAX_TABLES).map(async (table) => {
      const name = quoteIdent(table.name);
      const context: TableContext = { name: table.name, columns: table.columns };
      try {
        const count = await engine.runQuery(`SELECT COUNT(*) FROM ${name}`, 1);
        context.rowCount = Number(count.rows[0]?.[0] ?? 0);
        const sample = await engine.runQuery(`SELECT * FROM ${name} LIMIT ${SAMPLE_ROWS}`);
        context.samples = Object.fromEntries(
          sample.columns.map((column, index) => [
            column.name,
            sample.rows
              .map((row) => row[index])
              .filter((value) => value !== null && value !== undefined)
              .map((value) => String(value).slice(0, MAX_SAMPLE_CHARS)),
          ]),
        );
      } catch {
        // A view that fails to scan still has a usable schema.
      }
      return context;
    }),
  );
}

export const runInBrowser: RunQuery = async (sql) => {
  const result = await getEngine().runQuery(sql, ANSWER_ROW_CAP);
  return {
    columns: result.columns.map((column) => column.name),
    rows: result.rows,
    truncated: Boolean(result.truncated),
  };
};
