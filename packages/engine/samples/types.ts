/** Content of one sample item: a BRD and its test-case sheet, for the fictional Nimbus Home Services site. */

export type Pri = 'High' | 'Medium' | 'Low';

export interface BrdSpec {
  version: string;
  date: string;
  status: string;
  pageName: string;
  pageUrl: string;
  pageType: string;
  overview: string[];
  scopeIn: string[];
  scopeOut: string[];
  requirements: { id: string; text: string; priority: Pri }[];
  /** Different BRD authors lay requirements out differently; the parser must handle both. */
  requirementsStyle: 'table' | 'list';
  fields?: {
    field: string;
    type: string;
    mandatory: string;
    validation: string;
    required: string;
    invalid: string;
    extra?: Record<string, string>;
  }[];
  fieldExtraColumns?: string[];
  components?: { component: string; behaviour: string; notes?: string }[];
  acceptanceCriteria: { id: string; given: string; when: string; then: string }[];
  acStyle: 'list' | 'gwt-table' | 'text-table';
  nonFunctional: { id: string; text: string }[];
  analytics?: { event: string; trigger: string }[];
  links: { label: string; text: string; href: string }[];
  assumptions: string[];
}

export interface TcSpec {
  id: string;
  module: string;
  scenario: string;
  pre?: string;
  steps: string[];
  data?: string;
  expected: string;
  priority: Pri;
  type: string;
  refs?: string;
}

export interface SheetSpec {
  /** "standard": title block + "TC ID…" headers on row 5. "alt": headers on row 1 with different names. */
  style: 'standard' | 'alt';
  testCases: TcSpec[];
  dataEvents?: { event: string; trigger: string; parameters: string; notes?: string }[];
  regression: { page: string; url: string; check: string }[];
}

export interface SampleSpec {
  /** File stem, e.g. "NHS-002_service-enquiry". */
  id: string;
  ticket: string;
  title: string;
  brd: BrdSpec;
  sheet: SheetSpec;
}

export const LIVE = 'https://www.nimbus-home.example';
export const UAT = 'https://uat.nimbus-home.example';
export const DESIGN = 'https://design.nimbus-home.example/files';
export const DOCS = 'https://docs.nimbus-home.example';
/** All sample documents carry this date so regenerated files are identical. */
export const SAMPLE_DATE = '2026-11-02';
