import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/frontend/campaign-replies/');
  await expect(page.getByRole('button', { name: /12025550101/ })).toBeVisible();
});

test('visible keyboard focus follows filters, conversations and composer', async ({ page }) => {
  await page.setViewportSize({width: 1440, height: 900});
  const first = page.getByRole('button', {name:/12025550101/});
  const second = page.getByRole('button', {name:/12025550102/});
  const ordered = [
    page.getByLabel('Campaigns', {exact:true}),
    page.getByLabel('Sending numbers', {exact:true}),
    page.getByLabel('Languages', {exact:true}),
    page.getByLabel('Waiting for reply', {exact:true}),
    page.getByLabel('Unread', {exact:true}),
    first, second,
  ];
  await ordered[0].focus();
  for (let i=0; i<ordered.length; i++) {
    await expect(ordered[i]).toBeFocused();
    await expect(ordered[i]).toBeVisible();
    expect(await ordered[i].evaluate(node => {
      const style = getComputedStyle(node);
      return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
    })).toBe(true);
    if(i < ordered.length-1) await page.keyboard.press('Tab');
  }
  await second.press('ArrowUp');
  await first.press('Enter');
  await expect(first).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(second).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('combobox',{name:'Outcome status'})).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('textbox',{name:'Outcome note'})).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button',{name:'Save outcome'})).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button',{name:/Use quick reply/})).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('textbox',{name:'Write a reply'})).toBeFocused();
});

test('symbol actions expose explicit accessible labels and tooltips', async ({ page }) => {
  await page.getByRole('button',{name:/12025550101/}).click();
  const send = page.getByRole('button',{name:'Send from Number A'});
  await expect(send).toHaveAttribute('aria-label','Send from Number A');
  await expect(send).toHaveAttribute('title','Send from Number A');
  await page.evaluate(async () => {
    const path = '/frontend/campaign-replies/board.ts';
    const {mountReplyBoard} = await import(path);
    const root = document.createElement('main');
    document.body.replaceChildren(root);
    mountReplyBoard(root,{list:async()=>{throw new Error('mock failure');},reply:async()=>{}});
  });
  const retry = page.getByRole('button',{name:'Retry loading'});
  await expect(retry).toHaveAttribute('aria-label','Retry loading');
  await expect(retry).toHaveAttribute('title','Retry loading');
});

test('Enter sends while Shift+Enter inserts a newline', async ({ page }) => {
  await page.getByRole('button',{name:/12025550101/}).click();
  const composer = page.getByRole('textbox',{name:'Write a reply'});
  await composer.fill('First line');
  await composer.press('Shift+Enter');
  await composer.pressSequentially('Second line');
  await expect(composer).toHaveValue('First line\nSecond line');
  await expect(page.getByRole('log')).not.toContainText('Second line');
  await composer.press('Enter');
  await expect(page.getByRole('log')).toContainText('Second line');
  await expect(composer).toHaveValue('');
});

test('Escape closes mobile chat and preserves the unsent draft', async ({ page }) => {
  await page.setViewportSize({width:390,height:844});
  const thread=page.getByRole('button',{name:/12025550101/});
  await thread.click();
  const composer=page.getByRole('textbox',{name:'Write a reply'});
  await composer.fill('Unsent draft');
  await composer.press('Escape');
  await expect(thread).toBeVisible();
  await expect(thread).toBeFocused();
  await thread.press('Enter');
  await expect(composer).toHaveValue('Unsent draft');
  await expect(page.getByRole('log')).not.toContainText('Unsent draft');
});
