import { test, expect, type Page } from '@playwright/test';
import type { Conversation } from './api';

function conversation(phone: string, instanceId: string, createdAt: string, optedOut = false): Conversation {
  return {
    campaignId: 'demo', campaignName: 'Demo campaign', phone, instanceId,
    senderLabel: instanceId, language: 'en', unread: 0, waiting: true,
    optedOut, quickReplies: ['Thank you'],
    messages: [{ id: phone, direction: 'inbound', text: optedOut ? 'STOP' : 'Question', createdAt }],
  };
}

async function mount(page: Page, rows: Conversation[]) {
  await page.goto('/frontend/campaign-replies/');
  await page.evaluate(async (data) => {
    const modulePath = '/frontend/campaign-replies/board.ts';
    const { mountReplyBoard } = await import(modulePath);
    const root = document.createElement('main');
    document.body.replaceChildren(root);
    mountReplyBoard(root, {
      list: async () => data,
      reply: async () => { throw new Error('Unexpected reply in state test'); },
    });
  }, rows);
}

test('empty board explains what will appear and offers no composer', async ({ page }) => {
  await mount(page, []);
  const message = 'No campaign conversations yet. Campaign recipients will appear here.';
  await expect(page.getByRole('status')).toHaveText(message);
  await expect(page.getByRole('region', {name:'Campaign conversations'}).getByText(message)).toBeVisible();
  await expect(page.locator('.campaign-thread')).toHaveCount(0);
  await expect(page.getByRole('textbox', {name:'Write a reply'})).toHaveCount(0);
  await page.screenshot({path:'screenshots/empty-board.png'});
});

test('opted-out conversation explains why replies are disabled', async ({ page }) => {
  await mount(page, [conversation('+12025550101','Number A','2026-12-23T12:00:00Z',true)]);
  await page.getByRole('button',{name:/12025550101/}).click();
  const chat = page.getByRole('region',{name:'Selected conversation'});
  await expect(chat.getByText('Opted out · Replies disabled')).toBeVisible();
  await expect(chat.getByRole('textbox',{name:'Write a reply'})).toHaveCount(0);
  await expect(chat.getByRole('button',{name:/Send from|Use quick reply/})).toHaveCount(0);
  await page.screenshot({path:'screenshots/opted-out.png'});
});

test('waiting conversations are ordered oldest first across sending numbers', async ({ page }) => {
  // Deliberately unsorted transport input: the board must not depend on catalog order.
  await mount(page, [
    conversation('+12025550103','Number A','2026-12-23T14:00:00Z'),
    conversation('+12025550101','Number B','2026-12-23T10:00:00Z'),
    conversation('+12025550102','Number A','2026-12-23T12:00:00Z'),
  ]);
  await page.getByLabel('Waiting for reply',{exact:true}).check();
  await expect(page.locator('.campaign-thread strong')).toHaveText([
    '+12025550101', '+12025550102', '+12025550103',
  ]);
});
