/**
 * The generated data file (spec §5.4): `workspace/generated/data/<id>.<theme>.data.json`.
 * Rule 1: the spec files hold logic only. Every selector, value and message the generic suites use is here,
 * copied from an approved contract (which took them from discovery evidence).
 */
import type { Locator } from '../discovery/locators.js';
import type { CheckAction, CheckKind, Expectation } from '../contract/types.js';

/** A value to enter: fixed, relative to the day the test runs (dates), or read from the environment (OTP). */
export type FillValue = { value: string } | { relative: string } | { env: string; fallback: string };

export interface SuiteField {
  key: string;
  label: string;
  kind: string;
  required: boolean;
  step: number | null;
  locator: Locator | null;
  options: { value: string; label: string }[] | null;
  conditional: { controller: string; effect: string; when: string } | null;
  /** A value the page accepted during discovery; null when there is none. */
  fill: FillValue | null;
  special: 'captcha' | 'otp' | null;
}

export interface SuiteForm {
  locator: Locator | null;
  multiStep: boolean;
  /** Step buttons are located inside their step (`steps[i].locator`). */
  steps: { index: number; title: string; locator: Locator | null; next: Locator | null; back: Locator | null }[];
  submit: { name: string; locator: Locator | null } | null;
  errorDisplay: { ariaInvalid: boolean; describedBy: boolean; alert: Locator | null };
  fields: SuiteField[];
  success: { kind: string; path: string | null; heading: string | null; region: Locator | null } | null;
  otp: { field: SuiteField; verify: Locator | null; resend: Locator | null; cooldownSeconds: number | null } | null;
}

export interface SuiteComponent {
  kind: string;
  name: string | null;
  locator: Locator | null;
  controls: { name: string; role: string | null; locator: Locator | null }[];
}

/** A text expectation can also be relative to the run day ("the current month"). */
export type SuiteExpectation = Expectation & { relative?: 'current-month' };

export interface SuiteTest {
  /** The contract's check id: CHK-004. */
  id: string;
  kind: CheckKind;
  title: string;
  /** Test cases (and acceptance criteria) this check verifies: traceability. */
  tcs: string[];
  field: string | null;
  step: number | null;
  input: FillValue | null;
  actions: CheckAction[];
  /** Verified expectations only. */
  expected: SuiteExpectation[];
  /** Extra time the check needs (OTP resend cooldown), in ms. */
  timeoutMs: number | null;
}

export interface TraceRow {
  tcId: string;
  title: string | null;
  status: 'automated' | 'manual' | 'unverified';
  checks: string[];
  reason: string | null;
}

export interface SuiteData {
  schemaVersion: 1;
  itemId: string;
  ticket: string | null;
  title: string | null;
  kind: 'form' | 'page';
  theme: string;
  /** Path (and query) of the page under test, relative to BASE_URL. */
  page: { path: string; title: string; h1: string | null };
  contract: { file: string; hash: string; approvedBy: string; approvedAt: string };
  generatedAt: string;
  form: SuiteForm | null;
  components: SuiteComponent[];
  audits: { performanceBudgetMs: number; widths: number[] };
  tests: SuiteTest[];
  /** Checks of the contract that are not run (not verified on the page), with the reason. */
  notRun: { id: string; title: string; tcs: string[]; reason: string }[];
  traceability: TraceRow[];
}
