import { expect, test } from '@playwright/test';

import { SAMPLES, importFile, openWorkbench } from './helpers';

test.describe('ask your data', () => {
  test('explains why no model can run when there is neither WebGPU nor a server', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
    });
    await openWorkbench(page);
    await page.getByRole('button', { name: 'Toggle Ask your data' }).click();

    const panel = page.getByRole('complementary', { name: 'Ask your data' });
    await expect(panel.getByText(/this browser has no WebGPU/i)).toBeVisible();
    await expect(
      panel.getByText('Unavailable: No workbench server is configured.'),
    ).toBeVisible();
    await expect(panel.getByText(/No model can run here yet/)).toBeVisible();
    await expect(panel.getByRole('textbox', { name: 'Your question' })).toBeDisabled();
  });

  test('picking the on-device model is remembered and enables the question box', async ({
    page,
  }) => {
    // A stand-in adapter: enough for the capability check, which is all this
    // test exercises (the model itself is never loaded here).
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'gpu', {
        value: { requestAdapter: async () => ({}) },
        configurable: true,
      });
    });
    await openWorkbench(page);
    await importFile(page, SAMPLES.orders, 'orders');
    await page.getByRole('button', { name: 'Toggle Ask your data' }).click();

    const panel = page.getByRole('complementary', { name: 'Ask your data' });
    await panel.getByRole('button', { name: /On this device/ }).click();
    await expect(panel.getByRole('textbox', { name: 'Your question' })).toBeEnabled();

    await page.reload();
    const again = page.getByRole('complementary', { name: 'Ask your data' });
    await expect(again.getByRole('button', { name: 'On this device' })).toBeVisible();
    await expect(again.getByText(/Ask a question in plain English/)).toBeVisible();
  });
});
