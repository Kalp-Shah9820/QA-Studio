/**
 * The contract (spec §5.3): contract.<theme>.json, built from ingest.json + evidence.<theme>.json (+ the agent's
 * results, if any), reviewed by a person, then approved. Codegen (M6) reads only approved contracts.
 *
 * Every selector and message here comes from discovery evidence (or from what the agent was shown in its MCP
 * session). Text from the sheet or the BRD is kept for comparison only and is never `verified` (rule 3).
 */
import type { Locator } from '../discovery/locators.js';
import type { Theme } from '../discovery/types.js';
import type { ItemKind } from '../ingest/types.js';

/** Where an expected value comes from. Only 'evidence', 'agent' and 'rule' can be verified. */
export type ExpectSource = 'evidence' | 'agent' | 'rule' | 'sheet' | 'brd';

export type ExpectKind =
  | 'message' // an error / info message shown for a field or the form
  | 'text' // a text visible on the page (heading, live region, success text)
  | 'url' // the page path after an action
  | 'title' // document title
  | 'options' // option labels of a select / radio group / filter
  | 'length' // characters a field keeps (max length)
  | 'state' // a state: visible / hidden / enabled / disabled / pressed / focused / playing / muted ...
  | 'values' // which fields keep a value (reset)
  | 'rule'; // an audit rule, e.g. "no serious or critical axe violations"

export interface Expectation {
  kind: ExpectKind;
  /** What it applies to: a field key, a control name, "form", "page", ... */
  target: string | null;
  value: string | number | boolean | string[];
  verified: boolean;
  source: ExpectSource;
  /** Where it was seen: discovery phase / screenshot, or the agent transcript. */
  seenAt: string | null;
}

export type CheckKind =
  | 'page-load'
  | 'field-presence'
  | 'field-state'
  | 'field-options'
  | 'required-empty'
  | 'required-field'
  | 'invalid-value'
  | 'max-length'
  | 'optional-field'
  | 'dependency'
  | 'server-error'
  | 'submit-success'
  | 'step-next'
  | 'step-shown'
  | 'step-back'
  | 'otp-sent'
  | 'otp-required'
  | 'otp-format'
  | 'otp-wrong'
  | 'otp-resend'
  | 'otp-success'
  | 'focus-first-invalid'
  | 'error-a11y'
  | 'reset'
  | 'component-state'
  | 'component-action'
  | 'link-target'
  | 'audit-a11y'
  | 'audit-seo'
  | 'audit-links'
  | 'audit-images'
  | 'audit-console'
  | 'audit-performance'
  | 'audit-responsive';

/** One page action of a check (component actions, actions replayed from the agent). */
export interface CheckAction {
  action: 'click' | 'press' | 'fill' | 'select' | 'check';
  /** Name of the control / field, for people. */
  target: string;
  locator: Locator | null;
  /** Text to fill, option to select, key to press. */
  value: string | null;
}

export interface Check {
  /** Stable id within the contract: CHK-001 ... */
  id: string;
  kind: CheckKind;
  title: string;
  /** Field key (form checks), or null. */
  field: string | null;
  /** 0-based step for multi-step forms, or null. */
  step: number | null;
  /** Value to enter (invalid value, OTP code, ...): from the test case's data or from discovery. */
  input: { value: string; source: 'test-data' | 'evidence'; relative: string | null } | null;
  /** Component name or kind (page checks), or null. */
  component: string | null;
  actions: CheckAction[];
  expected: Expectation[];
  /** True when every expectation is verified. A test case is "automated" only through verified checks. */
  verified: boolean;
  /** Who created the check: the evidence catalogue, a test case's own data, or the agent's run. */
  origin: 'catalogue' | 'test-case' | 'agent';
}

export type TcContractStatus = 'automated' | 'manual' | 'unverified';
export type MappingSource = 'rule' | 'llm' | 'review';

export interface TcMapping {
  tcId: string;
  title: string | null;
  refs: string[];
  status: TcContractStatus;
  checks: string[];
  reason: string | null;
  source: MappingSource;
  confidence: 'high' | 'medium' | 'low';
  /** The test case's own data, parsed ("Email: asha@" → { Email: "asha@" }). */
  testData: Record<string, string>;
  /** The message the sheet expects, compared with the page. */
  expectedText: { sheet: string; page: string | null; match: 'exact' | 'differs' | 'not-found' } | null;
  /** What the LLM proposed, when it was asked (kept for the reviewer). */
  llm: { status: TcContractStatus; checks: string[]; reason: string } | null;
  /** The agent's result for this TC, if it ran (M4). */
  agent: { status: string; reason: string } | null;
}

export interface AcMapping {
  acId: string;
  text: string;
  status: TcContractStatus;
  /** Test cases that cite this criterion. */
  tcs: string[];
  checks: string[];
  reason: string | null;
  source: MappingSource;
}

export type ReviewKind =
  | 'message-mismatch'
  | 'options-mismatch'
  | 'not-observed'
  | 'needs-mapping'
  | 'llm-disagrees'
  | 'agent-disagrees'
  | 'agent-steps'
  | 'brd-field-not-found'
  | 'page-field-not-in-brd'
  | 'bugs-on';

export interface ReviewItem {
  kind: ReviewKind;
  /** TC id, AC id, check id or field key. */
  ref: string;
  text: string;
}

export interface ContractField {
  key: string;
  label: string;
  /** The field's name in the BRD ("Email ID"), when matched. */
  brdName: string | null;
  kind: string;
  required: boolean;
  step: number | null;
  locator: Locator | null;
  options: { value: string; label: string }[] | null;
  constraints: { pattern: string | null; minLength: number | null; maxLength: number | null; min: string | null; max: string | null };
  initial: { visible: boolean; enabled: boolean };
  conditional: { controller: string; effect: string; when: string } | null;
  /** A value the page accepted during discovery. */
  validValue: string | null;
  special: 'captcha' | 'otp' | null;
}

export interface ContractForm {
  name: string;
  locator: Locator | null;
  multiStep: boolean;
  steps: { index: number; title: string; locator: Locator | null; next: Locator | null; back: Locator | null }[];
  submit: { name: string; locator: Locator | null } | null;
  errorDisplay: { ariaInvalid: boolean; describedBy: boolean; wrapperErrorClass: string | null; messageClass: string | null; alert: Locator | null };
  fields: ContractField[];
  success: { kind: string; path: string | null; heading: string | null; texts: string[]; region: Locator | null } | null;
  otp: {
    field: { key: string; locator: Locator | null };
    verify: Locator | null;
    resend: Locator | null;
    cooldownSeconds: number | null;
    successKind: string | null;
  } | null;
}

export interface ContractComponent {
  kind: string;
  name: string | null;
  locator: Locator | null;
  controls: { name: string; role: string | null; locator: Locator | null; disabled: boolean; pressed: string | null; href: string | null }[];
}

export interface Contract {
  schemaVersion: 1;
  itemId: string;
  ticket: string | null;
  title: string | null;
  kind: ItemKind;
  theme: Theme;
  page: { path: string; url: string; title: string; h1: string | null };
  generatedAt: string;
  sources: {
    ingest: { file: string; contentHash: string };
    evidence: { file: string; sha256: string; generatedAt: string; bugsOn: string[] | null };
    agent: { file: string; sha256: string; mode: string } | null;
  };
  mapping: { mode: 'llm' | 'rules'; model: string | null; note: string | null; llmCalls: number; cachedCalls: number };
  status: 'draft' | 'approved';
  /** Set by `contract approve`. `hash` covers everything but status and approval: an edit voids it. */
  approval: { at: string; by: string; hash: string } | null;
  form: ContractForm | null;
  components: ContractComponent[];
  checks: Check[];
  testCases: TcMapping[];
  acceptanceCriteria: AcMapping[];
  review: ReviewItem[];
  summary: {
    testCases: number;
    automated: number;
    manual: number;
    unverified: number;
    checks: number;
    verifiedChecks: number;
    reviewItems: number;
  };
  warnings: string[];
}
