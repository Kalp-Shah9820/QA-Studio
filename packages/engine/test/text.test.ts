import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { extractRefs, leadingId, normalisePriority, splitGherkin, splitLines, unquote, yesNo } from '../src/ingest/text.js';

describe('text helpers', () => {
  test('extractRefs normalises and de-duplicates ids', () => {
    assert.deepEqual(extractRefs('FR-3, fr_03, AC 2; NFR-1 and REQ-10'), ['FR-03', 'AC-02', 'NFR-01', 'REQ-10']);
    assert.deepEqual(extractRefs(''), []);
    assert.deepEqual(extractRefs('FRIDAY 12'), []);
  });

  test('leadingId reads ids at the start of a line only', () => {
    assert.deepEqual(leadingId('FR-01: The page shall load'), { id: 'FR-01', rest: 'The page shall load' });
    assert.deepEqual(leadingId('ac 7 – Given x, when y, then z'), { id: 'AC-07', rest: 'Given x, when y, then z' });
    assert.equal(leadingId('See FR-01 for details'), null);
  });

  test('sub-numbered ids stay distinct', () => {
    assert.deepEqual(extractRefs('FR-1.1, fr 1.2 and FR-1. Next'), ['FR-01.1', 'FR-01.2', 'FR-01']);
    assert.deepEqual(leadingId('FR-1.2 Email is validated'), { id: 'FR-01.2', rest: 'Email is validated' });
    assert.deepEqual(leadingId('FR-01. The page shall load'), { id: 'FR-01', rest: 'The page shall load' });
    assert.equal(leadingId('FR-12345 is not an id'), null);
  });

  test('one spelling per id: leading zeros are dropped before padding', () => {
    assert.deepEqual(extractRefs('FR-001, FR-1, FR 01, AC-007, FR-001.02'), ['FR-01', 'AC-07', 'FR-01.2']);
    assert.deepEqual(leadingId('REQ-0012 Text'), { id: 'REQ-12', rest: 'Text' });
  });

  test('splitLines keeps numbers that are part of the step', () => {
    assert.deepEqual(splitLines('Enter 3-digit code\n10:00 slot is available\n1.5 kg bag\n2024-12-01 is selected'), [
      'Enter 3-digit code',
      '10:00 slot is available',
      '1.5 kg bag',
      '2024-12-01 is selected',
    ]);
    assert.deepEqual(splitLines('1 - Open\n2 – Click\nStep 3 - Check\n3-digit code\nStep 2 is shown'), [
      'Open',
      'Click',
      'Check',
      '3-digit code',
      'Step 2 is shown',
    ]);
  });

  test('splitLines strips tight and colon numbering styles', () => {
    assert.deepEqual(splitLines('1: Open the contact page\n2: Click Send'), ['Open the contact page', 'Click Send']);
    assert.deepEqual(splitLines('1- Open\n2)Click\n3.Check\nStep 4:Done\n5 :Close'), ['Open', 'Click', 'Check', 'Done', 'Close']);
    assert.deepEqual(splitLines('3-digit code\n10:00 slot\n1.5 kg\n12.30 pm'), ['3-digit code', '10:00 slot', '1.5 kg', '12.30 pm']);
  });

  test('splitLines keeps number ranges and drops a bare number line', () => {
    assert.deepEqual(splitLines('2 – 3 business days message is shown\n8 - 20 characters are accepted\n1 - Open'), [
      '2 – 3 business days message is shown',
      '8 - 20 characters are accepted',
      'Open',
    ]);
    assert.deepEqual(splitLines('1.\nOpen page\n2:\nClick Send'), ['Open page', 'Click Send']);
  });

  test('splitLines: tight dash numbering vs compounds', () => {
    assert.deepEqual(splitLines('1-Open page\n2-Click Send\n3 -Check\nSTEP 4: Done'), ['Open page', 'Click Send', 'Check', 'Done']);
    // Documented trade-off: a tight dash before a lower-case word is a compound, not numbering.
    assert.deepEqual(splitLines('3-digit code\n2-step form\n4-wheel drive'), ['3-digit code', '2-step form', '4-wheel drive']);
    // A lone tight dash before a capital is step text, not numbering; only a run of them is numbering.
    assert.deepEqual(splitLines('2-Factor code is sent'), ['2-Factor code is sent']);
    assert.deepEqual(splitLines('1. Open page\n3-D Secure page opens'), ['Open page', '3-D Secure page opens']);
    assert.deepEqual(splitLines('1-Open page\nThe form loads\n2-Click Send'), ['Open page', 'The form loads', 'Click Send']);
  });

  test('splitLines strips numbering and bullets', () => {
    assert.deepEqual(splitLines('1. Open page\n2) Click Send\nStep 3: Check'), ['Open page', 'Click Send', 'Check']);
    assert.deepEqual(splitLines('1. Open page 2. Click Send'), ['Open page', 'Click Send']);
    assert.deepEqual(splitLines('- one\n• two\n\n'), ['one', 'two']);
    assert.deepEqual(splitLines(''), []);
  });

  test('normalisePriority maps common scales', () => {
    assert.equal(normalisePriority('P1'), 'high');
    assert.equal(normalisePriority('Critical'), 'high');
    assert.equal(normalisePriority('Medium'), 'medium');
    assert.equal(normalisePriority('minor'), 'low');
    assert.equal(normalisePriority(''), null);
    assert.equal(normalisePriority('whenever'), null);
  });

  test('splitGherkin splits Given/When/Then', () => {
    assert.deepEqual(splitGherkin('Given a form, when I submit, then I see errors.'), {
      given: 'a form',
      when: 'I submit',
      then: 'I see errors',
    });
    assert.deepEqual(splitGherkin('The form shows errors'), { given: null, when: null, then: null });
  });

  test('yesNo and unquote', () => {
    assert.equal(yesNo('Yes'), true);
    assert.equal(yesNo('N'), false);
    assert.equal(yesNo('Conditional'), 'conditional');
    assert.equal(yesNo(''), null);
    assert.equal(unquote('"Please enter a valid email ID."'), 'Please enter a valid email ID.');
    assert.equal(unquote('“Curly”'), 'Curly');
  });
});
