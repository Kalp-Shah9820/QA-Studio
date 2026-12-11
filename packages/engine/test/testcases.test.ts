import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import * as XLSX from 'xlsx';
import { parseTestCaseSheet } from '../src/ingest/testcases.js';

type Cell = string | number | null;

function workbook(sheets: Record<string, { rows: Cell[][]; merges?: XLSX.Range[] }>): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, { rows, merges }] of Object.entries(sheets)) {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    if (merges) ws['!merges'] = merges;
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

describe('test-case sheet parser: messy sheets', () => {
  test('finds the header below a title block and fills merged Module cells', () => {
    const buf = workbook({
      'Testcase Execution': {
        rows: [
          ['Project test cases'],
          ['Prepared by QA'],
          [],
          ['TC ID', 'Module', 'Test Scenario', 'Test Steps', 'Expected Result', 'Priority', 'Req Ref'],
          ['TC_1', 'Login', 'Valid login', '1. Open\n2. Sign in', 'Dashboard shown', 'P1', 'FR-1, AC 2'],
          ['TC_2', null, 'Invalid login', 'Open; enter bad password', 'Error shown', 'Low', ''],
        ],
        merges: [{ s: { r: 4, c: 1 }, e: { r: 5, c: 1 } }],
      },
    });
    const doc = parseTestCaseSheet(buf);
    assert.equal(doc.testCases.length, 2);
    assert.deepEqual(doc.testCases[0], {
      id: 'TC_1',
      module: 'Login',
      scenario: 'Valid login',
      description: null,
      preconditions: [],
      steps: ['Open', 'Sign in'],
      testData: null,
      expected: 'Dashboard shown',
      priority: 'high',
      type: null,
      refs: ['FR-01', 'AC-02'],
      row: 5,
    });
    assert.equal(doc.testCases[1]?.module, 'Login', 'merged cell is filled');
    assert.equal(doc.testCases[1]?.row, 6);
    assert.deepEqual(doc.warnings, []);
  });

  test('alternative header names, label rows, missing and duplicate ids', () => {
    const buf = workbook({
      'Test Cases': {
        rows: [
          ['Test Case ID', 'Title', 'Prerequisites', 'Steps', 'Expected Outcome', 'Severity', 'Category', 'Requirement ID'],
          ['Module: Checkout'],
          ['T-01', 'Pay by card', 'Cart has items', '1. Pay 2. Confirm', 'Order placed', 'Critical', 'Functional', 'FR-04'],
          [null, 'Pay by UPI', null, 'Pay with UPI', 'Order placed', 'Medium', 'Functional', null],
          ['T-01', 'Duplicate', null, 'x', 'y', null, null, null],
          [],
          [null, null, null, null, null, null, null, null],
        ],
      },
    });
    const doc = parseTestCaseSheet(buf);
    assert.deepEqual(doc.testCases.map((t) => t.id), ['T-01', 'ROW_4', 'T-01-dup2']);
    assert.equal(doc.testCases[0]?.module, 'Checkout');
    assert.deepEqual(doc.testCases[0]?.steps, ['Pay', 'Confirm']);
    assert.deepEqual(doc.testCases[0]?.preconditions, ['Cart has items']);
    assert.equal(doc.testCases[0]?.type, 'Functional');
    assert.equal(doc.warnings.length, 2);
    assert.ok(doc.warnings[0]?.includes('no TC ID'));
    assert.ok(doc.warnings[1]?.includes('duplicate TC ID T-01'));
  });

  test('a label merged across the row is a label, not a test case', () => {
    const buf = workbook({
      'Testcase Execution': {
        rows: [
          ['TC ID', 'Scenario', 'Steps', 'Expected'],
          ['Module: Validation', null, null, null],
          ['TC_1', 'Empty submit', 'Submit', 'Errors'],
        ],
        merges: [{ s: { r: 1, c: 0 }, e: { r: 1, c: 3 } }],
      },
    });
    const doc = parseTestCaseSheet(buf);
    assert.deepEqual(doc.testCases.map((t) => [t.id, t.module]), [['TC_1', 'Validation']]);
    assert.deepEqual(doc.warnings, []);
  });

  test('a TC ID merged down over step rows is one test case', () => {
    const buf = workbook({
      'Testcase Execution': {
        rows: [
          ['TC ID', 'Module', 'Steps', 'Expected', 'Req Ref'],
          ['TC_005', 'Contact', 'Open the page', 'Page loads', 'FR-01'],
          [null, null, 'Fill the form', null, null],
          [null, null, 'Click Send', 'Redirect to thank-you', 'AC-02'],
          ['TC_006', 'Contact', 'Open', 'Loads', null],
        ],
        merges: [
          { s: { r: 1, c: 0 }, e: { r: 3, c: 0 } },
          { s: { r: 1, c: 1 }, e: { r: 3, c: 1 } },
        ],
      },
    });
    const doc = parseTestCaseSheet(buf);
    assert.deepEqual(doc.testCases.map((t) => t.id), ['TC_005', 'TC_006']);
    assert.deepEqual(doc.testCases[0]?.steps, ['Open the page', 'Fill the form', 'Click Send']);
    assert.equal(doc.testCases[0]?.expected, 'Page loads\nRedirect to thank-you');
    assert.deepEqual(doc.testCases[0]?.refs, ['FR-01', 'AC-02']);
    assert.deepEqual(doc.warnings, []);
  });

  test('merged TC IDs also work on a fallback sheet (sheet read twice)', () => {
    const buf = workbook({
      Sheet1: {
        rows: [
          ['TC ID', 'Steps', 'Expected'],
          ['TC_005', 'Open', 'Loads'],
          [null, 'Click Send', 'Redirects'],
        ],
        merges: [{ s: { r: 1, c: 0 }, e: { r: 2, c: 0 } }],
      },
    });
    const doc = parseTestCaseSheet(buf);
    assert.deepEqual(doc.testCases.map((t) => [t.id, t.steps]), [['TC_005', ['Open', 'Click Send']]]);
    assert.ok(!doc.warnings.some((w) => w.includes('duplicate')));
  });

  test('a test case with an id but no steps yet is kept, with a warning', () => {
    const buf = workbook({
      'Testcase Execution': {
        rows: [
          ['TC ID', 'Module', 'Steps', 'Expected', 'Priority', 'Type', 'Req Ref'],
          ['TC_021', 'Integration', null, null, 'High', 'Manual', 'FR-08'],
          [null, null, null, null, 'Low', 'Manual', null],
        ],
      },
    });
    const doc = parseTestCaseSheet(buf);
    assert.deepEqual(doc.testCases.map((t) => [t.id, t.type, t.refs]), [['TC_021', 'Manual', ['FR-08']], ['ROW_3', 'Manual', []]]);
    assert.ok(doc.warnings.some((w) => w.includes('TC_021 has no scenario, steps or expected result')));
    assert.ok(doc.warnings.some((w) => w.includes('row 3: test case has no TC ID')));
  });

  test('falls back to the first sheet with a TC ID header when names do not match', () => {
    const buf = workbook({
      Cover: { rows: [['Release 5']] },
      Sheet2: { rows: [['TC No', 'Steps', 'Expected']], },
      Sheet3: { rows: [['TC No', 'Steps', 'Expected'], ['1', 'Open', 'Opens']] },
    });
    const doc = parseTestCaseSheet(buf);
    assert.deepEqual(doc.sheets.map((s) => s.usedAs), ['ignored', 'testCases', 'ignored']);
    assert.ok(doc.warnings.some((w) => w.includes('used "Sheet2"')));
    assert.ok(doc.warnings.some((w) => w.includes('no test cases below it')));
  });

  test('data events and regression URLs', () => {
    const buf = workbook({
      'Testcase Execution': { rows: [['TC ID', 'Steps', 'Expected'], ['TC_1', 'a', 'b']] },
      'Data Events': {
        rows: [
          ['Event Name', 'Trigger', 'Parameters'],
          ['form_submit', 'Submit clicked', 'form_name: contact\nstep=2; flag'],
        ],
      },
      'Mandatory Validation': {
        rows: [
          ['Page', 'URL', 'Validation'],
          ['Contact', 'https://uat.site.example/contact?x=1', 'a11y'],
          ['Relative', '/about', ''],
          ['No scheme', 'www.site.example/services', ''],
          ['Broken', 'not a url', ''],
        ],
      },
    });
    const doc = parseTestCaseSheet(buf);
    assert.deepEqual(doc.dataEvents[0]?.parameters, { form_name: 'contact', step: '2', flag: '' });
    assert.deepEqual(doc.regressionUrls.map((r) => r.path), ['/contact', '/about', '/services']);
    assert.ok(doc.warnings.some((w) => w.includes('"not a url"')));
  });

  test('workbook without any test-case sheet', () => {
    const doc = parseTestCaseSheet(workbook({ Notes: { rows: [['nothing here']] } }));
    assert.deepEqual(doc.testCases, []);
    assert.ok(doc.warnings.some((w) => w.includes('No test-case sheet')));
  });
});
