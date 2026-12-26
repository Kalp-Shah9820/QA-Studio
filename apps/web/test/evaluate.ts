import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import { createServer as viteServer, preview } from 'vite';
import { isolate, listen } from '../../api/test/harness.js';

async function freePort() {
  const probe = createServer().listen(0);
  await once(probe,'listening');
  const port = (probe.address() as AddressInfo).port;
  probe.close();
  await once(probe,'close');
  return port;
}

const folder = await isolate('m8-');
console.log('M8 evaluation workspace:',folder);
const {startDemoSite,stopDemoSite} = await import('@qa-studio/engine');
const site = 'http://localhost:'+await freePort();
const demo = await startDemoSite(site);
const cleanup: (()=>Promise<unknown>)[] = [];
try {
  const h = await listen(site);
  cleanup.push(h.close);
  process.env.API_PORT = new URL(h.origin).port;
  process.env.WEB_PORT = String(await freePort());
  const web = process.env.QA_TEST_DEV === '1' ? await (await viteServer()).listen() : await preview();
  cleanup.push(()=>web.close());
  const origin = 'http://127.0.0.1:'+process.env.WEB_PORT;
  const browser = await chromium.launch({headless:true});
  cleanup.push(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:960}});
  page.setDefaultTimeout(30000);
  const errors:string[] = [];
  page.on('pageerror',e=>{errors.push(e.message); console.error('Browser error:',e.message);});
  page.on('console',msg=>{if(msg.type()==='error') console.error('Console:',msg.text().slice(0,300));});
  page.on('requestfailed',req=>{if(req.failure()?.errorText!=='net::ERR_ABORTED') console.warn(req.failure(),req.url());});
  page.on('dialog',d=>d.accept());
  const button = (name:string)=>page.getByRole('button',{name,exact:true});
  const link = (name:string)=>page.getByRole('link',{name,exact:true});
  const shot = async (name:string)=>page.screenshot({path:path.join(folder,name+'.png')});
  const fits = async ()=>expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),
    {message:'page overflow '+page.url()}).toBeLessThanOrEqual(0);
  const item = 'NHS-005_video-banner';
  let cleanId = '';
  try {
    await page.goto(origin,{waitUntil:'domcontentloaded',timeout:120000});
    await link('Settings').click();
    await button('Test connection').click();
    await expect(page.getByText(/No chat model available/)).toBeVisible();
    await page.getByLabel('Reviewer name').fill('M8 reviewer');
    await page.getByLabel('Use local AI when available').uncheck();
    await button('Save settings').click();
    await page.reload({waitUntil:'domcontentloaded',timeout:120000});
    await expect(page.getByLabel('Reviewer name')).toHaveValue('M8 reviewer');
    await link('Dashboard').click();
    await link('New item').click();
    await page.getByLabel('Load sample').selectOption(item);
    await button('Ingest documents').click();
    await expect(page.getByText('16 test cases',{exact:true})).toBeVisible();
    await button('Test cases').click();
    await expect(page.locator('details.line')).toHaveCount(16);
    console.log('Settings persisted, sample upload and document preview verified.');
    await link('Discover').last().click();
    await button('Start discovery').click();
    await expect(button('Stop')).toBeVisible();
    await expect(page.locator('.screen img')).toBeVisible({timeout:90000});
    await expect(page.locator('.timeline .event')).not.toHaveCount(0);
    await shot('discovery');
    await expect(page.getByRole('heading',{name:'Saved evidence'})).toBeVisible({timeout:120000});
    await button('Test cases').click();
    await expect(page.getByText('16 of 16 cases reported')).toBeVisible();
    await link('Contract').last().click();
    await button('Build contract').click();
    const editor = page.locator('.monaco-editor').first();
    await expect(editor).toBeVisible({timeout:30000});
    await expect(page.locator('button.case')).toHaveCount(16);
    await page.locator('button.case').first().click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.insertText('oops');
    const validation = page.locator('main .notice[role=alert]');
    await expect(validation).toContainText('Line',{timeout:15000});
    await expect(button('Approve')).toBeDisabled();
    await button('Discard').click();
    await expect(validation).toHaveCount(0);
    await page.locator('button.case').last().click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.insertText(' ');
    await button('Save draft').click();
    await expect(button('Discard')).toHaveCount(0);
    await shot('contract');
    await button('Approve').click();
    await expect(page.getByText(/Approved by M8 reviewer/)).toBeVisible({timeout:15000});
    await link('Open code').click();
    await button('Generate code').click();
    await expect(page.getByText('Coverage gate')).toBeVisible();
    await expect(editor).toBeVisible();
    await button('Test data').click();
    await expect(editor).toBeVisible();
    console.log('Discovery stream, Monaco validation, approval and code generation verified.');
    async function run(status:string) {
      await button('Start run').click();
      await expect(page.getByText('Run console').last()).toBeVisible();
      await expect(link('View report')).toBeVisible({timeout:180000});
      await expect(page.locator('.console')).toContainText('Running');
      await expect(page.locator('progress')).toHaveJSProperty('value',12);
      await link('View report').click();
      await expect(page.locator('.page-title .badge')).toHaveText(status);
      await expect(page.locator('tbody tr')).toHaveCount(16);
      await button('Audits').click();
      await expect(page.locator('tbody tr')).toHaveCount(7);
      return page.url().split('/').at(-1)!;
    }
    await link('Configure run').click();
    cleanId = await run('passed');
    await shot('report');
    for (const name of ['Download QA CSV','JSON']) {
      const download = page.waitForEvent('download');
      await link(name).click();
      assert.equal(await (await download).failure(),null);
    }
    await button('Playwright report').click();
    await expect(page.frameLocator('iframe').locator('body')).toContainText('Passed',{timeout:20000});
    assert.ok((await fetch(site+'/__bugs/api',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({'missing-meta-description':true})})).ok);
    await link('Dashboard').click();
    await link('Run').click();
    const brokenId = await run('failed');
    await expect(page.locator('tr').filter({hasText:'Title and meta description'})).toContainText('failed');
    await button('Screenshots').click();
    await expect(page.locator('main img').first()).toBeVisible();
    await link('Run history').click();
    await page.getByLabel('Filter by item').selectOption(item);
    await expect(page.locator('tbody tr')).toHaveCount(2);
    await page.getByLabel('Baseline run').selectOption(cleanId);
    await page.getByLabel('Comparison run').selectOption(brokenId);
    await expect(page.getByText(/Passed checks · 12\/12 → 11\/12/)).toBeVisible();
    await expect(page.locator('.recharts-area-curve')).toBeVisible();
    await fits();
    await link('Dashboard').click();
    await expect(page.locator('.project')).toHaveCount(1);
    await page.getByPlaceholder('Search items').fill('missing');
    await expect(page.getByText('No matching items.')).toBeVisible();
    await page.getByPlaceholder('Search items').clear();
    await page.evaluate(()=>document.fonts.ready);
    await shot('dashboard');
    await page.setViewportSize({width:390,height:844});
    await fits();
    await shot('mobile');
    await button('Open navigation').click();
    await link('Run history').click();
    await expect(page.locator('tbody tr')).toHaveCount(2);
    await fits();
    assert.deepEqual(errors,[]);
    console.log('M8 evaluation passed: clean and defective runs, audits, downloads, Playwright report, history, comparison and mobile navigation.');
  } catch (err) {
    await shot('failure').catch(()=>{});
    console.error('Failed at',page.url(),(await page.locator('main').innerText({timeout:2000}).catch(()=>'' )).slice(0,650));
    throw err;
  }
} finally {
  try { for (const close of cleanup.reverse()) await close(); }
  finally { stopDemoSite(demo); }
}
