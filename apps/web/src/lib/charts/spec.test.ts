import { describe, expect, it } from 'vitest';

import type { ColumnSchema } from '@/lib/engine/types';
import { DEFAULT_OPTIONS, retargetChart, type ChartSpec } from './spec';

const cols = (...names: [string, ColumnSchema['kind']][]): ColumnSchema[] =>
  names.map(([name, kind]) => ({ name, kind, type: kind === 'number' ? 'BIGINT' : 'VARCHAR' }));

const chart: ChartSpec = {
  version: 1,
  id: 'c1',
  type: 'bar',
  query: 'SELECT region, sum(total) AS revenue FROM orders GROUP BY 1',
  encoding: { x: 'region', y: 'revenue', aggregate: 'sum', series: null, size: null },
  options: { ...DEFAULT_OPTIONS, title: 'Revenue' },
};

describe('retargetChart', () => {
  it('moves the chart to the new query and keeps columns that still exist', () => {
    const next = retargetChart(
      chart,
      'SELECT region, sum(total) AS revenue, count(*) AS n FROM orders GROUP BY 1',
      cols(['region', 'string'], ['revenue', 'number'], ['n', 'number']),
    );
    expect(next.query).toContain('count(*) AS n');
    expect(next.encoding).toMatchObject({ x: 'region', y: 'revenue' });
    expect(next.options.title).toBe('Revenue');
  });

  it('clears an axis whose column is gone', () => {
    const next = retargetChart(
      chart,
      'SELECT region, sum(total) AS revenue FROM orders GROUP BY 1',
      cols(['region', 'string'], ['revenue', 'number']),
    );
    expect(next).toBe(chart); // same query: unchanged

    const renamed = retargetChart(
      { ...chart, encoding: { ...chart.encoding, series: 'channel' } },
      'SELECT region, sum(total) AS revenue FROM orders GROUP BY region',
      cols(['region', 'string'], ['revenue', 'number']),
    );
    expect(renamed.encoding.series).toBeNull();
  });

  it('infers a fresh chart when nothing usable is left', () => {
    const next = retargetChart(
      chart,
      'SELECT city, count(*) AS people FROM customers GROUP BY 1',
      cols(['city', 'string'], ['people', 'number']),
    );
    expect(next.query).toContain('customers');
    expect(next.encoding).toMatchObject({ x: 'city', y: 'people' });
    expect(next.id).toBe('c1');
  });
});
