import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { pageUrlFrom, parseBrdHtml, pathFromUrl } from '../src/ingest/brd.js';

describe('BRD parser: layout variants', () => {
  test('requirements as paragraphs with messy ids, priorities as suffixes', () => {
    const doc = parseBrdHtml(`
      <h1>NHS-900 Example</h1>
      <h1>3. Functional Requirements</h1>
      <p>The solution shall:</p>
      <p>fr_1 – Show the form (Priority: High)</p>
      <p>FR 2: Validate the email</p>
      <ul><li>FR-03) Redirect after submit</li></ul>
      <p>NFR-01: Load in 2 seconds</p>`);
    assert.equal(doc.title, 'NHS-900 Example');
    assert.deepEqual(
      doc.requirements.map((r) => [r.id, r.text, r.priority]),
      [
        ['FR-01', 'Show the form', 'high'],
        ['FR-02', 'Validate the email', null],
        ['FR-03', 'Redirect after submit', null],
      ],
    );
    assert.deepEqual(doc.nonFunctional.map((r) => r.id), ['NFR-01']);
    assert.equal(doc.requirements[0]?.section, 'Functional Requirements');
  });

  test('acceptance criteria without ids get generated ids and a warning', () => {
    const doc = parseBrdHtml(`
      <h2>Acceptance Criteria</h2>
      <ol><li>Given a page, when it loads, then a form is shown</li><li>Errors are announced</li></ol>`);
    assert.deepEqual(doc.acceptanceCriteria.map((a) => a.id), ['AC-01', 'AC-02']);
    assert.equal(doc.acceptanceCriteria[0]?.when, 'it loads');
    assert.equal(doc.acceptanceCriteria[1]?.given, null);
    assert.ok(doc.warnings.some((w) => w.includes('assigned AC-01')));
  });

  test('acceptance criteria as a Given/When/Then table', () => {
    const doc = parseBrdHtml(`
      <h1>Acceptance criteria</h1>
      <table><tr><th>ID</th><th>Given</th><th>When</th><th>Then</th></tr>
      <tr><td>AC-1</td><td>an empty form</td><td>I submit</td><td>errors show</td></tr></table>`);
    assert.deepEqual(doc.acceptanceCriteria[0], {
      id: 'AC-01',
      text: 'Given an empty form, when I submit, then errors show',
      given: 'an empty form',
      when: 'I submit',
      then: 'errors show',
    });
  });

  test('field table recognised by headers anywhere, quotes stripped, N/A as null', () => {
    const doc = parseBrdHtml(`
      <h1>Form</h1>
      <table>
        <tr><td>Field Name</td><td>Field Type</td><td>Required?</td><td>Format</td><td>Mandatory error</td><td>Invalid format error</td><td>Comments</td></tr>
        <tr><td>Email ID</td><td>Email</td><td>Y</td><td>name@domain</td><td>“Enter email.”</td><td>'Bad email.'</td><td>Used for receipts</td></tr>
        <tr><td>Promo</td><td>Text</td><td>Optional</td><td>N/A</td><td>-</td><td>N/A</td><td></td></tr>
      </table>`);
    assert.equal(doc.fields.length, 2);
    assert.deepEqual(doc.fields[0], {
      name: 'Email ID',
      type: 'Email',
      mandatory: true,
      validation: 'name@domain',
      messages: { required: 'Enter email.', invalid: 'Bad email.' },
      extra: { Comments: 'Used for receipts' },
    });
    assert.deepEqual(doc.fields[1]?.messages, { required: null, invalid: null });
    assert.equal(doc.fields[1]?.mandatory, false);
    assert.equal(doc.fields[1]?.validation, null);
  });

  test('scope sub-headings, page details and links', () => {
    const doc = parseBrdHtml(`
      <h1>Scope</h1><h2>In scope</h2><ul><li>Form</li></ul><h2>Out of scope</h2><ul><li>Chat</li></ul>
      <h1>Page details</h1>
      <table><tr><td>Page type</td><td>Form</td></tr><tr><td>Page URL</td><td>https://www.site.example/contact</td></tr></table>
      <h1>References</h1>
      <p>Design: <a href="https://design.site.example/f/1">Figma file</a></p>
      <p>Spec: https://docs.site.example/spec.pdf.</p>`);
    assert.deepEqual(doc.scope, { in: ['Form'], out: ['Chat'] });
    assert.equal(doc.pageDetails['Page URL'], 'https://www.site.example/contact');
    assert.deepEqual(
      doc.links.map((l) => [l.kind, l.href]),
      [
        ['design', 'https://design.site.example/f/1'],
        ['page', 'https://www.site.example/contact'],
        ['document', 'https://docs.site.example/spec.pdf'],
      ],
    );
  });

  test('assigned ids never take an id written elsewhere in the document', () => {
    const doc = parseBrdHtml(`
      <h1>Requirements</h1><ul><li>FR-01: A</li><li>Unnumbered B</li><li>FR-02: C</li></ul>
      <h1>Acceptance criteria</h1><ol><li>AC-02: x</li><li>y</li></ol>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [['FR-01', 'A'], ['FR-03', 'Unnumbered B'], ['FR-02', 'C']]);
    assert.deepEqual(doc.acceptanceCriteria.map((a) => [a.id, a.text]), [['AC-02', 'x'], ['AC-03', 'y']]);
    assert.ok(!doc.warnings.some((w) => w.startsWith('Duplicate')));
  });

  test('sub-numbered requirements are all kept', () => {
    const doc = parseBrdHtml(`<h1>Requirements</h1><p>FR-1.1 Name is required</p><p>FR-1.2 Email is validated</p>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [['FR-01.1', 'Name is required'], ['FR-01.2', 'Email is validated']]);
  });

  test('merged table cells keep every column in place', () => {
    const doc = parseBrdHtml(`
      <h1>Field specification</h1>
      <table>
        <tr><th>Step</th><th>Field</th><th>Type</th><th>Mandatory</th><th>Required message</th><th>Invalid message</th></tr>
        <tr><td rowspan="2">Step 1</td><td>Name</td><td>Text</td><td>Yes</td><td colspan="2">Enter your name.</td></tr>
        <tr><td>Email</td><td>Email</td><td>Yes</td><td>Enter email.</td><td>Bad email.</td></tr>
      </table>`);
    assert.deepEqual(doc.fields.map((f) => [f.name, f.type, f.extra.Step]), [['Name', 'Text', 'Step 1'], ['Email', 'Email', 'Step 1']]);
    assert.deepEqual(doc.fields[0]?.messages, { required: 'Enter your name.', invalid: 'Enter your name.' });
    assert.deepEqual(doc.fields[1]?.messages, { required: 'Enter email.', invalid: 'Bad email.' });
  });

  test('acceptance table: an id-like header is never the text column', () => {
    const doc = parseBrdHtml(`
      <h1>Acceptance criteria</h1>
      <table><tr><th>Criteria ID</th><th>Description</th></tr><tr><td>AC-1</td><td>Errors are announced</td></tr></table>`);
    assert.deepEqual(doc.acceptanceCriteria.map((a) => [a.id, a.text]), [['AC-01', 'Errors are announced']]);
  });

  test('Given/When/Then cells: keywords not doubled, inner "when" not split, Scenario column ignored', () => {
    const doc = parseBrdHtml(`
      <h1>Acceptance criteria</h1>
      <table><tr><th>ID</th><th>Scenario</th><th>Given</th><th>When</th><th>Then</th></tr>
      <tr><td>AC-1</td><td>Submit empty</td><td>Given the form is open</td><td>When the user submits</td><td>Then errors show.</td></tr>
      <tr><td>AC-2</td><td>Expiry</td><td>the user waits when OTP expires</td><td>they verify</td><td>an error shows</td></tr></table>`);
    assert.deepEqual(doc.acceptanceCriteria[0], {
      id: 'AC-01',
      text: 'Given the form is open, when the user submits, then errors show',
      given: 'the form is open',
      when: 'the user submits',
      then: 'errors show',
    });
    assert.equal(doc.acceptanceCriteria[1]?.given, 'the user waits when OTP expires');
    assert.equal(doc.acceptanceCriteria[1]?.when, 'they verify');
  });

  test('page URL comes from the page row, not a design or doc link', () => {
    assert.equal(
      pageUrlFrom({ 'Design link': 'https://design.site.example/files/contact', 'Page URL': 'https://uat.site.example/contact' }),
      'https://uat.site.example/contact',
    );
    assert.equal(pageUrlFrom({ 'Spec link': 'https://docs.site.example/a.pdf', 'Live path': '/contact (relative)' }), '/contact');
    assert.equal(pageUrlFrom({ 'Page URL': 'TBD' }), null);
  });

  test('pathFromUrl handles URLs without a scheme and rejects non-URLs', () => {
    assert.equal(pathFromUrl('localhost:4000/contact'), '/contact');
    assert.equal(pathFromUrl('www.site.example/contact?x=1'), '/contact');
    assert.equal(pathFromUrl('//cdn.site.example/x'), '/x');
    assert.equal(pathFromUrl('https://www.site.example'), '/');
    assert.equal(pathFromUrl('/about#team'), '/about');
    assert.equal(pathFromUrl('//host/x'), null);
    assert.equal(pathFromUrl('not a url'), null);
    assert.equal(pathFromUrl('info@site.example'), null);
    assert.equal(pathFromUrl('mailto:info@site.example'), null);
  });

  test('duplicate ids are reported, missing sections are warned about', () => {
    const doc = parseBrdHtml(`<h1>Requirements</h1><p>FR-01: One</p><p>FR-01: Again</p>`);
    assert.equal(doc.requirements.length, 1);
    assert.ok(doc.warnings.some((w) => w.includes('Duplicate id FR-01')));
    assert.ok(doc.warnings.some((w) => w.includes('No acceptance criteria')));
    assert.ok(doc.warnings.some((w) => w.includes('No page URL')));
  });
});
