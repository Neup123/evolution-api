import {test,expect} from '@playwright/test';
import {createMockResultsApi,defaultStatuses} from './results-api';

test('custom outcome configuration drives statistics and both exports',async()=>{
  const api=createMockResultsApi([...defaultStatuses,{id:'custom',name:'Custom success',color:'#123456',countsAsSuccess:true}]);
  await api.outcome('demo-1','+12025550101','custom','Confirmed');
  const stats=await api.stats('demo-1');
  expect(stats.totals.successes).toBe(1);
  expect(stats.byStatus.find(s=>s.status.id==='custom')).toMatchObject({count:1,rate:50});
  const rows=JSON.parse(await (await api.export('demo-1','json')).text());
  expect(rows).toHaveLength(stats.totals.recipients);
  expect(rows[0]).toMatchObject({outcomeStatusId:'custom',outcomeStatusName:'Custom success',note:'Confirmed'});
  const csv=await (await api.export('demo-1','csv')).text();
  expect(csv).toContain('Custom success');
  expect(csv).toContain('Confirmed');
  await api.outcome('demo-1','+12025550101','follow-up','Call again');
  expect((await api.stats('demo-1')).totals.successes).toBe(0);
});

test('manual outcome picker and statistics reflect custom status',async({page})=>{
  await page.setViewportSize({width:1440,height:1000});
  await page.goto('/frontend/campaign-replies/');
  await page.getByRole('button',{name:/12025550101/}).click();
  const picker=page.getByRole('combobox',{name:'Outcome status'});
  await expect(picker.locator('option')).toHaveCount(6);
  await picker.selectOption('confirmed');
  await page.getByRole('textbox',{name:'Outcome note'}).fill('Appointment arranged');
  await page.getByRole('button',{name:'Save outcome'}).click();
  await expect(page.locator('.campaign-chat header')).toContainText('Confirmed appointment');
  await expect(page.getByRole('button',{name:/12025550101/})).toContainText('Confirmed appointment');
  await page.screenshot({path:'screenshots/outcome-picker.png'});
  await page.getByRole('button',{name:'Statistics',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Outcomes by status'})).toBeVisible();
  const row=page.locator('.campaign-status-stat').filter({hasText:'Confirmed appointment'});
  await expect(row).toContainText('1 · 50.0%');
  await expect(page.locator('.campaign-metrics>div').filter({hasText:'Successes'})).toContainText('50.0%');
  await page.screenshot({path:'screenshots/outcome-statistics.png',fullPage:true});
  for(const format of ['CSV','JSON']){
    const download=page.waitForEvent('download');
    await page.getByRole('button',{name:'Export '+format}).click();
    expect((await download).suggestedFilename()).toBe('campaign-demo-1.'+format.toLowerCase());
  }
  await page.screenshot({path:'screenshots/results-export.png'});
});
