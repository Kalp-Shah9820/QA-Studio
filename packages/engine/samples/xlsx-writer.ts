import * as XLSX from 'xlsx';
import type { SampleSpec } from './types.js';
import { SAMPLE_DATE, UAT } from './types.js';
import { normaliseOfficeZip } from './zip.js';

const STANDARD_HEADER = [
  'TC ID',
  'Module',
  'Test Scenario',
  'Pre-Conditions',
  'Test Steps',
  'Test Data',
  'Expected Result',
  'Priority',
  'Type',
  'Req / AC Ref',
  'Status',
  'Actual Result',
  'Comments',
];
/** Same information, the way a different QA team might name it. */
const ALT_HEADER = [
  'Test Case ID',
  'Feature',
  'Title',
  'Prerequisites',
  'Steps',
  'Input Data',
  'Expected Outcome',
  'Severity',
  'Category',
  'Requirement ID',
  'Execution Status',
  'Remarks',
];

const numbered = (steps: string[]) => steps.map((s, i) => `${i + 1}. ${s}`).join('\n');

function testCaseSheet(spec: SampleSpec): XLSX.WorkSheet {
  const { sheet } = spec;
  const standard = sheet.style === 'standard';
  const header = standard ? STANDARD_HEADER : ALT_HEADER;
  const top: string[][] = standard
    ? [
        ['Nimbus Home Services · Test Case Execution'],
        [`Item: ${spec.ticket} ${spec.title}`, '', '', 'Prepared by: QA Team', '', `Date: ${SAMPLE_DATE}`],
        [`Environment: UAT (${UAT})`, '', '', 'Build: 2026.11', '', 'Browsers: Chrome, Edge, Firefox'],
        [],
      ]
    : [];
  const rows = sheet.testCases.map((tc, i) => {
    // Merged "Module" cells: only the first row of a group carries the value.
    const prev = sheet.testCases[i - 1];
    const module = standard && prev && prev.module === tc.module ? null : tc.module;
    const base = [tc.id, module, tc.scenario, tc.pre ?? '', numbered(tc.steps), tc.data ?? '', tc.expected, tc.priority, tc.type, tc.refs ?? ''];
    return standard ? [...base, 'Not Run', '', ''] : [...base, 'Not Run', ''];
  });
  const aoa = [...top, header, ...rows];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const firstDataRow = top.length + 1;
  if (standard) {
    const merges: XLSX.Range[] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 6 } }];
    let start = 0;
    sheet.testCases.forEach((tc, i) => {
      const next = sheet.testCases[i + 1];
      if (!next || next.module !== tc.module) {
        if (i > start) merges.push({ s: { r: firstDataRow + start, c: 1 }, e: { r: firstDataRow + i, c: 1 } });
        start = i + 1;
      }
    });
    ws['!merges'] = merges;
  }
  ws['!cols'] = [10, 16, 38, 26, 52, 24, 48, 9, 13, 14, 11, 24, 20].map((wch) => ({ wch }));
  return ws;
}

export async function buildSheet(spec: SampleSpec): Promise<Buffer> {
  const wb = XLSX.utils.book_new();
  wb.Props = {
    Title: `${spec.ticket} ${spec.title} test cases`,
    Author: 'QA Team, Nimbus Digital (fictional)',
    CreatedDate: new Date(`${SAMPLE_DATE}T09:00:00Z`),
  };

  const instructions = XLSX.utils.aoa_to_sheet([
    ['How to use this workbook'],
    ['1. Execute each test case in "Testcase Execution" and record Status (Pass / Fail / Blocked / Not Run).'],
    ['2. "Data Events" lists analytics events to verify, when present.'],
    ['3. "Mandatory Validation" lists URLs that must pass the regression checks on every release.'],
  ]);
  instructions['!cols'] = [{ wch: 110 }];
  XLSX.utils.book_append_sheet(wb, instructions, 'Instructions');
  XLSX.utils.book_append_sheet(wb, testCaseSheet(spec), 'Testcase Execution');

  if (spec.sheet.dataEvents?.length) {
    const ws = XLSX.utils.aoa_to_sheet([
      ['Event Name', 'Trigger', 'Parameters', 'Notes'],
      ...spec.sheet.dataEvents.map((e) => [e.event, e.trigger, e.parameters, e.notes ?? '']),
    ]);
    ws['!cols'] = [{ wch: 18 }, { wch: 40 }, { wch: 40 }, { wch: 30 }];
    XLSX.utils.book_append_sheet(wb, ws, 'Data Events');
  }

  const reg = XLSX.utils.aoa_to_sheet([
    ['Page', 'URL', 'Validation'],
    ...spec.sheet.regression.map((r) => [r.page, r.url, r.check]),
  ]);
  reg['!cols'] = [{ wch: 22 }, { wch: 48 }, { wch: 50 }];
  XLSX.utils.book_append_sheet(wb, reg, 'Mandatory Validation');

  const raw = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer;
  return normaliseOfficeZip(raw);
}
