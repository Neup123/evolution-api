import { test, expect } from '@playwright/test';

const phone = '+972501234567';
const message = 'שלום, אפשר להתקשר למספר +972501234567 היום?';
const answer = 'כן, תודה רבה';

test('Hebrew RTL content and mobile filters and composer remain usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/frontend/campaign-replies/');
  await page.evaluate(async ({phone,message}) => {
    const modulePath = '/frontend/campaign-replies/board.ts';
    const { mountReplyBoard } = await import(modulePath);
    document.documentElement.dir = 'rtl';
    const root = document.createElement('main');
    document.body.replaceChildren(root);
    const rows = [
      { campaignId:'he', campaignName:'אירוע קהילתי', phone, instanceId:'sender-a', senderLabel:'Number A',
        language:'he', unread:1, waiting:true, optedOut:false, quickReplies:['תודה'],
        messages:[{id:'m1',direction:'inbound',text:message,createdAt:'2026-12-23T12:00:00Z'}] },
      { campaignId:'en', campaignName:'Community update', phone:'+12025550101', instanceId:'sender-b',
        senderLabel:'Number B', language:'en', unread:0, waiting:false, optedOut:false, quickReplies:[],messages:[] },
    ];
    mountReplyBoard(root,{
      list:async()=>structuredClone(rows),
      reply:async(thread: {phone:string;instanceId:string},text:string)=>{
        const row=rows.find(r=>r.phone===thread.phone && r.instanceId===thread.instanceId);
        if(!row) throw new Error('Unexpected mock reply');
        row.messages.push({id:'m2',direction:'outbound',text,createdAt:'2026-12-23T13:00:00Z'});
      },
    });
  }, {phone,message});
  const board = page.locator('.campaign-board');
  const first = page.getByRole('button',{name:/972501234567/});
  await expect(board).toHaveCSS('direction','rtl');
  await expect(first).toContainText(phone);
  await expect(first).toContainText(message);
  const campaign = page.getByLabel('Campaigns',{exact:true});
  await campaign.selectOption('he');
  await page.getByLabel('Sending numbers',{exact:true}).selectOption('sender-a');
  await page.getByLabel('Languages',{exact:true}).selectOption('he');
  await page.getByLabel('Waiting for reply',{exact:true}).check();
  await expect(page.locator('.campaign-thread')).toHaveCount(1);
  await expect(first).toBeInViewport();
  await page.screenshot({path:'screenshots/rtl-mobile-list.png'});
  await first.click();
  const chat=page.getByRole('region',{name:'Selected conversation'});
  await expect(chat).toHaveCSS('direction','rtl');
  await expect(chat.getByRole('log')).toContainText(message);
  await expect(chat.locator('header strong')).toHaveText(phone);
  const composer=chat.getByRole('textbox',{name:'Write a reply'});
  await composer.fill(answer);
  await expect(composer).toHaveValue(answer);
  await expect(composer).toBeInViewport();
  const send=chat.getByRole('button',{name:'Send from Number A'});
  await expect(send).toBeInViewport();
  await expect(send).toBeEnabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({path:'screenshots/rtl-mobile-chat.png'});
  await send.click();
  await expect(chat.getByRole('log')).toContainText(answer);
  await chat.getByRole('button',{name:'Back to conversations'}).click();
  await expect(campaign).toHaveValue('he');
  await expect(first).toBeVisible();
});
