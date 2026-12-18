import {
  Type,
  type DataType,
  type Field,
  type RecordBatch,
  type Schema,
  type Table,
} from 'apache-arrow';

import type { ColumnSchema, QueryResult } from './types';
import { kindForDuckDbType } from './types';

/** A thing you can read columns out of positionally — an Arrow Table or batch. */
interface RowSource {
  numRows: number;
  getChildAt(index: number): { get(row: number): unknown } | null;
}

/**
 * Convert an Arrow table into plain rows for the grid.
 *
 * Arrow is how DuckDB hands results back and it's why results are cheap to
 * move, but React can't render an Arrow vector. This is the one place the
 * zero-copy representation is materialised, so it's the one place that pays —
 * hence the caller always applies a LIMIT first.
 */
export function arrowToResult(table: Table, elapsedMs: number): QueryResult {
  const plan = planFor(table.schema.fields);
  const rows: unknown[][] = [];
  appendRows(rows, table as unknown as RowSource, plan, Infinity);
  return { columns: plan.columns, rows, rowCount: rows.length, elapsedMs };
}

/**
 * Convert a streamed result into plain rows, stopping at `maxRows`.
 *
 * Streaming is what makes a user-written query cancellable (see
 * `DataEngine.runQuery`), and it's also the row cap's natural home: a
 * `SELECT *` over ten million rows should fill the grid and stop, not try to
 * build a ten-million-element JS array first.
 */
export function batchesToResult(
  schema: Schema,
  batches: readonly RecordBatch[],
  elapsedMs: number,
  maxRows = Infinity,
): QueryResult {
  const plan = planFor(schema.fields);
  const rows: unknown[][] = [];
  for (const batch of batches) {
    if (rows.length >= maxRows) break;
    appendRows(rows, batch as unknown as RowSource, plan, maxRows);
  }
  return {
    columns: plan.columns,
    rows,
    rowCount: rows.length,
    elapsedMs,
    truncated: rows.length >= maxRows,
  };
}

interface ReadPlan {
  columns: ColumnSchema[];
  converters: Converter[];
}

function planFor(fields: readonly Field[]): ReadPlan {
  return {
    columns: fields.map((field) => {
      const type = String(field.type);
      return { name: field.name, type, kind: kindForDuckDbType(type) };
    }),
    // Temporal columns arrive as plain numbers, so the *field type* decides how
    // to read them — the value alone can't tell you whether 19000 is a day count
    // or a quantity.
    converters: fields.map((field) => converterFor(field.type)),
  };
}

function appendRows(
  into: unknown[][],
  source: RowSource,
  { columns, converters }: ReadPlan,
  maxRows: number,
): void {
  // Read by column *position*, not name. A row object is keyed by name, so two
  // columns called `id` (as `SELECT l.*, r.*` produces) collapse into one and
  // the grid shows the same value twice.
  const vectors = columns.map((_, index) => source.getChildAt(index));
  for (let i = 0; i < source.numRows && into.length < maxRows; i++) {
    into.push(
      vectors.map((vector, index) => {
        const convert = converters[index] ?? normalizeValue;
        return convert(vector ? vector.get(i) : null);
      }),
    );
  }
}

type Converter = (value: unknown) => unknown;

/**
 * How to render one Arrow temporal type.
 *
 * DuckDB-WASM's Arrow row proxy already normalises Date and Timestamp columns
 * to **epoch-milliseconds** before handing them out — a `Date32<DAY>` value
 * comes back as `1783641600000`, not a day count. Verified with a probe against
 * a real import; an earlier version re-scaled by the storage unit and produced
 * "Invalid date". So there's no unit arithmetic here: turn the millisecond
 * number into a readable string, and leave `Time` (time-of-day, no date) to
 * `normalizeValue`.
 */
function converterFor(type: DataType): Converter {
  switch (type.typeId) {
    case Type.Date:
      return (value) => {
        const epochMs = toEpochNumber(value);
        return epochMs === null ? normalizeValue(value) : isoDate(new Date(epochMs));
      };

    case Type.Timestamp:
      return (value) => {
        const epochMs = toEpochNumber(value);
        return epochMs === null ? normalizeValue(value) : isoDateTime(new Date(epochMs));
      };

    case Type.Decimal: {
      // The engine opens with `castDecimalToDouble`, so DECIMAL and HUGEINT
      // results normally arrive as plain doubles. This is the fallback for a
      // connection that doesn't: Arrow hands a decimal out as its raw 32-bit
      // words, which would otherwise render as "[4 bytes]".
      const scale = (type as unknown as { scale?: number }).scale ?? 0;
      return (value) =>
        ArrayBuffer.isView(value) && !(value instanceof DataView)
          ? decimalWordsToValue(value as unknown as ArrayLike<number>, scale)
          : normalizeValue(value);
    }

    default:
      return normalizeValue;
  }
}

/**
 * Decode an Arrow decimal (little-endian two's-complement 32-bit words) into a
 * number when it is exactly representable, or into exact decimal text when it
 * is not.
 */
export function decimalWordsToValue(words: ArrayLike<number>, scale: number): number | string {
  let unscaled = 0n;
  for (let i = words.length - 1; i >= 0; i--) {
    unscaled = (unscaled << 32n) | BigInt((words[i] ?? 0) >>> 0);
  }
  const bits = BigInt(words.length * 32);
  if (words.length > 0 && unscaled >= 1n << (bits - 1n)) unscaled -= 1n << bits;

  const negative = unscaled < 0n;
  const digits = (negative ? -unscaled : unscaled).toString().padStart(scale + 1, '0');
  const text =
    (negative ? '-' : '') +
    (scale > 0 ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits);

  const safe = unscaled >= BigInt(Number.MIN_SAFE_INTEGER) && unscaled <= BigInt(Number.MAX_SAFE_INTEGER);
  return safe ? Number(text) : text;
}

function toEpochNumber(value: unknown): number | null {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Date) return value.getTime();
  return null;
}

function isoDate(date: Date): string {
  return Number.isNaN(date.getTime()) ? 'Invalid date' : date.toISOString().slice(0, 10);
}

function isoDateTime(date: Date): string {
  if (Number.isNaN(date.getTime())) return 'Invalid date';
  // Drop the trailing `Z`/millis noise: these are wall-clock values from the
  // user's file, not instants in a timezone we know anything about.
  return date.toISOString().slice(0, 23).replace('T', ' ').replace(/\.000$/, '');
}

/**
 * Make an Arrow value renderable and structured-cloneable.
 *
 * Values cross a worker boundary via postMessage, so anything that isn't
 * cloneable has to be flattened here rather than at the render site: BigInt
 * clones but breaks `JSON.stringify` and React's text rendering, and Arrow's
 * nested vectors don't survive the trip at all.
 */
export function normalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;

  if (typeof value === 'bigint') {
    // Beyond 2^53 a JS number is no longer exact; keep those as text so the
    // grid shows the true value instead of a silently rounded one.
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }

  if (value instanceof Date) return isoDateTime(value);

  if (ArrayBuffer.isView(value)) {
    return `[${(value as unknown as ArrayLike<number>).length} bytes]`;
  }

  if (typeof value === 'object') {
    // Structs, lists and maps: show them as JSON rather than "[object Object]".
    try {
      return JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v));
    } catch {
      return String(value);
    }
  }

  return value;
}
