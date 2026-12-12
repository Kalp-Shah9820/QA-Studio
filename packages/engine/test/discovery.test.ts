import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pageUrlFor, unseenTexts, validateEvidence } from '../src/discovery/discover.js';
import { fieldInStep, looksSubmitted, pickTrigger } from '../src/discovery/form.js';
import { isStateClass, looksHashed, rankLocators } from '../src/discovery/locators.js';
import type { RawCandidate } from '../src/discovery/locators.js';
import { componentKind } from '../src/discovery/page.js';
import type { Evidence } from '../src/discovery/types.js';
import {
  addDays,
  captchaFromHints,
  generateFromPattern,
  invalidProbes,
  isOtp,
  localIsoDate,
  patternMatches,
  satisfies,
  validValue,
  wrongButWellFormed,
} from '../src/discovery/values.js';
import type { FieldFacts } from '../src/discovery/values.js';
import {
  parseConsoleMessages,
  parseEvaluateResult,
  parseNetworkRequests,
  parseToolText,
  splitSections,
} from '../src/mcp/result.js';

const field = (over: Partial<FieldFacts>): FieldFacts => ({
  key: 'x',
  label: 'X',
  type: 'text',
  pattern: null,
  minLength: null,
  maxLength: null,
  min: null,
  max: null,
  autocomplete: null,
  inputMode: null,
  options: null,
  hints: [],
  ...over,
});

describe('patterns', () => {
  it('matches like the HTML pattern attribute (whole value)', () => {
    assert.equal(patternMatches('[6-9][0-9]{9}', '9876543210'), true);
    assert.equal(patternMatches('[6-9][0-9]{9}', '19876543210'), false);
    assert.equal(patternMatches("[A-Za-z][A-Za-z .'\\-]*", "Asha O'Neil-Patel"), true);
    assert.equal(patternMatches('[0-9]{6}', '12'), false);
  });

  it('generates a value that matches common patterns', () => {
    for (const p of ['[A-Z]{3}-[0-9]{4}', '[1-9][0-9]{5}', '[6-9][0-9]{9}', '[0-9]{6}', "[A-Za-z][A-Za-z .'\\-]*", '(?:\\+91)?[6-9]\\d{9}', 'ab|cd', '[^0-9]{2,4}']) {
      const v = generateFromPattern(p);
      assert.ok(v !== null, p);
      assert.equal(patternMatches(p, v), true, `${p} -> ${v}`);
    }
    assert.equal(generateFromPattern('[A-Z]{3}-[0-9]{4}'), 'AAA-0000');
  });

  it('handles lazy quantifiers, braces included', () => {
    for (const p of ['\\d{2,4}?', '[A-Z]{3}?-\\d+?', 'a*?b', 'x??y']) {
      const v = generateFromPattern(p);
      assert.ok(v !== null, p);
      assert.equal(patternMatches(p, v), true, `${p} -> ${v}`);
    }
    assert.equal(generateFromPattern('\\d{2,4}?'), '00');
  });

  it('returns null for patterns it cannot handle', () => {
    assert.equal(generateFromPattern('(?=a)b'), null);
  });
});

describe('valid values', () => {
  it('picks values by field meaning and checks constraints', () => {
    const email = validValue(field({ key: './email', label: 'Email address', type: 'email', maxLength: 120 }));
    assert.deepEqual(email, { value: 'qa.discovery@example.com', source: 'email', fits: true });
    const mobile = validValue(field({ key: 'mobile', label: 'Mobile number', type: 'tel', pattern: '[6-9][0-9]{9}', maxLength: 10 }));
    assert.equal(mobile?.value, '9876543210');
    assert.equal(mobile?.fits, true);
    const pin = validValue(field({ key: 'pinCode', label: 'PIN code', pattern: '[1-9][0-9]{5}', maxLength: 6 }));
    assert.equal(pin?.value, '560001');
    const line2 = validValue(field({ key: 'addressLine2', label: 'Address line 2 (optional)' }));
    assert.equal(line2?.source, 'address-line-2');
    const name = validValue(field({ key: 'fullName', label: 'Full name', pattern: "[A-Za-z][A-Za-z .'\\-]*", minLength: 2, maxLength: 80 }));
    assert.equal(name?.value, 'Asha Patel');
  });

  it('falls back to the pattern when the heuristic value does not fit', () => {
    const ref = validValue(field({ key: 'referralCode', label: 'Referral code', pattern: '[A-Z]{3}-[0-9]{4}', maxLength: 8 }));
    assert.deepEqual(ref, { value: 'AAA-0000', source: 'pattern', fits: true });
  });

  it('pads text areas to the minimum length and trims to the maximum', () => {
    const msg = validValue(field({ key: 'message', label: 'Message', type: 'textarea', minLength: 20, maxLength: 30 }));
    assert.ok(msg && msg.value.length >= 20 && msg.value.length <= 30);
    assert.equal(msg?.fits, true);
  });

  it('handles numbers, dates, options and checkboxes', () => {
    assert.equal(validValue(field({ type: 'number', min: '500', max: '100000' }))?.value, '2500');
    assert.equal(validValue(field({ type: 'number', min: '5000' }))?.value, '5000');
    assert.equal(validValue(field({ type: 'date', min: '2026-12-12', max: '2027-02-09' }))?.value, '2026-12-12');
    assert.equal(validValue(field({ type: 'date' }), new Date('2026-12-11T10:00:00Z'))?.value, '2026-12-18');
    const opts = [{ value: '', label: 'Select' }, { value: 'b', label: 'B', disabled: true }, { value: 'c', label: 'C' }];
    assert.equal(validValue(field({ type: 'select', options: opts }))?.value, 'c');
    assert.equal(validValue(field({ type: 'radio', options: opts }))?.value, 'c');
    assert.equal(validValue(field({ type: 'checkbox' }))?.value, 'checked');
  });

  it('reads a captcha answer from the help text', () => {
    const f = field({ key: 'captcha', label: 'Enter the characters shown', maxLength: 5, hints: ['Code: 7K3QX'] });
    assert.equal(captchaFromHints(f), '7K3QX');
    assert.deepEqual(validValue(f), { value: '7K3QX', source: 'hint', fits: true });
  });

  it('recognises OTP fields and makes a wrong but well-formed code', () => {
    const otp = field({ key: 'otp', label: 'Enter the 6-digit code', autocomplete: 'one-time-code', pattern: '[0-9]{6}', maxLength: 6 });
    assert.equal(isOtp(otp), true);
    const wrong = wrongButWellFormed(otp, '123456');
    assert.ok(wrong && wrong !== '123456' && patternMatches('[0-9]{6}', wrong));
    assert.equal(wrongButWellFormed(field({ maxLength: 5 }), 'AAAAA'), 'ZZZZZ');
  });

  it('checks constraints', () => {
    assert.equal(satisfies(field({ type: 'email' }), 'a@b'), false);
    assert.equal(satisfies(field({ type: 'number', min: '1', max: '3' }), '4'), false);
    assert.equal(satisfies(field({ type: 'date', min: '2026-01-02' }), '2026-01-01'), false);
    assert.equal(satisfies(field({ minLength: 3 }), 'ab'), false);
  });
});

describe('invalid probes', () => {
  it('breaks each declared rule once', () => {
    const name = field({ key: 'fullName', label: 'Full name', pattern: "[A-Za-z][A-Za-z .'\\-]*", minLength: 2, maxLength: 80 });
    const probes = invalidProbes(name, 'Asha Patel');
    assert.deepEqual(probes.map((p) => p.rule), ['pattern', 'minLength', 'maxLength']);
    assert.equal(patternMatches(name.pattern ?? '', probes[0]?.value ?? ''), false);
    assert.equal(probes[1]?.value, 'A');
    assert.equal(probes[2]?.value.length, 85);
  });

  it('uses format-specific bad values', () => {
    const mobile = invalidProbes(field({ key: 'mobile', type: 'tel', pattern: '[6-9][0-9]{9}', maxLength: 10 }), '9876543210');
    assert.equal(mobile[0]?.value, '12345');
    const email = invalidProbes(field({ key: 'email', type: 'email' }), 'qa.discovery@example.com');
    assert.deepEqual(email[0], { rule: 'type', value: 'qa.discovery@' });
  });

  it('probes number and date ranges just outside the limits', () => {
    assert.deepEqual(invalidProbes(field({ type: 'number', min: '500', max: '100000' }), '2500'), [
      { rule: 'min', value: '499' },
      { rule: 'max', value: '100001' },
    ]);
    assert.deepEqual(invalidProbes(field({ type: 'date', min: '2026-12-12', max: '2027-02-09' }), null), [
      { rule: 'min', value: '2026-12-11' },
      { rule: 'max', value: '2027-02-10' },
    ]);
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
    // "Today" is the local calendar day, also just before midnight.
    assert.equal(localIsoDate(new Date(2026, 11, 12, 23, 45)), '2026-12-12');
    assert.equal(localIsoDate(new Date(2026, 11, 13, 0, 15)), '2026-12-13');
    assert.equal(validValue(field({ type: 'date', label: 'Date' }), new Date(2026, 11, 12, 23, 45))?.value, '2026-12-19');
  });

  it('does not probe selects, radios or checkboxes', () => {
    assert.deepEqual(invalidProbes(field({ type: 'select' }), 'a'), []);
    assert.deepEqual(invalidProbes(field({ type: 'checkbox' }), 'checked'), []);
  });
});

describe('locators', () => {
  it('flags generated tokens', () => {
    for (const t of ['form-text-2913847561', 'a1b2c3d4', 'css-1x2y3z', 'Button_root__a1B2c', 'sc-a1b2c']) assert.equal(looksHashed(t), true, t);
    for (const t of ['addressLine1', 'cmp-form-field', 'event-net-metering', 'contact', 'enquiry-city', 'h2', 'step-2']) {
      assert.equal(looksHashed(t), false, t);
    }
  });

  it('flags state classes only', () => {
    for (const c of ['active', 'cmp-carousel__item--active', 'is-open', 'current']) assert.equal(isStateClass(c), true, c);
    for (const c of ['calendar-current', 'js-carousel', 'cmp-form-field']) assert.equal(isStateClass(c), false, c);
  });

  it('orders role > label > name > data > css and picks the first unique', () => {
    const raw: RawCandidate[] = [
      { strategy: 'css', selector: 'input.cmp-form-text__text', className: 'cmp-form-text__text', count: 7 },
      { strategy: 'name', selector: 'input[name="./email"]', count: 1 },
      { strategy: 'label', name: 'Email address', count: 1 },
      { strategy: 'role', role: 'textbox', name: 'Email address', count: 1 },
      { strategy: 'css', selector: '#form-text-276582824', id: 'form-text-276582824', count: 1 },
    ];
    const r = rankLocators(raw);
    assert.deepEqual(r.locators.map((l) => l.strategy), ['role', 'label', 'name', 'css']);
    assert.equal(r.best?.playwright, "getByRole('textbox', { name: 'Email address', exact: true })");
    assert.deepEqual(r.rejected, [{ locator: "locator('#form-text-276582824')", reason: 'hashed id' }]);
  });

  it('rejects digit-leading ids, positional selectors, discovery refs and missing elements', () => {
    const r = rankLocators([
      { strategy: 'css', selector: '#\\31 23', id: '123', count: 1 },
      { strategy: 'css', selector: 'li:nth-child(2)', count: 1 },
      { strategy: 'data', selector: '[data-qa-ref="q1"]', attribute: 'data-qa-ref', value: 'q1', count: 1 },
      { strategy: 'role', role: 'button', name: 'Gone', count: 0 },
      { strategy: 'data', selector: '[data-cmp-hook="x"]', attribute: 'data-cmp-hook', value: 'x', count: 2 },
    ]);
    assert.deepEqual(
      r.rejected.map((x) => x.reason),
      ['#id starts with a digit', 'positional selector', 'discovery-only attribute', 'matches nothing'],
    );
    assert.equal(r.best, null);
    assert.equal(r.locators[0]?.unique, false);
  });

  it('escapes quotes in Playwright expressions', () => {
    const r = rankLocators([{ strategy: 'role', role: 'button', name: "Don't", count: 1 }]);
    assert.equal(r.best?.playwright, "getByRole('button', { name: 'Don\\'t', exact: true })");
  });
});

describe('MCP result parsing', () => {
  const text = [
    '### Result',
    '{"a": 1, "b": ["x"]}',
    '### Ran Playwright code',
    "await page.evaluate('() => 1');",
    '### Page',
    '- Page URL: http://localhost:4000/contact?theme=classic',
    '- Page Title: Contact us | Nimbus Home Services',
  ].join('\n');

  it('splits sections and reads the page', () => {
    assert.deepEqual(Object.keys(splitSections(text)), ['Result', 'Ran Playwright code', 'Page']);
    const p = parseToolText(text);
    assert.equal(p.pageUrl, 'http://localhost:4000/contact?theme=classic');
    assert.equal(p.pageTitle, 'Contact us | Nimbus Home Services');
    assert.equal(p.error, null);
  });

  it('parses evaluate results', () => {
    assert.deepEqual(parseEvaluateResult(text), { a: 1, b: ['x'] });
    assert.equal(parseEvaluateResult('### Result\nundefined'), undefined);
    assert.equal(parseEvaluateResult('### Result\n"__QA_NOT_INSTALLED__"'), '__QA_NOT_INSTALLED__');
    assert.deepEqual(parseEvaluateResult('### Result\n```json\n[1,2]\n```'), [1, 2]);
  });

  it('parses console and network lists', () => {
    assert.deepEqual(parseConsoleMessages('### Result\n[ERROR] EventFeed: bad date @ http://x/events:1\n[WARNING] w'), [
      { level: 'error', text: 'EventFeed: bad date @ http://x/events:1' },
      { level: 'warning', text: 'w' },
    ]);
    assert.deepEqual(parseNetworkRequests('### Result\n1. [GET] http://x/a.png => [404] Not Found\n2. [POST] http://x/api => [200] OK'), [
      { method: 'GET', url: 'http://x/a.png', status: 404, statusText: 'Not Found' },
      { method: 'POST', url: 'http://x/api', status: 200, statusText: 'OK' },
    ]);
  });
});

describe('components and evidence', () => {
  const base = { roleDescription: null, hook: null, classes: [], name: null, counts: {}, controls: [], tag: 'div' };

  it('names component kinds', () => {
    assert.equal(componentKind({ ...base, roleDescription: 'carousel', name: 'Featured events' }), 'carousel');
    assert.equal(componentKind({ ...base, classes: ['calendar', 'block', 'js-calendar'] }), 'calendar');
    assert.equal(componentKind({ ...base, hook: 'video-banner', counts: { videos: 1 } }), 'video-banner');
    assert.equal(componentKind({ ...base, classes: ['cmp-filter'] }), 'filter');
    assert.equal(componentKind({ ...base, classes: ['cards', 'block'], counts: { listItems: 9 } }), 'list');
  });

  it('builds theme URLs', () => {
    assert.equal(pageUrlFor('http://localhost:4000', '/contact', 'modern'), 'http://localhost:4000/contact?theme=modern');
    assert.equal(pageUrlFor('http://localhost:4000/', '/events?x=1', 'classic'), 'http://localhost:4000/events?x=1&theme=classic');
  });

  it('lists observed texts and locator names that the session never saw', () => {
    const value = {
      messages: [{ text: 'Seen message', phase: 'required', screenshot: null }, { text: 'Invented', phase: 'required', screenshot: null }],
      best: { strategy: 'role', playwright: "getByRole('button', { name: 'Send', exact: true })", name: 'Send' },
    };
    const seen = new Set(['Seen message', 'Send']);
    assert.deepEqual(unseenTexts(value, (t) => seen.has(t)), ['Invented']);
  });

  it('tells a validation press from a real submit', () => {
    const panel = (text: string, inputs: { name: string | null; accName: string; autocomplete: string | null }[] = []) => ({
      visible: true,
      text,
      inputs: inputs.map((i) => ({ ref: 'q1', inputMode: null, type: 'text', ...i })),
    });
    const form = { visible: true };
    const none = { urlChanged: false, shown: [], invalidRefs: [] };
    // Errors shown, nothing else: a normal validation press.
    assert.equal(looksSubmitted({ ...none, invalidRefs: ['q3'] }, form, true), false);
    assert.equal(looksSubmitted(none, form, false), false);
    // A redirect, or the form gone / hidden.
    assert.equal(looksSubmitted({ ...none, urlChanged: true }, form, false), true);
    assert.equal(looksSubmitted(none, null, false), true);
    assert.equal(looksSubmitted(none, { visible: false }, false), true);
    // A verification panel, even with errors elsewhere.
    const otp = panel('Enter the code', [{ name: 'otp', accName: 'Verification code', autocomplete: 'one-time-code' }]);
    assert.equal(looksSubmitted({ ...none, shown: [otp] as never }, form, true), true);
    // A revealed panel counts only when no field shows an error.
    const thanks = panel('Thanks, we got your request');
    assert.equal(looksSubmitted({ ...none, shown: [thanks] as never }, form, false), true);
    assert.equal(looksSubmitted({ ...none, shown: [thanks] as never }, form, true), false);
    // A revealed error banner outside the form is not a submit.
    const banner = panel('The captcha does not match. Please try again.');
    assert.equal(looksSubmitted({ ...none, shown: [banner] as never }, form, false), false);
  });

  it('picks step triggers, using buttons outside the steps when a step has none', () => {
    const b = (name: string, type: string, stepIndex: number | null) => ({ name, type, stepIndex });
    // Own Next per step, a Submit below the steps.
    const wizard = [b('Next', 'button', 0), b('Back', 'button', 1), b('Next', 'button', 1), b('Submit', 'submit', -1)];
    assert.equal(pickTrigger(wizard, 0, true, false), 0);
    assert.equal(pickTrigger(wizard, 1, true, false), 2);
    assert.equal(pickTrigger(wizard, 2, true, true), 3);
    // One shared Next for every step.
    const shared = [b('Next', 'button', -1), b('Book', 'submit', 2)];
    assert.equal(pickTrigger(shared, 0, true, false), 0);
    assert.equal(pickTrigger(shared, 2, true, true), 1);
    // Single-step form.
    assert.equal(pickTrigger([b('Send', 'submit', null)], 0, false, true), 0);
    assert.equal(pickTrigger([b('Reset', 'reset', null)], 0, false, true), -1);
    // Fields outside every step are filled with the last step.
    assert.equal(fieldInStep(-1, 2, true, 3), true);
    assert.equal(fieldInStep(-1, 0, true, 3), false);
    assert.equal(fieldInStep(1, 1, true, 3), true);
    assert.equal(fieldInStep(null, 0, false, 1), true);
  });

  const evidence = (): Evidence => ({
    schemaVersion: 1,
    itemId: 'NHS-005_video-banner',
    kind: 'page',
    theme: 'classic',
    baseUrl: 'http://localhost:4000',
    path: '/video-banner',
    url: 'http://localhost:4000/video-banner?theme=classic',
    generatedAt: '2026-12-11T00:00:00.000Z',
    durationMs: 10,
    mode: 'deterministic',
    tool: { mcp: { package: '@playwright/mcp', version: '0.0.87' }, browser: 'chromium', headless: true, viewport: { width: 1280, height: 900 } },
    site: { bugsOn: [] },
    page: {
      url: 'http://localhost:4000/video-banner?theme=classic',
      title: 'Our story in 12 seconds | Nimbus Home Services',
      lang: 'en-IN',
      meta: { description: null, viewport: null, robots: null, charset: 'UTF-8', canonical: null, favicon: null, social: {} },
      headings: [{ level: 1, text: 'Our story in 12 seconds', visible: true, landmark: 'main' }],
      landmarks: [{ role: 'main', name: null }],
      skipLink: null,
      links: [],
      images: [],
      media: [],
      console: [],
      failedRequests: [],
      performance: null,
      responsive: [],
    },
    form: null,
    components: [],
    screenshots: [{ file: 'discovery/classic/screenshots/page.png', label: 'Full page', phase: 'page', fullPage: true }],
    session: { dir: 'discovery/classic/', calls: 3, failedCalls: 0, callLog: 'discovery/classic/calls.json', mcpLog: null, traces: [], snapshots: [] },
    warnings: [],
  });

  it('accepts a valid evidence document', () => {
    assert.doesNotThrow(() => validateEvidence(evidence()));
  });

  it('rejects discovery-only selectors and unknown keys', () => {
    const e = evidence();
    e.components.push({
      kind: 'video-banner',
      name: null,
      heading: null,
      sectionHeading: null,
      role: null,
      roleDescription: null,
      describedBy: null,
      focusable: false,
      controls: [],
      liveRegions: [],
      counts: {},
      slides: [],
      tables: [],
      screenshot: null,
      locators: [{ strategy: 'data', playwright: 'locator(\'[data-qa-ref="q1"]\')', selector: '[data-qa-ref="q1"]', count: 1, unique: true }],
      best: null,
    });
    assert.throws(() => validateEvidence(e), /evidence\.schema\.json/);
    assert.throws(() => validateEvidence({ ...evidence(), extra: 1 }), /evidence\.schema\.json/);
  });
});
