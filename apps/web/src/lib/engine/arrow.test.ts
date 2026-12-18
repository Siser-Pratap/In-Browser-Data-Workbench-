import { describe, expect, it } from 'vitest';

import { Field, Int32, RecordBatch, Schema, Struct, Table, Utf8, makeData, makeVector, vectorFromArray } from 'apache-arrow';

import { arrowToResult, decimalWordsToValue, normalizeValue } from './arrow';

describe('normalizeValue', () => {
  it('passes primitives through', () => {
    expect(normalizeValue('hello')).toBe('hello');
    expect(normalizeValue(42)).toBe(42);
    expect(normalizeValue(true)).toBe(true);
  });

  it('maps null and undefined to null', () => {
    expect(normalizeValue(null)).toBeNull();
    expect(normalizeValue(undefined)).toBeNull();
  });

  it('keeps small bigints as numbers', () => {
    expect(normalizeValue(123n)).toBe(123);
    expect(typeof normalizeValue(123n)).toBe('number');
  });

  it('keeps large bigints as strings, to preserve exactness', () => {
    // Past 2^53 a JS number silently rounds; the true digits must survive.
    const big = 9_007_199_254_740_993n; // 2^53 + 1
    expect(normalizeValue(big)).toBe('9007199254740993');
  });

  it('renders objects as JSON rather than [object Object]', () => {
    expect(normalizeValue({ a: 1, b: 'x' })).toBe('{"a":1,"b":"x"}');
  });

  it('does not throw on a bigint nested in an object', () => {
    expect(normalizeValue({ n: 10n })).toBe('{"n":"10"}');
  });

  it('summarises binary views instead of dumping bytes', () => {
    expect(normalizeValue(new Uint8Array([1, 2, 3]))).toBe('[3 bytes]');
  });
});

describe('decimalWordsToValue', () => {
  it('reads an integer sum (scale 0) as a number, not "[4 bytes]"', () => {
    expect(decimalWordsToValue(new Uint32Array([29128, 0, 0, 0]), 0)).toBe(29128);
  });

  it('applies the scale', () => {
    expect(decimalWordsToValue(new Uint32Array([225000, 0, 0, 0]), 2)).toBe(2250);
    expect(decimalWordsToValue(new Uint32Array([5, 0, 0, 0]), 2)).toBe(0.05);
  });

  it('reads negative values in two\'s complement', () => {
    const minusOneTwentyFive = new Uint32Array([2 ** 32 - 125, 2 ** 32 - 1, 2 ** 32 - 1, 2 ** 32 - 1]);
    expect(decimalWordsToValue(minusOneTwentyFive, 2)).toBe(-1.25);
  });

  it('keeps values beyond 2^53 exact as text', () => {
    // 2^64 = 18446744073709551616
    expect(decimalWordsToValue(new Uint32Array([0, 0, 1, 0]), 0)).toBe('18446744073709551616');
  });
});

describe('arrowToResult', () => {
  it('keeps columns that share a name apart (SELECT l.*, r.*)', () => {
    const fields = [
      new Field('id', new Int32()),
      new Field('value', new Utf8()),
      new Field('id', new Int32()),
      new Field('value', new Utf8()),
    ];
    const children = [
      makeVector(Int32Array.from([1])).data[0]!,
      vectorFromArray(['left'], new Utf8()).data[0]!,
      makeVector(Int32Array.from([1])).data[0]!,
      vectorFromArray(['right'], new Utf8()).data[0]!,
    ];
    const data = makeData({ type: new Struct(fields), length: 1, nullCount: 0, children });
    const table = new Table([new RecordBatch(new Schema(fields), data)]);

    const result = arrowToResult(table, 0);
    expect(result.columns.map((column) => column.name)).toEqual(['id', 'value', 'id', 'value']);
    expect(result.rows).toEqual([[1, 'left', 1, 'right']]);
  });
});
