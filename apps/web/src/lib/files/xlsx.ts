/**
 * Spreadsheet parsing.
 *
 * DuckDB has no spreadsheet reader in the WASM build, so XLSX is the one format
 * that needs a JS parsing pass before it reaches the engine. SheetJS is loaded
 * dynamically so its considerable weight is only paid by users who actually
 * open a spreadsheet.
 */

export interface SheetPreview {
  sheetNames: string[];
  /** The first sheet, which the import dialog offers as the default. */
  defaultSheet: string;
}

export async function readSheetNames(data: Uint8Array): Promise<SheetPreview> {
  const XLSX = await import('xlsx');
  // `bookSheets` skips cell parsing — we only need the sheet list to populate
  // the picker, and workbooks can be large.
  const workbook = XLSX.read(data, { type: 'array', bookSheets: true });
  const sheetNames = workbook.SheetNames ?? [];
  return { sheetNames, defaultSheet: sheetNames[0] ?? '' };
}

/**
 * Parse one sheet into row objects, ready for `importJsonRows`.
 *
 * `defval: null` matters: without it SheetJS omits empty cells entirely, and
 * rows would then disagree about which keys exist — DuckDB's JSON reader would
 * infer a different schema depending on which row it sampled.
 */
export async function readSheetRows(
  data: Uint8Array,
  sheetName?: string,
): Promise<Record<string, unknown>[]> {
  const XLSX = await import('xlsx');
  const workbook = XLSX.read(data, { type: 'array', cellDates: true });

  const name = sheetName ?? workbook.SheetNames[0];
  if (!name) throw new Error('The workbook has no sheets.');

  const sheet = workbook.Sheets[name];
  if (!sheet) throw new Error(`Sheet "${name}" was not found in this workbook.`);

  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: null,
    raw: true,
  });

  return rows.map(normalizeRow);
}

/**
 * Dates become `YYYY-MM-DD HH:MM:SS` text so DuckDB infers a timestamp.
 *
 * SheetJS builds a cell's Date at that wall-clock time in the browser's time
 * zone, so the *local* parts are what the cell shows. `toISOString()` would
 * convert to UTC and, east of Greenwich, turn 1 January into 31 December.
 */
function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = value instanceof Date ? localDateTime(value) : value;
  }
  return out;
}

export function localDateTime(date: Date): string {
  if (Number.isNaN(date.getTime())) return '';
  // Round to the second: SheetJS dates can carry sub-second noise from the
  // serial-number conversion (and old time-zone offsets have odd seconds).
  const rounded = new Date(Math.round(date.getTime() / 1000) * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${rounded.getFullYear()}-${pad(rounded.getMonth() + 1)}-${pad(rounded.getDate())} ` +
    `${pad(rounded.getHours())}:${pad(rounded.getMinutes())}:${pad(rounded.getSeconds())}`
  );
}
