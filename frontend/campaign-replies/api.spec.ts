import { test, expect } from '@playwright/test';
import { createApi } from './api';

const campaigns = [{id:'winter event',name:'Winter event'},{id:'community',name:'Community update'}];
const catalog = {
  campaigns: async () => campaigns,
  senderLabel: (id: string) => id === 'sender-a' ? 'Number A' : 'Number B',
  quickReplies: (language: string) => language === 'en' ? ['Thank you!'] : ['Merci !'],
};
const phone = '+12025550101';
function row(campaignId: string, instanceId: string, language: string, optedOut = false) {
  return {campaignId, phone, instanceId, language, optedOut, replies:[
    {id:'m1',direction:'inbound',text:'Question',createdAt:'2026-12-23T12:00:00Z'},
  ]};
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status,headers:{'Content-Type':'application/json'}});

test('combines per-campaign conversations without inventing unread counts', async () => {
  const calls: string[] = [];
  const api = createApi(async (path, init) => {
    expect(init?.method ?? 'GET').toBe('GET');
    calls.push(path);
    if(path === '/campaigns/winter%20event/replies') return json({conversations:[row('winter event','sender-a','en')]});
    if(path === '/campaigns/community/replies') return json({conversations:[row('community','sender-b','fr',true)]});
    throw new Error('Unexpected mocked route');
  },catalog);
  const rows = await api.list();
  expect(calls.sort()).toEqual(['/campaigns/community/replies','/campaigns/winter%20event/replies']);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({campaignId:'winter event',campaignName:'Winter event',instanceId:'sender-a',senderLabel:'Number A',phone,waiting:true,unread:0,quickReplies:['Thank you!']});
  expect(rows[1]).toMatchObject({campaignId:'community',campaignName:'Community update',instanceId:'sender-b',senderLabel:'Number B',phone,unread:0,optedOut:true,quickReplies:['Merci !']});
  expect(rows[0].messages).toEqual(row('winter event','sender-a','en').replies);
});

test('reply uses the selected campaign and original sending number', async () => {
  const posts: {path:string;body:unknown;type:unknown}[] = [];
  const api = createApi(async (path, init) => {
    if(init?.method === 'POST') {
      posts.push({path,body:JSON.parse(String(init.body)),type:new Headers(init.headers).get('Content-Type')});
      return json({},201);
    }
    return json({conversations:path.includes('winter')?[row('winter event','sender-a','en')]:[row('community','sender-b','fr',true)]});
  },catalog);
  const [first,second] = await api.list();
  await api.reply(first,'  Answer  ');
  await expect(api.reply(second,'Blocked')).rejects.toThrow('Reply unavailable');
  await expect(api.reply(first,'   ')).rejects.toThrow('Reply unavailable');
  expect(posts).toEqual([{path:'/campaigns/winter%20event/replies',body:{phone,instanceId:'sender-a',text:'Answer'},type:'application/json'}]);
});

test('HTTP errors propagate to the existing board announcements', async ({page}) => {
  await page.goto('/frontend/campaign-replies/');
  await page.evaluate(async () => {
    const apiPath = '/frontend/campaign-replies/api.ts';
    const boardPath = '/frontend/campaign-replies/board.ts';
    const {createApi} = await import(apiPath);
    const {mountReplyBoard} = await import(boardPath);
    const root = document.createElement('main');
    document.body.replaceChildren(root);
    let failList = true;
    const api = createApi(async (path: string, init?: RequestInit) => {
      if(path !== '/campaigns/example/replies') throw new Error('Unexpected mock route');
      if(init?.method === 'POST') return new Response('private mock diagnostic', {status:409});
      if(failList) {failList=false;return new Response('private mock diagnostic',{status:503});}
      return Response.json({conversations:[{campaignId:'example',phone:'+12025550101',instanceId:'sender-a',language:'en',optedOut:false,replies:[{id:'m1',direction:'inbound',text:'Question',createdAt:'2026-12-23T12:00:00Z'}]}]});
    },{campaigns:async()=>[{id:'example',name:'Example'}],senderLabel:()=> 'Number A'});
    mountReplyBoard(root,api);
  });
  await expect(page.getByRole('alert')).toHaveText('Could not load campaign conversations.');
  await page.getByRole('button',{name:'Retry loading'}).click();
  await page.getByRole('button',{name:/12025550101/}).click();
  await page.getByRole('textbox',{name:'Write a reply'}).fill('Answer');
  await page.getByRole('button',{name:'Send from Number A'}).click();
  await expect(page.getByRole('region',{name:'Selected conversation'}).getByRole('alert')).toHaveText('Could not send reply. Check the conversation before trying again.');
  await expect(page.getByRole('textbox',{name:'Write a reply'})).toHaveValue('Answer');
  await expect(page.getByText('private mock diagnostic')).toHaveCount(0);
});
