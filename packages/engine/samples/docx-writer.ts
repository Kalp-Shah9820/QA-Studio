import {
  Document,
  ExternalHyperlink,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type { SampleSpec } from './types.js';
import { normaliseOfficeZip } from './zip.js';

const text = (t: string) => new Paragraph({ children: [new TextRun(t)] });
const bullet = (t: string) => new Paragraph({ text: t, bullet: { level: 0 } });
const heading = (t: string, level: 1 | 2 = 1) =>
  new Paragraph({ text: t, heading: level === 1 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2 });

function cell(value: string, header = false): TableCell {
  return new TableCell({
    children: value.split('\n').map((line) => new Paragraph({ children: [new TextRun({ text: line, bold: header })] })),
    shading: header ? { type: ShadingType.CLEAR, fill: 'DCE6F2', color: 'auto' } : undefined,
  });
}

function table(header: string[], rows: string[][]): Table {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({ tableHeader: true, children: header.map((h) => cell(h, true)) }),
      ...rows.map((r) => new TableRow({ children: r.map((c) => cell(c)) })),
    ],
  });
}

function keyValueTable(rows: [string, string][]): Table {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows.map(([k, v]) => new TableRow({ children: [cell(k, true), cell(v)] })),
  });
}

export async function buildBrd(spec: SampleSpec): Promise<Buffer> {
  const b = spec.brd;
  const children: (Paragraph | Table)[] = [];
  let n = 0;
  const section = (title: string) => {
    n += 1;
    children.push(heading(`${n}. ${title}`));
  };

  children.push(new Paragraph({ text: `${spec.ticket} ${spec.title}`, heading: HeadingLevel.TITLE }));
  children.push(text('Business Requirements Document · Nimbus Home Services (fictional company)'));

  section('Document control');
  children.push(
    keyValueTable([
      ['Document', 'Business Requirements Document'],
      ['Ticket', spec.ticket],
      ['Title', spec.title],
      ['Version', b.version],
      ['Status', b.status],
      ['Date', b.date],
      ['Prepared by', 'Business Analysis, Nimbus Digital'],
      ['Approved by', 'Product Owner, Nimbus Digital'],
    ]),
  );

  section('Overview');
  b.overview.forEach((p) => children.push(text(p)));

  section('Scope');
  children.push(heading('In scope', 2));
  b.scopeIn.forEach((s) => children.push(bullet(s)));
  children.push(heading('Out of scope', 2));
  b.scopeOut.forEach((s) => children.push(bullet(s)));

  section('Page details');
  children.push(
    keyValueTable([
      ['Page name', b.pageName],
      ['Page URL', b.pageUrl],
      ['Page type', b.pageType],
      ['Themes', 'classic, modern (same content, different markup)'],
      ['Devices', 'Desktop 1440 px, tablet 768 px, mobile 375 px'],
    ]),
  );

  section('Functional requirements');
  if (b.requirementsStyle === 'table') {
    children.push(table(['Req ID', 'Requirement', 'Priority'], b.requirements.map((r) => [r.id, r.text, r.priority])));
  } else {
    children.push(text('The solution shall meet the following requirements.'));
    b.requirements.forEach((r) => children.push(bullet(`${r.id}: ${r.text} (Priority: ${r.priority})`)));
  }

  if (b.fields?.length) {
    section('Field specification');
    const extra = b.fieldExtraColumns ?? [];
    children.push(
      table(
        ['Field', 'Type', 'Mandatory', 'Validation rule', 'Error message (required)', 'Error message (invalid)', ...extra],
        b.fields.map((f) => [
          f.field,
          f.type,
          f.mandatory,
          f.validation,
          f.required,
          f.invalid,
          ...extra.map((c) => f.extra?.[c] ?? '–'),
        ]),
      ),
    );
  }

  if (b.components?.length) {
    section('Component behaviour');
    children.push(
      table(
        ['Component', 'Behaviour', 'Notes'],
        b.components.map((c) => [c.component, c.behaviour, c.notes ?? '–']),
      ),
    );
  }

  section('Acceptance criteria');
  if (b.acStyle === 'list') {
    b.acceptanceCriteria.forEach((a) => children.push(bullet(`${a.id}: Given ${a.given}, when ${a.when}, then ${a.then}.`)));
  } else if (b.acStyle === 'gwt-table') {
    children.push(table(['ID', 'Given', 'When', 'Then'], b.acceptanceCriteria.map((a) => [a.id, a.given, a.when, a.then])));
  } else {
    children.push(
      table(
        ['AC ID', 'Acceptance criteria'],
        b.acceptanceCriteria.map((a) => [a.id, `Given ${a.given}, when ${a.when}, then ${a.then}.`]),
      ),
    );
  }

  section('Non-functional requirements');
  b.nonFunctional.forEach((r) => children.push(text(`${r.id}: ${r.text}`)));

  if (b.analytics?.length) {
    section('Analytics requirements');
    children.push(text('Detailed parameters are listed in the "Data Events" tab of the test-case sheet.'));
    children.push(table(['Event', 'Trigger'], b.analytics.map((a) => [a.event, a.trigger])));
  }

  section('Links and references');
  b.links.forEach((l) =>
    children.push(
      new Paragraph({
        children: [
          new TextRun(`${l.label}: `),
          new ExternalHyperlink({ link: l.href, children: [new TextRun({ text: l.text, style: 'Hyperlink' })] }),
        ],
      }),
    ),
  );

  section('Assumptions and open questions');
  b.assumptions.forEach((a) => children.push(bullet(a)));

  const doc = new Document({
    creator: 'Nimbus Digital (fictional)',
    title: `${spec.ticket} ${spec.title} BRD`,
    description: 'Sample BRD generated for QA Studio',
    sections: [{ children }],
  });
  return normaliseOfficeZip(await Packer.toBuffer(doc));
}
