import { test, expect } from '@playwright/test';

test('inbox loading, failure, retry and genuine empty state are distinct', async ({page}) => {
  await page.goto('/frontend/campaign-replies/');
  await page.evaluate(async () => {
    const path = '/frontend/campaign-replies/board.ts';
    const {mountReplyBoard} = await import(path);
    const root = document.createElement('main');
    document.body.replaceChildren(root);
    let resolveLoad: (rows: unknown[]) => void;
    let rejectLoad: (error: Error) => void;
    Object.assign(window,{
      resolveInbox:()=>resolveLoad([]),
      rejectInbox:()=>rejectLoad(new Error('mock private diagnostic')),
    });
    mountReplyBoard(root,{
      list:()=>new Promise((resolve,reject)=>{resolveLoad=resolve;rejectLoad=reject;}),
      reply:async()=>{throw new Error('Unexpected send');},
    });
  });
  const region = page.getByRole('region',{name:'Campaign conversations'});
  const status = page.getByRole('status');
  const retry = page.getByRole('button',{name:'Retry loading'});
  const empty = 'No campaign conversations yet. Campaign recipients will appear here.';
  await expect(region).toHaveAttribute('aria-busy','true');
  await expect(status).toHaveText('Loading conversations…');
  await expect(region.getByText('Loading conversations…')).toBeVisible();
  await expect(region.getByText(empty)).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await page.screenshot({path:'screenshots/inbox-loading.png'});
  await page.evaluate(()=> (window as unknown as {rejectInbox:()=>void}).rejectInbox());
  await expect(region).toHaveAttribute('aria-busy','false');
  await expect(region.getByRole('alert')).toHaveText('Could not load campaign conversations.');
  await expect(region.getByText(empty)).toHaveCount(0);
  await expect(page.getByText('mock private diagnostic')).toHaveCount(0);
  await expect(retry).toBeVisible();
  await page.screenshot({path:'screenshots/inbox-error.png'});
  await retry.click();
  await expect(region).toHaveAttribute('aria-busy','true');
  await expect(status).toHaveText('Loading conversations…');
  await expect(region.getByRole('alert')).toHaveCount(0);
  await page.evaluate(()=> (window as unknown as {resolveInbox:()=>void}).resolveInbox());
  await expect(region).toHaveAttribute('aria-busy','false');
  await expect(status).toHaveText(empty);
  await expect(region.getByText(empty)).toBeVisible();
  await expect(retry).toHaveCount(0);
  await expect(page.getByRole('textbox',{name:'Write a reply'})).toHaveCount(0);
  await page.screenshot({path:'screenshots/inbox-empty.png'});
});
