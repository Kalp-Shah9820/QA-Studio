/**
 * The generic suites' form driver in a real browser, on a small multi-step form served from memory (no demo
 * site). It covers layouts the samples do not have: a conditional field on a later step, a field outside every
 * step container, a dependent field listed before its controller and enabled by any value of it.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import type { SuiteData, SuiteField } from '../src/codegen/types.js';
import type { Locator } from '../src/discovery/locators.js';
import { FormDriver } from '../src/suites/runtime.js';

const URL_ = 'http://form.test/booking';

const HTML = `<!doctype html><html lang="en"><head><title>Booking</title></head><body>
<form novalidate>
  <div data-step="0">
    <label for="name">Full name</label><input id="name" name="name" required>
    <button type="button" class="next">Next</button>
  </div>
  <div data-step="1" hidden>
    <label for="city">City</label><select id="city" name="city" required disabled><option value="">Select</option><option value="C1">City one</option></select>
    <label for="state">State</label><select id="state" name="state" required><option value="">Select</option><option value="GJ">Gujarat</option><option value="MH">Maharashtra</option></select>
    <input type="checkbox" id="hasReferral" name="hasReferral"><label for="hasReferral">I have a referral code</label>
    <span id="ref-wrap" hidden><label for="referralCode">Referral code</label><input id="referralCode" name="referralCode" required></span>
    <button type="button" class="next">Next</button>
  </div>
  <div data-step="2" hidden>
    <label for="email">Email</label><input id="email" name="email" required>
  </div>
  <input type="checkbox" id="consent" name="consent" required><label for="consent">I agree</label>
  <button type="submit">Book</button>
</form>
<p id="done" hidden>Booked</p>
<script>
  const steps = [...document.querySelectorAll('[data-step]')];
  steps.forEach((s, i) => s.querySelector('.next')?.addEventListener('click', () => { s.hidden = true; steps[i + 1].hidden = false; }));
  const state = document.getElementById('state'), city = document.getElementById('city');
  state.addEventListener('change', () => { setTimeout(() => { city.disabled = !state.value; }, 150); });
  document.getElementById('hasReferral').addEventListener('change', (e) => { document.getElementById('ref-wrap').hidden = !e.target.checked; });
  document.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    window.__sent = Object.fromEntries([...f.entries()]);
    document.getElementById('done').hidden = false;
  });
</script></body></html>`;

const role = (r: string, name: string): Locator => ({ strategy: 'role', playwright: `getByRole('${r}', { name: '${name}', exact: true })`, role: r, name, count: 1, unique: true }) as Locator;
const css = (selector: string): Locator => ({ strategy: 'css', playwright: `locator('${selector}')`, selector, count: 1, unique: true }) as Locator;
const field = (key: string, label: string, kind: string, step: number | null, r: string, extra: Partial<SuiteField> = {}): SuiteField => ({
  key, label, kind, required: true, step, locator: role(r, label), options: null, conditional: null, fill: null, special: null, ...extra,
});

const data = {
  itemId: 'TEST-1',
  theme: 'classic',
  kind: 'form',
  page: { path: URL_, title: 'Booking', h1: null },
  form: {
    locator: null,
    multiStep: true,
    steps: [0, 1, 2].map((i) => ({ index: i, title: `Step ${i + 1}`, locator: css(`[data-step="${i}"]`), next: i < 2 ? role('button', 'Next') : null, back: null })),
    submit: { name: 'Book', locator: role('button', 'Book') },
    errorDisplay: { ariaInvalid: true, describedBy: true, alert: null },
    fields: [
      field('name', 'Full name', 'text', 0, 'textbox', { fill: { value: 'Asha Rao' } }),
      // Listed before its controller; enabled by any state, discovery probed it with GJ.
      field('city', 'City', 'select', 1, 'combobox', { fill: { value: 'C1' }, conditional: { controller: 'state', effect: 'enabled', when: 'select GJ' } }),
      field('state', 'State', 'select', 1, 'combobox', { fill: { value: 'MH' } }),
      field('hasReferral', 'I have a referral code', 'checkbox', 1, 'checkbox', { required: false }),
      field('referralCode', 'Referral code', 'text', 1, 'textbox', { conditional: { controller: 'hasReferral', effect: 'shown', when: 'check checked' } }),
      field('email', 'Email', 'text', 2, 'textbox', { fill: { value: 'asha@example.test' } }),
      // Outside every step container: belongs to the last step.
      field('consent', 'I agree', 'checkbox', null, 'checkbox', { fill: { value: 'checked' } }),
    ],
    success: { kind: 'inline', path: null, heading: null, region: css('#done') },
    otp: null,
  },
} as unknown as SuiteData;

let browser: Browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
});

async function driver(): Promise<{ d: FormDriver; page: Page }> {
  const page = await browser.newPage();
  await page.route('http://form.test/**', (r) => r.fulfill({ contentType: 'text/html', body: HTML }));
  const d = new FormDriver(page, data);
  await d.open();
  return { d, page };
}

describe('form driver', () => {
  it('fills a dependent field listed before its controller, enabled by another value than the probe', async () => {
    const { d, page } = await driver();
    await d.fillAll();
    await d.press(d.lastStep);
    assert.equal(await d.outcome(5000), 'inline');
    const sent = (await page.evaluate(() => (window as unknown as { __sent: Record<string, string> }).__sent)) ?? {};
    assert.equal(sent.state, 'MH');
    assert.equal(sent.city, 'C1', 'City was filled although the state is not the probed one');
    assert.equal(sent.consent, 'on', 'the consent box outside the steps was ticked on the last step');
    assert.equal(sent.referralCode ?? '', '', 'a field shown by an unticked checkbox stays empty');
    await page.close();
  });

  it('runs reveal actions on the step of their field, not on step 1', async () => {
    const { d, page } = await driver();
    const actions = [{ action: 'check' as const, target: 'hasReferral', locator: role('checkbox', 'I have a referral code'), value: 'checked' }];
    await d.reachStep(1, { actions });
    await d.fillStep(1, { actions, override: { referralCode: 'SUN-1' } });
    assert.equal(await page.getByRole('textbox', { name: 'Referral code', exact: true }).inputValue(), 'SUN-1');
    await page.close();
  });

  it('puts a field with no step on the last step', async () => {
    const { d, page } = await driver();
    assert.equal(d.stepOfField(d.field('consent')), 2);
    assert.equal(d.stepOfField(d.field('name')), 0);
    await page.close();
  });
});
