import { describe, expect, it, vi } from 'vitest';

const texts: string[] = [];
const images: string[] = [];
vi.mock('jspdf', () => ({
  jsPDF: class {
    setFillColor() {}
    rect() {}
    setTextColor() {}
    setFontSize() {}
    addPage() {}
    text(text: string) {
      texts.push(text);
    }
    addImage(png: string) {
      images.push(png);
    }
    output() {
      return new Blob();
    }
  },
}));

import { DEFAULT_OPTIONS, type ChartSpec } from '@/lib/charts/spec';
import type { QueryResult } from '@/lib/engine/types';

import { dashboardToPdf } from './dashboard';

function spec(type: ChartSpec['type'], title: string): ChartSpec {
  return {
    version: 1,
    id: title,
    type,
    query: 'SELECT 1',
    encoding: { x: null, y: 'total', aggregate: 'sum', series: null, size: null },
    options: { ...DEFAULT_OPTIONS, title },
  };
}

function result(columns: string[], rows: unknown[][]): QueryResult {
  return {
    columns: columns.map((name) => ({ name, type: 'VARCHAR', kind: 'string' as const })),
    rows,
    rowCount: rows.length,
    elapsedMs: 0,
  } as QueryResult;
}

describe('dashboardToPdf', () => {
  it('includes big-number and table tiles, not only charts', async () => {
    await dashboardToPdf(
      { id: 'd', name: 'Sales', items: [], filters: [], updatedAt: 0 } as never,
      [
        { spec: spec('bar', 'By region'), result: result(['x', 'y'], []), png: 'data:image/png;base64,' },
        { spec: spec('kpi', 'Revenue'), result: result(['y'], [[1234]]), png: null },
        { spec: spec('table', 'Orders'), result: result(['id', 'city'], [[7, 'Pune']]), png: null },
      ],
      'light',
    );
    expect(images).toHaveLength(1);
    expect(texts).toEqual(expect.arrayContaining(['By region', 'Revenue', 'Orders', 'city', 'Pune', '7']));
    expect(texts.some((text) => text.includes('1,234') || text.includes('1.2'))).toBe(true);
  });
});
