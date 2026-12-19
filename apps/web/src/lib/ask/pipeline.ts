/**
 * Question in, one-sentence answer out.
 *
 *   1. the model writes one query for the schema (plus its reading of the rules)
 *   2. the query is checked: one statement, read-only, loaded tables only
 *   3. DuckDB runs it in the browser
 *   4. on a check failure or a DuckDB error, the model gets the error and one retry
 *   5. the model says the result in a sentence, using only its numbers
 *
 * The model and the engine are passed in, so the same pipeline runs on the
 * in-browser model, the server fallback, or a scripted fake in tests.
 */

import {
  answerMessages,
  schemaContext,
  sqlMessages,
  type ChatMessage,
  type ResultPreview,
  type TableContext,
} from './prompts';
import { extractSql, rejectReason } from './sql';

export interface Generator {
  /** Shown under the answer: which model produced it. */
  label: string;
  complete(messages: ChatMessage[], options: { maxTokens: number }): Promise<string>;
}

export type RunQuery = (sql: string) => Promise<ResultPreview>;

export type AskStage = 'writing-sql' | 'running' | 'retrying' | 'answering';

export interface AskResult {
  answer: string;
  sql: string;
  rules: string | null;
  result: ResultPreview;
  model: string;
  attempts: number;
}

export class AskError extends Error {
  constructor(
    message: string,
    /** The last query tried, if there was one, so the user can inspect it. */
    readonly sql: string | null = null,
  ) {
    super(message);
    this.name = 'AskError';
  }
}

const MAX_ATTEMPTS = 2;

export async function askQuestion(options: {
  question: string;
  tables: TableContext[];
  generate: Generator;
  run: RunQuery;
  onStage?: (stage: AskStage) => void;
}): Promise<AskResult> {
  const { question, tables, generate, run, onStage } = options;
  if (tables.length === 0) throw new AskError('Load a table first, then ask about it.');

  const schema = schemaContext(tables);
  let previous: { sql: string; error: string } | undefined;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    onStage?.(attempt === 1 ? 'writing-sql' : 'retrying');
    const reply = await generate.complete(sqlMessages(question, schema, previous), {
      maxTokens: 512,
    });
    const parsed = extractSql(reply);
    if (!parsed) {
      previous = {
        sql: reply.trim().slice(0, 2000),
        error: 'No SQL query was found in the reply.',
      };
      continue;
    }

    const reason = rejectReason(parsed.sql);
    if (reason) {
      previous = { sql: parsed.sql, error: reason };
      continue;
    }

    let result: ResultPreview;
    try {
      onStage?.('running');
      result = await run(parsed.sql);
    } catch (error) {
      previous = { sql: parsed.sql, error: errorText(error) };
      continue;
    }

    onStage?.('answering');
    const answer = (
      await generate.complete(answerMessages(question, parsed.rules, result), {
        maxTokens: 160,
      })
    ).trim();

    return {
      answer: answer || 'The query ran, but the model gave no summary. See the result below.',
      sql: parsed.sql,
      rules: parsed.rules,
      result,
      model: generate.label,
      attempts: attempt,
    };
  }

  throw new AskError(
    `Couldn't write a working query for that question (${previous?.error ?? 'unknown error'}). ` +
      'Try naming the table or columns.',
    previous?.sql ?? null,
  );
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.slice(0, 500);
}
