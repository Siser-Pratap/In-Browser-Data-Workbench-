/**
 * Pulling SQL out of a model's reply, and deciding whether it may run.
 *
 * A small local model doesn't always follow the requested format, so
 * extraction is forgiving (a fenced block, any fence, or a bare SELECT), and
 * the check is strict: one statement, read-only, and nothing that reaches
 * outside the loaded tables. The last rule matters because DuckDB can read
 * URLs (`read_csv('https://…')`); a query built from a prompt-injected sample
 * value could otherwise send data off the machine.
 */

import { isReadOnlyStatement, splitStatements } from '@/lib/sql/statements';

/** The model's reply, split into the SQL and its stated reading of the question. */
export interface ModelSql {
  sql: string;
  rules: string | null;
}

export function extractSql(reply: string): ModelSql | null {
  const rules = /^\s*RULES?:\s*(.+)$/im.exec(reply)?.[1]?.trim() || null;

  const fenced = /```sql\s*\n([\s\S]*?)```/i.exec(reply) ?? /```\s*\n([\s\S]*?)```/.exec(reply);
  let sql = fenced?.[1];
  if (sql === undefined) {
    const bare = /^\s*(with|select)\b[\s\S]*/im.exec(reply);
    sql = bare?.[0];
  }
  if (!sql) return null;
  sql = sql.trim().replace(/;\s*$/, '').trim();
  return sql ? { sql, rules } : null;
}

// Anything that reads a file or a URL rather than a loaded table: a table
// function call, or a string literal holding a remote path. (ATTACH, COPY and
// friends are statements, which the read-only check already refuses.)
const OUTSIDE_ACCESS =
  /\b(read_\w+|glob|\w+_scan|parquet_\w+|sniff_csv|query_table|getenv)\s*\(|['"](https?|s3|gs|az|hf|file):\/\//i;

/** Why `sql` may not run, or null when it may. */
export function rejectReason(sql: string): string | null {
  const statements = splitStatements(sql).filter((s) => s.sql.trim());
  if (statements.length !== 1) return 'Write exactly one SQL statement.';
  if (!isReadOnlyStatement(sql)) return 'Only a read-only SELECT query is allowed.';
  if (OUTSIDE_ACCESS.test(sql)) {
    return 'Query only the listed tables; reading files, URLs or extensions is not allowed.';
  }
  return null;
}
