import { describe, expect, it } from 'vitest';

import { mapPosition, replaceFragment } from './fragment';

const buffer = 'SELECT 1;\n\n-- try this\nSELECT amout\nFROM t;\n';

describe('replaceFragment', () => {
  it('replaces only the selection that ran', () => {
    expect(replaceFragment(buffer, 'SELECT amout\nFROM t', 'SELECT amount\nFROM t')).toBe(
      'SELECT 1;\n\n-- try this\nSELECT amount\nFROM t;\n',
    );
  });

  it('replaces the whole buffer when the whole buffer ran', () => {
    expect(replaceFragment('  SELECT 1  ', 'SELECT 1', 'SELECT 2')).toBe('SELECT 2');
  });

  it('gives up when the fragment is gone or ambiguous', () => {
    expect(replaceFragment(buffer, 'SELECT 9', 'x')).toBeNull();
    expect(replaceFragment('SELECT 1; SELECT 1', 'SELECT 1', 'x')).toBeNull();
  });
});

describe('mapPosition', () => {
  it('shifts positions by where the selection starts', () => {
    expect(mapPosition(buffer, 'SELECT amout\nFROM t', { line: 1, column: 8 })).toEqual({
      line: 4,
      column: 8,
    });
    expect(mapPosition(buffer, 'SELECT amout\nFROM t', { line: 2, column: 6 })).toEqual({
      line: 5,
      column: 6,
    });
    expect(mapPosition('SELECT 1; SELECT x', 'SELECT x', { line: 1, column: 8 })).toEqual({
      line: 1,
      column: 18,
    });
  });

  it('keeps positions when the whole buffer ran', () => {
    expect(mapPosition('\nSELECT x', 'SELECT x', { line: 1, column: 8 })).toEqual({
      line: 2,
      column: 8,
    });
  });
});
