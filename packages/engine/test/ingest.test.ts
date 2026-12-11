import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isTypeKey, kindOf, traceWarnings } from '../src/ingest/ingest.js';

describe('trace warnings', () => {
  test('an id the BRD lists with empty text is reported as empty, not as missing', () => {
    const req = { id: 'FR-01', text: 'x', priority: null, section: 'R' };
    const warnings = traceWarnings(
      { requirements: [req], nonFunctional: [], acceptanceCriteria: [], emptyIds: ['FR-09'] },
      [{ refs: ['FR-01', 'FR-09', 'FR-42'] }],
    );
    assert.deepEqual(warnings, [
      'Trace: test cases reference ids not in the BRD: FR-42.',
      'Trace: test cases reference BRD ids whose text is empty: FR-09.',
    ]);
  });
});

describe('type keys', () => {
  test('recognised in any common spelling, never inside another word', () => {
    for (const k of ['Type', 'Page type', 'PageType', 'Page_Type', 'Page types', 'PAGETYPE', 'Form type', 'Type of page', 'Page / form type']) {
      assert.equal(isTypeKey(k), true, k);
    }
    for (const k of ['Prototype', 'PROTOTYPE', 'Archetype', 'Typeface', 'Page URL']) assert.equal(isTypeKey(k), false, k);
  });
});

describe('page kind', () => {
  test('comes from a whole-word "type" row, never "Prototype" or a URL', () => {
    assert.equal(kindOf({ pageDetails: { Prototype: 'https://design.site.example/booking-form-v2', 'Page type': 'Page' }, fields: [] }), 'page');
    assert.equal(kindOf({ pageDetails: { Type: 'Lead form' }, fields: [] }), 'form');
    assert.equal(kindOf({ pageDetails: { 'Content type:': 'Landing page' }, fields: [] }), 'page');
    assert.equal(kindOf({ pageDetails: { 'Form type': 'Lead capture form' }, fields: [] }), 'form');
    assert.equal(kindOf({ pageDetails: { 'Type of page': 'Form' }, fields: [] }), 'form');
    assert.equal(kindOf({ pageDetails: { 'Page / form type': 'Enquiry form' }, fields: [] }), 'form');
    assert.equal(kindOf({ pageDetails: { PageType: 'Enquiry form' }, fields: [] }), 'form');
  });

  test('falls back to whether the BRD has a field table', () => {
    const field = { name: 'Email', type: null, mandatory: true, validation: null, messages: { required: null, invalid: null }, extra: {} };
    assert.equal(kindOf({ pageDetails: { Prototype: 'form' }, fields: [field] }), 'form');
    assert.equal(kindOf({ pageDetails: {}, fields: [] }), 'page');
  });
});
