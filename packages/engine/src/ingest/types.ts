/** Output of the Ingest step: everything parsed from one BRD (.docx) + one test-case sheet (.xlsx). */

export type ItemKind = 'form' | 'page';
export type Priority = 'high' | 'medium' | 'low';

export interface Requirement {
  /** Normalised id, e.g. "FR-03" or "NFR-01". */
  id: string;
  text: string;
  priority: Priority | null;
  /** Heading of the BRD section the requirement came from. */
  section: string;
}

export interface AcceptanceCriterion {
  /** Normalised id, e.g. "AC-02". Generated ("AC-01"...) when the BRD gives none. */
  id: string;
  text: string;
  given: string | null;
  when: string | null;
  then: string | null;
}

export interface BrdField {
  /** Field name as written in the BRD (business wording, e.g. "Email ID"); not a selector. */
  name: string;
  type: string | null;
  /** true / false, or "conditional" when the BRD says so. */
  mandatory: boolean | 'conditional' | null;
  validation: string | null;
  /** Messages as written in the BRD. They may differ from the live site; discovery is the source of truth. */
  messages: { required: string | null; invalid: string | null };
  /** Other columns of the field table, by header. */
  extra: Record<string, string>;
}

export type LinkKind = 'page' | 'design' | 'document' | 'other';

export interface BrdLink {
  text: string;
  href: string;
  kind: LinkKind;
}

export interface BrdDoc {
  title: string | null;
  documentControl: Record<string, string>;
  pageDetails: Record<string, string>;
  overview: string[];
  scope: { in: string[]; out: string[] };
  requirements: Requirement[];
  nonFunctional: Requirement[];
  acceptanceCriteria: AcceptanceCriterion[];
  fields: BrdField[];
  /** Rows of any other table in a "components" section (page BRDs), by header. */
  components: Record<string, string>[];
  analytics: Record<string, string>[];
  links: BrdLink[];
  assumptions: string[];
  /** Heading outline, in document order. */
  outline: { level: number; text: string }[];
  warnings: string[];
  /** Ids the BRD lists with no text ("FR-09 | TBD"): skipped with a warning. Internal; not in ingest.json. */
  emptyIds: string[];
}

export interface TestCase {
  /** TC id as written in the sheet (trimmed). Unique within an item; duplicates are renamed with a warning. */
  id: string;
  module: string | null;
  scenario: string | null;
  description: string | null;
  preconditions: string[];
  steps: string[];
  testData: string | null;
  expected: string | null;
  priority: Priority | null;
  /** Free-text type/category column (e.g. Functional, Negative, UI, Accessibility). */
  type: string | null;
  /** Requirement / acceptance-criterion ids referenced by this TC, normalised (e.g. "FR-03", "AC-02"). */
  refs: string[];
  /** 1-based row number in the sheet, for traceability back to the source. */
  row: number;
}

export interface DataEvent {
  event: string;
  trigger: string | null;
  parameters: Record<string, string>;
  notes: string | null;
  row: number;
}

export interface RegressionUrl {
  page: string | null;
  url: string;
  /** Path part of the URL, so it can be run against any environment. */
  path: string;
  notes: string | null;
  row: number;
}

export interface SheetDoc {
  testCases: TestCase[];
  dataEvents: DataEvent[];
  regressionUrls: RegressionUrl[];
  /** Sheet names found in the workbook and what each was used for. */
  sheets: { name: string; usedAs: 'testCases' | 'dataEvents' | 'regressionUrls' | 'ignored' }[];
  warnings: string[];
}

export interface IngestResult {
  schemaVersion: 1;
  itemId: string;
  ticket: string | null;
  title: string | null;
  kind: ItemKind;
  page: { path: string | null; url: string | null };
  source: {
    brd: { file: string; sha256: string };
    sheet: { file: string; sha256: string };
  };
  brd: Omit<BrdDoc, 'warnings' | 'emptyIds'>;
  testCases: TestCase[];
  dataEvents: DataEvent[];
  regressionUrls: RegressionUrl[];
  sheets: SheetDoc['sheets'];
  stats: {
    requirements: number;
    acceptanceCriteria: number;
    fields: number;
    testCases: number;
    testCasesWithRefs: number;
  };
  warnings: string[];
  /** sha256 of this JSON without the hash itself: changes only when parsed content changes. */
  contentHash: string;
}
