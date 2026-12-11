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
