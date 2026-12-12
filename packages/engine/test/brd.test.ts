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

  test('an id with no text is skipped with a warning, not stored empty', () => {
    const doc = parseBrdHtml(`
      <h1>Requirements</h1><p>FR-01: A</p><p>AC-03:</p><ul><li>FR-04 (Priority: High)</li></ul>
      <h1>Assumptions</h1><table><tr><td>FR-05</td><td></td></tr></table>`);
    assert.deepEqual(doc.requirements.map((r) => r.id), ['FR-01']);
    assert.deepEqual(doc.acceptanceCriteria, []);
    for (const id of ['AC-03', 'FR-04', 'FR-05']) assert.ok(doc.warnings.some((w) => w.includes(`${id} has an id but no text`)), id);
  });

  test('sub-bullets are details of their parent, unless they carry their own id', () => {
    const doc = parseBrdHtml(`
      <h1>Requirements</h1>
      <ul>
        <li>FR-03: Form collects contact details<ul><li>Name</li><li>Email<ul><li>Work or personal</li></ul></li></ul></li>
        <li>FR-04<ul><li>Shows a map</li></ul></li>
        <li>FR-05: Parent<ul><li>FR-05.1: Child with its own id</li></ul></li>
      </ul>
      <h1>Acceptance criteria</h1>
      <ol><li>AC-01: Errors show<ul><li>under each field</li></ul></li></ol>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [
      ['FR-03', 'Form collects contact details\n- Name\n- Email\n- Work or personal'],
      ['FR-04', '- Shows a map'],
      ['FR-05', 'Parent'],
      ['FR-05.1', 'Child with its own id'],
    ]);
    assert.equal(doc.acceptanceCriteria[0]?.text, 'Errors show\n- under each field');
    assert.ok(!doc.warnings.some((w) => w.includes('assigned')));
  });

  test('requirements table: "Requirement #" is the id column, not the text', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><th>Requirement #</th><th>Description</th><th>Priority</th></tr>
      <tr><td>FR-001</td><td>Show the form</td><td>High</td></tr>
      <tr><td>FR-002</td><td>Validate email</td><td>Low</td></tr></table>
      <h1>Non-functional requirements</h1>
      <table><tr><th>Requirement No</th><th>Requirement</th></tr><tr><td>NFR-1</td><td>Fast</td></tr></table>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text, r.priority]), [
      ['FR-01', 'Show the form', 'high'],
      ['FR-02', 'Validate email', 'low'],
    ]);
    assert.deepEqual(doc.nonFunctional.map((r) => [r.id, r.text]), [['NFR-01', 'Fast']]);
  });

  test('a cross-reference column is never taken as the id column', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><th>Description</th><th>Linked AC</th></tr><tr><td>FR-01: Show form</td><td>AC-01</td></tr></table>
      <h1>Acceptance criteria</h1>
      <table><tr><th>Criterion</th><th>Related FR</th></tr><tr><td>AC-01: Errors show</td><td>FR-02</td></tr></table>
      <table><tr><th>Text</th><th>Covers</th></tr><tr><td>Focus moves to the first error</td><td>FR-01</td></tr></table>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [['FR-01', 'Show form']]);
    assert.deepEqual(doc.acceptanceCriteria.map((a) => [a.id, a.text]), [
      ['AC-01', 'Errors show'],
      ['AC-02', 'Focus moves to the first error'],
    ]);
    assert.ok(!doc.warnings.some((w) => w.startsWith('Duplicate')));
    assert.equal(doc.warnings.filter((w) => w.includes('assigned')).length, 1);
  });

  test('ids nested at any depth stand alone', () => {
    const doc = parseBrdHtml(`
      <h1>Requirements</h1>
      <ul>
        <li>FR-03: Collects details<ul><li>Email<ul><li>FR-03.1: Must be valid<ul><li>RFC style</li></ul></li></ul></li></ul></li>
        <li><ul><li>FR-05.1: Wrapped child</li></ul></li>
      </ul>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [
      ['FR-03', 'Collects details\n- Email'],
      ['FR-03.1', 'Must be valid\n- RFC style'],
      ['FR-05.1', 'Wrapped child'],
    ]);
  });

  test('requirement table rows with an id but empty or placeholder text are reported', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><th>ID</th><th>Description</th></tr>
      <tr><td>FR-06</td><td>Real</td></tr><tr><td>FR-07</td><td></td></tr><tr><td>FR-08</td><td>-</td></tr>
      <tr><td>FR-09</td><td>TBD</td></tr><tr><td></td><td>n/a</td></tr></table>`);
    assert.deepEqual(doc.requirements.map((r) => r.id), ['FR-06']);
    for (const id of ['FR-07', 'FR-08', 'FR-09']) assert.ok(doc.warnings.some((w) => w.includes(`${id} has an id but no text`)), id);
    assert.ok(!doc.warnings.some((w) => w.includes('assigned')));
  });

  test('sub-bullet details extend an acceptance criterion but stay out of then', () => {
    const doc = parseBrdHtml(`
      <h1>Acceptance criteria</h1>
      <ol><li>AC-01: Given a form, when I submit empty, then errors show<ul><li>under each field</li></ul></li>
      <li>Given a page, when it loads, then a banner plays<ul><li>muted</li></ul></li></ol>`);
    assert.equal(doc.acceptanceCriteria[0]?.text, 'Given a form, when I submit empty, then errors show\n- under each field');
    assert.equal(doc.acceptanceCriteria[0]?.then, 'errors show');
    assert.equal(doc.acceptanceCriteria[1]?.then, 'a banner plays');
  });

  test('acceptance table rows with an id but empty or placeholder text are reported', () => {
    const doc = parseBrdHtml(`
      <h1>Acceptance criteria</h1>
      <table><tr><th>ID</th><th>Criterion</th></tr>
      <tr><td>AC-03</td><td>Real</td></tr><tr><td>AC-04</td><td>TBD</td></tr><tr><td>AC-05</td><td></td></tr></table>
      <table><tr><th>ID</th><th>Given</th><th>When</th><th>Then</th></tr><tr><td>AC-06</td><td>-</td><td>-</td><td>-</td></tr></table>`);
    assert.deepEqual(doc.acceptanceCriteria.map((a) => a.id), ['AC-03']);
    assert.deepEqual(doc.emptyIds, ['AC-04', 'AC-05', 'AC-06']);
    for (const id of doc.emptyIds) assert.ok(doc.warnings.some((w) => w.includes(`${id} has an id but no text`)), id);
  });

  test('an unrecognised cross-reference column does not override the id in the text', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><th>Requirement</th><th>Supersedes</th></tr><tr><td>FR-03: Show form</td><td>FR-01</td></tr></table>
      <table><tr><th>Requirement</th><th>See also</th></tr><tr><td>FR-04: Validate</td><td>FR-02</td></tr></table>
      <table><tr><th>Requirement</th><th>Origin</th></tr><tr><td>FR-05: Submit</td><td>FR-01</td></tr></table>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [
      ['FR-03', 'Show form'],
      ['FR-04', 'Validate'],
      ['FR-05', 'Submit'],
    ]);
  });

  test('an id cell with text left of the text column gives the row its id', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><th>Requirement</th><th>Details</th></tr><tr><td>FR-01: Show form</td><td>Shown on load</td></tr></table>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [['FR-01', 'Shown on load']]);
    assert.ok(!doc.warnings.some((w) => w.includes('assigned')));
  });

  test('an id in a notes cell right of the text never becomes the row id', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><th>Details</th><th>Notes</th></tr><tr><td>Show form</td><td>FR-09 was merged here</td></tr></table>`);
    assert.equal(doc.requirements.length, 1);
    assert.notEqual(doc.requirements[0]?.id, 'FR-09');
    assert.equal(doc.requirements[0]?.text, 'Show form');
  });

  test('Given/When/Then rows keep the id in their scenario cell; a "Requirement" id column right of the text counts', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><th>Description</th><th>Requirement</th></tr><tr><td>Show form</td><td>FR-07</td></tr></table>
      <table><tr><th>Description</th><th>Origin</th></tr><tr><td>Validate</td><td>FR-01</td></tr></table>
      <h1>Acceptance criteria</h1>
      <table><tr><th>Scenario</th><th>Given</th><th>When</th><th>Then</th></tr>
      <tr><td>AC-01: Login</td><td>a form</td><td>I submit</td><td>errors show</td></tr></table>`);
    assert.equal(doc.requirements.find((r) => r.text === 'Show form')?.id, 'FR-07');
    assert.notEqual(doc.requirements.find((r) => r.text === 'Validate')?.id, 'FR-01');
    assert.deepEqual(doc.acceptanceCriteria.map((a) => [a.id, a.given, a.when, a.then]), [['AC-01', 'a form', 'I submit', 'errors show']]);
  });

  test('a description header with other words is the text column', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><th>ID</th><th>Feature Description</th><th>Owner</th></tr><tr><td>FR-01</td><td>Show form</td><td>QA</td></tr></table>
      <table><tr><th>ID</th><th>Descriptions</th><th>Status</th></tr><tr><td>FR-02</td><td>Validate email</td><td>Open</td></tr></table>
      <h1>Acceptance criteria</h1>
      <table><tr><th>AC ID</th><th>Expected Behaviour Description</th><th>Tester</th></tr><tr><td>AC-01</td><td>Errors show inline</td><td>QA</td></tr></table>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [
      ['FR-01', 'Show form'],
      ['FR-02', 'Validate email'],
    ]);
    assert.deepEqual(doc.acceptanceCriteria.map((a) => [a.id, a.text]), [['AC-01', 'Errors show inline']]);
  });

  test('a serial-number column before the id column does not hide the real ids', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><th>#</th><th>Req ID</th><th>Description</th></tr>
      <tr><td>1</td><td>FR-05</td><td>Show slots</td></tr><tr><td>2</td><td>FR-06</td><td>Book a slot</td></tr></table>
      <h1>Acceptance criteria</h1>
      <table><tr><th>No</th><th>AC ID</th><th>Criterion</th></tr><tr><td>1</td><td>AC-07</td><td>Slots load</td></tr></table>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [['FR-05', 'Show slots'], ['FR-06', 'Book a slot']]);
    assert.deepEqual(doc.acceptanceCriteria.map((a) => [a.id, a.text]), [['AC-07', 'Slots load']]);
    assert.ok(!doc.warnings.some((w) => w.includes('assigned')));
  });

  test('a table without a header row keeps its first row', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><td>FR-01</td><td>Show form</td></tr><tr><td>FR-02</td><td>Validate email</td></tr></table>
      <h1>Acceptance criteria</h1>
      <table><tr><td>AC-01: Errors show</td></tr><tr><td>AC-02: Focus moves</td></tr></table>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [['FR-01', 'Show form'], ['FR-02', 'Validate email']]);
    assert.deepEqual(doc.acceptanceCriteria.map((a) => [a.id, a.text]), [['AC-01', 'Errors show'], ['AC-02', 'Focus moves']]);
  });

  test('a placeholder before sub-bullets is not text, for criteria as for requirements', () => {
    const doc = parseBrdHtml(`
      <h1>Requirements</h1><ul><li>FR-02: TBD<ul><li>x</li></ul></li><li>TBD</li></ul>
      <h1>Acceptance criteria</h1><ul><li>AC-02: TBD<ul><li>under each field</li></ul></li><li>N/A</li></ul>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [['FR-02', '- x']]);
    assert.deepEqual(doc.acceptanceCriteria.map((a) => [a.id, a.text]), [['AC-02', '- under each field']]);
    assert.ok(!doc.warnings.some((w) => w.includes('assigned')));
  });

  test('text column is chosen by whole header words: "Business Context" never wins over "Requirement"', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><th>ID</th><th>Requirement</th><th>Business Context</th></tr><tr><td>FR-01</td><td>Show the form</td><td>Marketing campaign</td></tr></table>
      <table><tr><th>ID</th><th>Requirement</th><th>Design Details</th></tr><tr><td>FR-02</td><td>Validate email</td><td>See mock-up</td></tr></table>
      <table><tr><th>ID</th><th>Requirement Description</th><th>Requirement Owner</th></tr><tr><td>FR-03</td><td>Submit</td><td>QA</td></tr></table>
      <h1>Acceptance criteria</h1>
      <table><tr><th>ID</th><th>Context</th><th>Criterion</th></tr><tr><td>AC-01</td><td>Campaign</td><td>Errors show</td></tr></table>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [
      ['FR-01', 'Show the form'],
      ['FR-02', 'Validate email'],
      ['FR-03', 'Submit'],
    ]);
    assert.deepEqual(doc.acceptanceCriteria.map((a) => [a.id, a.text]), [['AC-01', 'Errors show']]);
  });

  test('a row without an id never takes one from a notes cell', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><th>ID</th><th>Requirement</th><th>Notes</th></tr>
      <tr><td>FR-01</td><td>Show the form</td><td></td></tr>
      <tr><td></td><td>Show a banner</td><td>FR-01 must ship first</td></tr>
      <tr><td></td><td>Show a map</td><td>FR-05 shares the API</td></tr>
      <tr><td>FR-05</td><td>Real five</td><td></td></tr></table>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [
      ['FR-01', 'Show the form'],
      ['FR-02', 'Show a banner'],
      ['FR-03', 'Show a map'],
      ['FR-05', 'Real five'],
    ]);
    assert.ok(!doc.warnings.some((w) => w.startsWith('Duplicate')));
  });

  test('a merged title row is skipped; the next row is the header (or data)', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><td colspan="2">Functional Requirements</td></tr><tr><td>FR-01</td><td>Show the form</td></tr></table>
      <table><tr><td colspan="2">Validation</td></tr><tr><th>ID</th><th>Description</th></tr><tr><td>FR-02</td><td>Validate</td></tr></table>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [['FR-01', 'Show the form'], ['FR-02', 'Validate']]);
  });

  test('a headerless table keeps its priority column out of the text', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <table><tr><td>FR-01</td><td>Show form</td><td>High</td></tr><tr><td>FR-02</td><td>Validate email</td><td></td></tr></table>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text, r.priority]), [
      ['FR-01', 'Show form', 'high'],
      ['FR-02', 'Validate email', null],
    ]);
  });

  test('a list right after an id paragraph is that item\'s details', () => {
    const doc = parseBrdHtml(`
      <h1>Functional requirements</h1>
      <p>FR-03: The form collects:</p><ul><li>Name</li><li>Email</li></ul>
      <p>FR-04:</p><ol><li>Shows a map</li></ol>
      <p>FR-06: A</p><ul><li>FR-07: B</li></ul>
      <p>Notes for the reader.</p><ul><li>FR-08: C</li></ul>`);
    assert.deepEqual(doc.requirements.map((r) => [r.id, r.text]), [
      ['FR-03', 'The form collects:\n- Name\n- Email'],
      ['FR-04', '- Shows a map'],
      ['FR-06', 'A'],
      ['FR-07', 'B'],
      ['FR-08', 'C'],
    ]);
    assert.ok(!doc.warnings.some((w) => w.includes('assigned')));
  });

  test('Given/When/Then written as sub-bullets fills the parts', () => {
    const doc = parseBrdHtml(`
      <h1>Acceptance criteria</h1>
      <ol><li>AC-01: Submit<ul><li>Given the form is open</li><li>When I submit empty</li><li>Then errors show.</li></ul></li></ol>
      <p>AC-02: Resend</p><ul><li>Given an OTP was sent</li><li>When I wait 30 s</li><li>Then Resend is enabled</li></ul>`);
    assert.deepEqual(
      doc.acceptanceCriteria.map((a) => [a.id, a.given, a.when, a.then]),
      [
        ['AC-01', 'the form is open', 'I submit empty', 'errors show'],
        ['AC-02', 'an OTP was sent', 'I wait 30 s', 'Resend is enabled'],
      ],
    );
  });

  test('an empty Given/When/Then row is ignored without a misleading warning', () => {
    const doc = parseBrdHtml(`
      <h1>Acceptance criteria</h1>
      <table><tr><th>Given</th><th>When</th><th>Then</th></tr>
      <tr><td>a form</td><td>I submit</td><td>errors show</td></tr>
      <tr><td>-</td><td>-</td><td>-</td></tr></table>`);
    assert.deepEqual(doc.acceptanceCriteria.map((a) => a.id), ['AC-01']);
    assert.equal(doc.warnings.filter((w) => w.includes('assigned')).length, 1);
  });

  test('duplicate ids are reported, missing sections are warned about', () => {
    const doc = parseBrdHtml(`<h1>Requirements</h1><p>FR-01: One</p><p>FR-01: Again</p>`);
    assert.equal(doc.requirements.length, 1);
    assert.ok(doc.warnings.some((w) => w.includes('Duplicate id FR-01')));
    assert.ok(doc.warnings.some((w) => w.includes('No acceptance criteria')));
    assert.ok(doc.warnings.some((w) => w.includes('No page URL')));
  });
});
