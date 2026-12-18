import { expect, test } from '@playwright/test';

import { SAMPLES, importFile, openWorkbench, runSql } from './helpers';

// A query that keeps DuckDB-WASM busy for several seconds.
const SLOW = 'SELECT sum(a.range * b.range) AS total FROM range(40000) a, range(40000) b';

test.describe('query results and control', () => {
  test('shows integer sums as numbers', async ({ page }) => {
    await openWorkbench(page);
    await importFile(page, SAMPLES.orders, 'orders');
    await page.getByRole('button', { name: 'SQL' }).click();
    await runSql(page, 'SELECT sum(quantity) AS total FROM orders');

    await expect(page.getByText('1 row × 1 col')).toBeVisible();
    await expect(page.getByText(/\[\d+ bytes\]/)).toHaveCount(0);
  });

  test('keeps columns that share a name apart', async ({ page }) => {
    await openWorkbench(page);
    await importFile(page, SAMPLES.orders, 'orders');
    await page.getByRole('button', { name: 'SQL' }).click();
    await runSql(page, "SELECT 1 AS id, 'left side' AS v, 2 AS id, 'right side' AS v");

    await expect(page.getByText('1 row × 4 cols')).toBeVisible();
    await expect(page.getByRole('gridcell', { name: 'left side' })).toBeVisible();
    await expect(page.getByRole('gridcell', { name: 'right side' })).toBeVisible();
  });

  test('a second query does not make the first one fail', async ({ page }) => {
    await openWorkbench(page);
    await importFile(page, SAMPLES.orders, 'orders');
    await page.getByRole('button', { name: 'SQL' }).click();
    await runSql(page, SLOW);
    await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

    await page.getByRole('button', { name: 'New query tab' }).click();
    await runSql(page, 'SELECT 42 AS answer');
    await expect(page.getByRole('gridcell', { name: '42' })).toBeVisible({ timeout: 90_000 });

    // Back on the first tab, the slow query finishes with an answer.
    await page.getByRole('tab').first().click();
    await expect(page.getByText('1 row × 1 col')).toBeVisible({ timeout: 90_000 });
    await expect(page.getByLabel('failed')).toHaveCount(0);
  });

  test('Stop ends a slow query, with Force stop as the fallback', async ({ page }) => {
    await openWorkbench(page);
    await importFile(page, SAMPLES.orders, 'orders');
    await page.getByRole('button', { name: 'SQL' }).click();
    await runSql(page, SLOW);

    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    const forceStop = page.getByRole('button', { name: 'Force stop' });
    await expect(forceStop).toBeVisible();

    page.once('dialog', (dialog) => void dialog.accept());
    const started = Date.now();
    await forceStop.click();
    await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeVisible();
    expect(Date.now() - started).toBeLessThan(10_000);

    // The engine comes back with the imported table.
    await expect(page.getByText('Engine ready')).toBeVisible();
    await runSql(page, 'SELECT count(*) AS n FROM orders');
    await expect(page.getByRole('gridcell', { name: '1500' })).toBeVisible();
  });
});

test.describe('scripts and the table list', () => {
  test('runs a script, shows its last result, and lists the table it made', async ({ page }) => {
    await openWorkbench(page);
    await importFile(page, SAMPLES.orders, 'orders');
    await page.getByRole('button', { name: 'SQL' }).click();
    await runSql(
      page,
      "CREATE TABLE big_orders AS SELECT * FROM orders WHERE quantity > 1;\nSELECT 'done' AS status; -- trailing note",
    );

    await expect(page.getByRole('gridcell', { name: 'done' })).toBeVisible();
    // The sidebar picks up the new table without a reload.
    await expect(page.getByText('big_orders', { exact: true }).first()).toBeVisible();
  });

  test('the Run button runs only the selected text', async ({ page }) => {
    await openWorkbench(page);
    await importFile(page, SAMPLES.orders, 'orders');
    await page.getByRole('button', { name: 'SQL' }).click();
    const editor = page.getByTestId('sql-editor');
    await expect(editor.locator('.monaco-editor')).toBeVisible();
    await editor.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText("SELECT 'first' AS pick\nSELECT 'second' AS pick");
    // Select the second line only.
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Shift+Home');
    await page.getByRole('button', { name: 'Run', exact: true }).click();

    await expect(page.getByRole('gridcell', { name: 'second' })).toBeVisible();
    await expect(page.getByRole('gridcell', { name: 'first' })).toHaveCount(0);
  });
});
