import { describe, expect, it, vi } from 'vitest';

vi.mock('@duckdb/duckdb-wasm', () => ({}));

import { stripTrailingSemicolon } from './engine';

describe('stripTrailingSemicolon', () => {
  it('drops the semicolon and any comment after it', () => {
    expect(stripTrailingSemicolon('SELECT * FROM t; -- note')).toBe('SELECT * FROM t');
    expect(stripTrailingSemicolon('SELECT 1;;  ')).toBe('SELECT 1');
  });

  it('keeps a comment before the end, which the caller wraps on its own line', () => {
    expect(stripTrailingSemicolon('SELECT * FROM t -- note')).toBe('SELECT * FROM t -- note');
  });

  it('leaves a semicolon inside a string alone', () => {
    expect(stripTrailingSemicolon("SELECT ';' AS s;")).toBe("SELECT ';' AS s");
  });
});
