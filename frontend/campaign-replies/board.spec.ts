import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/frontend/campaign-replies/');
  await expect(page.getByRole('button', { name: /12025550101/ })).toBeVisible();
});

test('campaign, sender, language, waiting and unread filters', async ({ page }) => {
  const first = page.getByRole('button', { name: /12025550101/ });
  const second = page.getByRole('button', { name: /12025550102/ });
  await expect(second).toBeVisible();
  for (const [label, value] of [['Campaigns','demo-1'],['Sending numbers','demo-a'],['Languages','en']]) {
    const filter = page.getByLabel(label, { exact: true });
    await filter.selectOption(value);
    await expect(first).toBeVisible();
    await expect(second).toHaveCount(0);
    await filter.selectOption('');
    await expect(second).toBeVisible();
  }
  for (const label of ['Waiting for reply','Unread']) {
    await page.getByLabel(label, { exact: true }).check();
    await expect(first).toBeVisible();
    await expect(second).toHaveCount(0);
    await page.getByLabel(label, { exact: true }).uncheck();
  }
});

test('composer stays bound to original sender and opt-out blocks replies', async ({ page }) => {
  await page.getByRole('button', { name: /12025550101/ }).click();
  await expect(page.getByText('From Number A · Winter event')).toBeVisible();
  await page.getByRole('button', { name: /Use quick reply/ }).click();
  await expect(page.getByRole('textbox', { name: 'Write a reply' })).toHaveValue('Thank you for your reply!');
  await page.getByRole('button', { name: 'Send from Number A' }).click();
  await expect(page.getByRole('log')).toContainText('Thank you for your reply!');
  await page.getByRole('button', { name: /12025550102/ }).click();
  await expect(page.getByText('From Number B · Community update')).toBeVisible();
  await expect(page.getByText('Opted out · Replies disabled')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Write a reply' })).toHaveCount(0);
});

test('desktop screenshot for owner review', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: /12025550101/ }).click();
  await page.screenshot({ path: 'screenshots/desktop.png' });
});

test('mobile navigation and screenshots for owner review', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'screenshots/mobile-list.png' });
  await page.getByRole('button', { name: /12025550101/ }).click();
  await expect(page.getByRole('textbox', { name: 'Write a reply' })).toBeVisible();
  await expect(page.getByRole('button', { name: /12025550102/ })).toBeHidden();
  await page.screenshot({ path: 'screenshots/mobile-chat.png' });
  await page.getByRole('button', { name: 'Back to conversations' }).click();
  await expect(page.getByRole('button', { name: /12025550102/ })).toBeVisible();
});
