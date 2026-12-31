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

test('keyboard navigation and focus restoration', async ({ page }) => {
  const first = page.getByRole('button', { name: /12025550101/ });
  const second = page.getByRole('button', { name: /12025550102/ });
  await first.focus();
  await first.press('ArrowDown');
  await expect(second).toBeFocused();
  await second.press('Home');
  await expect(first).toBeFocused();
  await first.press('End');
  await expect(second).toBeFocused();
  await second.press('ArrowUp');
  await expect(first).toBeFocused();
  await first.press('Enter');
  await expect(first).toBeFocused();
  await expect(page.getByRole('log')).toBeVisible();
  const campaign = page.getByLabel('Campaigns', { exact: true });
  await campaign.focus();
  await campaign.selectOption('demo-1');
  await expect(campaign).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Back to conversations' }).click();
  await expect(first).toBeFocused();
  await first.press('Enter');
  await expect(page.locator('.campaign-chat header')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(first).toBeFocused();
});

test('filtered empty state announces and clears filters', async ({ page }) => {
  await page.getByLabel('Campaigns', { exact: true }).selectOption('demo-1');
  await page.getByLabel('Sending numbers', { exact: true }).selectOption('demo-b');
  await expect(page.getByRole('status')).toHaveText('No matching conversations. Change or clear the filters.');
  await expect(page.locator('.campaign-thread')).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByLabel('Campaigns', { exact: true })).toBeFocused();
  await expect(page.locator('.campaign-thread')).toHaveCount(2);
});

test('loading, empty and load-error announcements with recovery', async ({ page }) => {
  // Mount the real component with a controlled transport, not a second UI.
  await page.evaluate(async () => {
    const modulePath = '/frontend/campaign-replies/board.ts';
    const { mountReplyBoard } = await import(modulePath);
    const root = document.createElement('main');
    document.body.replaceChildren(root);
    let attempts = 0;
    mountReplyBoard(root, {
      list: () => {
        attempts++;
        if (attempts === 1) return new Promise((_, reject) => {
          Object.assign(window, { rejectBoardLoad: () => reject(new Error('mock failure')) });
        });
        return Promise.resolve([]);
      },
      reply: async () => { throw new Error('unexpected reply'); },
    });
  });
  await expect(page.getByRole('status')).toHaveText('Loading conversations…');
  await expect(page.getByRole('region', { name: 'Campaign conversations' })).toHaveAttribute('aria-busy','true');
  await page.evaluate(() => (window as unknown as { rejectBoardLoad: () => void }).rejectBoardLoad());
  await expect(page.getByRole('alert')).toHaveText('Could not load campaign conversations.');
  await expect(page.getByRole('region', { name: 'Campaign conversations' })).toHaveAttribute('aria-busy','false');
  await page.getByRole('button', { name: 'Retry loading' }).click();
  await expect(page.getByRole('status')).toHaveText('No campaign conversations yet. Campaign recipients will appear here.');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(0);
});
