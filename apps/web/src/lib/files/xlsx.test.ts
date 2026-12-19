import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';

import { readSheetNames, readSheetRows } from './xlsx';

function workbook(): Uint8Array {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ['region', 'amount', 'note'],
      ['north', 12.5, 'first'],
      ['south', 7, null],
    ]),
    'Sales',
  );
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['x'], [1]]), 'Other');
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
}

describe('spreadsheet reading', () => {
  it('lists the sheets, first one as the default', async () => {
    expect(await readSheetNames(workbook())).toEqual({
      sheetNames: ['Sales', 'Other'],
      defaultSheet: 'Sales',
    });
  });

  it('reads rows with every column present, empty cells as null', async () => {
    expect(await readSheetRows(workbook())).toEqual([
      { region: 'north', amount: 12.5, note: 'first' },
      { region: 'south', amount: 7, note: null },
    ]);
  });

  it('reads a named sheet, and says so when it is missing', async () => {
    expect(await readSheetRows(workbook(), 'Other')).toEqual([{ x: 1 }]);
    await expect(readSheetRows(workbook(), 'Nope')).rejects.toThrow('"Nope" was not found');
  });

  it('is not open to prototype pollution from sheet headers (CVE-2023-30533)', async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([['__proto__', 'name'], ['{"polluted":true}', 'a']]),
      'S',
    );
    const data = new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
    await readSheetRows(data);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('Excel dates', () => {
  const zones = ['UTC', 'Asia/Kolkata', 'America/New_York', 'Pacific/Auckland'];

  it.each(zones)('keep the day the cell shows in %s', async (zone) => {
    const previous = process.env.TZ;
    process.env.TZ = zone;
    try {
      const book = XLSX.utils.book_new();
      // A date cell for 1 January 2024 (serial 45292), as Excel stores it.
      const sheet = XLSX.utils.aoa_to_sheet([['day'], [45292]]);
      sheet['A2'] = { t: 'n', v: 45292, z: 'yyyy-mm-dd' };
      XLSX.utils.book_append_sheet(book, sheet, 'S');
      const data = new Uint8Array(
        XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer,
      );
      expect(await readSheetRows(data)).toEqual([{ day: '2024-01-01 00:00:00' }]);
    } finally {
      process.env.TZ = previous;
    }
  });
});
