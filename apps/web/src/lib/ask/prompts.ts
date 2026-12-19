/**
 * The two prompts behind a plain-English answer.
 *
 * A fixed two-step pipeline rather than an agent loop: small local models are
 * reliable at "write one query for this schema" and at "say this result in a
 * sentence", and unreliable at deciding for themselves which tools to call.
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface TableContext {
  name: string;
  columns: { name: string; type: string }[];
  rowCount?: number;
  /** A few example values per column, so the model can match words to columns. */
  samples?: Record<string, string[]>;
}

export interface ResultPreview {
  columns: string[];
  rows: unknown[][];
  truncated: boolean;
}

const MAX_SCHEMA_CHARS = 6000;
const MAX_RESULT_ROWS = 20;

export function schemaContext(tables: TableContext[], maxChars = MAX_SCHEMA_CHARS): string {
  const blocks: string[] = [];
  let used = 0;
  for (const table of tables) {
    const header =
      table.rowCount === undefined
        ? `Table "${table.name}":`
        : `Table "${table.name}" (${table.rowCount} rows):`;
    const lines = table.columns.map((column) => {
      const examples = table.samples?.[column.name]?.slice(0, 3);
      const suffix = examples?.length
        ? ` e.g. ${examples.map((v) => JSON.stringify(v)).join(', ')}`
        : '';
      return `  "${column.name}" ${column.type}${suffix}`;
    });
    const block = [header, ...lines].join('\n');
    if (used + block.length > maxChars) {
      blocks.push(`(${tables.length - blocks.length} more tables not shown)`);
      break;
    }
    blocks.push(block);
    used += block.length;
  }
  return blocks.join('\n\n');
}

const SQL_SYSTEM = `You translate a question about the user's data into ONE DuckDB SQL query.

Rules:
- Use only the tables and columns listed. Quote identifiers with double quotes.
- Write a single read-only SELECT (CTEs allowed). Never modify data.
- Prefer aggregates (COUNT, SUM, AVG) that answer the question directly.
- If the question lists conditions or a formula, apply them exactly as stated:
  "more than" is >, "at least" is >=, a percentage of X is X * pct / 100.
- When listing rows, add LIMIT 50.

Reply in exactly this format:
RULES: <one line: the filters and formulas you applied, naming the columns>
\`\`\`sql
<the query>
\`\`\``;

export function sqlMessages(
  question: string,
  schema: string,
  previous?: { sql: string; error: string },
): ChatMessage[] {
  const messages: ChatMessage[] = [
    { role: 'system', content: SQL_SYSTEM },
    { role: 'user', content: `${schema}\n\nQuestion: ${question}` },
  ];
  if (previous) {
    messages.push(
      { role: 'assistant', content: `\`\`\`sql\n${previous.sql}\n\`\`\`` },
      {
        role: 'user',
        content: `That query failed: ${previous.error}\nFix it and reply in the same format.`,
      },
    );
  }
  return messages;
}

const ANSWER_SYSTEM = `You answer a question in one or two short sentences using a SQL result.

Rules:
- Use only numbers that appear in the result. Never estimate or invent figures.
- Round large numbers sensibly and keep units the question uses (e.g. ₹).
- Mention the condition applied in plain words, so the reader can check it.
- No SQL, no lists, no preamble.`;

export function answerMessages(
  question: string,
  rules: string | null,
  result: ResultPreview,
): ChatMessage[] {
  return [
    { role: 'system', content: ANSWER_SYSTEM },
    {
      role: 'user',
      content: [
        `Question: ${question}`,
        rules ? `Rules applied: ${rules}` : null,
        `Result:\n${formatResult(result)}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ];
}

export function formatResult(result: ResultPreview): string {
  if (result.rows.length === 0) return '(no rows)';
  const rows = result.rows.slice(0, MAX_RESULT_ROWS).map((row) => row.map(cell).join(' | '));
  const more =
    result.truncated || result.rows.length > MAX_RESULT_ROWS
      ? `\n(only the first ${Math.min(result.rows.length, MAX_RESULT_ROWS)} rows shown)`
      : '';
  return `${result.columns.join(' | ')}\n${rows.join('\n')}${more}`;
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number')
    return Number.isInteger(value) ? String(value) : String(+value.toFixed(4));
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}
