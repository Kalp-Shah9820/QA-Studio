/**
 * Output of the Discover step: evidence.<theme>.json. Everything here was observed in the browser
 * through Playwright MCP in one session. Messages are copied from the page, never written by hand.
 */
import type { ItemKind } from '../ingest/types.js';
import type { Locator } from './locators.js';
import type { InvalidRule } from './values.js';

export type Theme = 'classic' | 'modern';
export const THEMES: readonly Theme[] = ['classic', 'modern'];

/** A text seen on the page, with where it was seen. */
export interface ObservedText {
  text: string;
  /** Discovery phase that produced it, e.g. "required", "invalid:pattern", "server", "otp:wrong". */
  phase: string;
  screenshot: string | null;
}

export interface Screenshot {
  file: string;
  label: string;
  phase: string;
  fullPage: boolean;
}

export interface Located {
  locators: Locator[];
  best: Locator | null;
}

export interface ButtonEvidence extends Located {
  name: string;
  type: string;
  disabled: boolean;
  visible: boolean;
  step: number | null;
  /** For buttons inside a step: locators relative to the step's locator (e.g. the "Next" of step 2). */
  withinStep: Located | null;
}

export interface InvalidProbeResult {
  rule: InvalidRule;
  value: string;
  /** Error text shown for the field, or null when the page accepted the value. */
  message: ObservedText | null;
  /** For maxLength: how many characters the field kept. */
  acceptedLength?: number;
  outcome: 'error' | 'accepted' | 'truncated' | 'not-tested';
  note?: string;
}

export interface FieldEvidence extends Located {
  /** Field name without a "./" prefix (e.g. "email"); falls back to the id. */
  key: string;
  /** The name attribute exactly as in the page (e.g. "./email"), or null. */
  name: string | null;
  label: string;
  kind: 'text' | 'email' | 'tel' | 'url' | 'number' | 'date' | 'textarea' | 'select' | 'checkbox' | 'radio' | 'other';
  inputType: string;
  role: string | null;
  /** 0-based step for multi-step forms, else null. */
  step: number | null;
  required: boolean;
  /** How `required` was established. */
  requiredSource: 'attribute' | 'observed' | 'attribute+observed' | 'none';
  constraints: {
    pattern: string | null;
    minLength: number | null;
    maxLength: number | null;
    min: string | null;
    max: string | null;
    inputMode: string | null;
    autocomplete: string | null;
    placeholder: string | null;
  };
  options: { value: string; label: string; locators?: Locator[]; best?: Locator | null }[] | null;
  hint: string | null;
  initial: { visible: boolean; enabled: boolean };
  /** Set when the field is shown/enabled by another field (see dependencies). */
  conditional: { controller: string; effect: string; when: string } | null;
  /** data-* message attributes found on the control. Not proof that the text is shown. */
  messageAttributes: Record<string, string>;
  messages: {
    required: ObservedText | null;
    invalid: InvalidProbeResult[];
    /** Errors returned by the server after a full submit (e.g. a wrong captcha). */
    server: (ObservedText & { value: string })[];
  };
  validValue: { value: string; source: string; fits: boolean } | null;
  idHashed: boolean;
  special: 'captcha' | 'otp' | null;
}

export interface DependencyEffect {
  field: string;
  change: 'shown' | 'hidden' | 'enabled' | 'disabled' | 'options';
  before: { visible: boolean; enabled: boolean; optionCount: number | null };
  after: { visible: boolean; enabled: boolean; optionCount: number | null };
  options?: { value: string; label: string }[];
  ms: number;
}

export interface Dependency {
  controller: string;
  action: { kind: 'select' | 'check' | 'radio'; value: string };
  /** Attribute on the controller that names the dependent element, if any (e.g. aria-controls). */
  declaredBy: string | null;
  effects: DependencyEffect[];
  /** For checkboxes: whether unchecking undid the effects. */
  reverts: boolean | null;
}

export interface RegionEvidence extends Located {
  heading: { text: string; level: number | null; locators: Locator[]; best: Locator | null } | null;
  /** Visible texts in the region (outside forms), in order. */
  texts: { text: string; locators: Locator[]; best: Locator | null }[];
}

export interface SuccessEvidence {
  kind: 'redirect' | 'inline' | 'otp' | 'error' | 'none';
  ms: number;
  url: string;
  path: string;
  title: string | null;
  h1: string | null;
  region: RegionEvidence | null;
  /** Errors shown instead of success, if any. */
  errors: { field: string; text: string }[];
  alerts: string[];
  screenshot: string | null;
}

export interface OtpEvidence {
  panel: RegionEvidence;
  form: Located & { name: string };
  field: FieldEvidence;
  verify: ButtonEvidence | null;
  sentMessage: ObservedText | null;
  resend: {
    button: ButtonEvidence | null;
    initiallyDisabled: boolean | null;
    initialLabel: string | null;
    /** Highest countdown seen on the Resend button (read right after a resend when probed). */
    cooldownSeconds: number | null;
    probed: boolean;
    enabledAfterMs: number | null;
    message: ObservedText | null;
    labelAfterResend: string | null;
    note?: string;
  };
  probes: {
    required: ObservedText | null;
    invalidFormat: { value: string; message: ObservedText | null } | null;
    wrongCode: { value: string; message: ObservedText | null; alerts: string[] } | null;
    correctCode: { source: 'env OTP' | 'default 000000'; accepted: boolean } | null;
  };
  success: SuccessEvidence | null;
}

export interface StepEvidence extends Located {
  index: number;
  title: string;
  fields: string[];
  next: ButtonEvidence | null;
  back: ButtonEvidence | null;
  /** Whether the next step appeared after a valid fill and Next. */
  advanced: boolean | null;
}

export interface FormEvidence extends Located {
  name: string;
  id: string | null;
  multiStep: boolean;
  steps: StepEvidence[];
  fields: FieldEvidence[];
  submit: ButtonEvidence | null;
  buttons: ButtonEvidence[];
  errorDisplay: {
    ariaInvalid: boolean;
    describedBy: boolean;
    /** Class added to the field wrapper while it shows an error. */
    wrapperErrorClass: string | null;
    /** Class of the element that holds the message. */
    messageClass: string | null;
    alert: (Located & { messages: ObservedText[] }) | null;
  };
  dependencies: Dependency[];
  success: SuccessEvidence | null;
  otp: OtpEvidence | null;
  /** Form state after going back from the success page and after reloading the form page. */
  reset: { method: 'back' | 'reload'; url: string; formFound: boolean; filledAfter: string[] }[];
}

export interface LinkEvidence {
  text: string;
  href: string;
  url: string;
  internal: boolean;
  landmark: string | null;
  count: number;
  status: number | null;
  ok: boolean | null;
  hashTargetFound: boolean | null;
  note?: string;
}

export interface ImageEvidence {
  src: string;
  alt: string | null;
  decorative: boolean;
  width: string | null;
  height: string | null;
  loading: string | null;
  landmark: string | null;
  status: number | null;
  loaded: boolean;
  note?: string;
}

export interface MediaEvidence extends Located {
  tag: string;
  src: string | null;
  sources: { src: string; type: string | null }[];
  poster: string | null;
  attributes: Record<string, boolean | string | null>;
  state: Record<string, boolean | number | null>;
  tracks: { kind: string | null; src: string; srclang: string | null; label: string | null; default: boolean; mode: string | null }[];
}

export interface ComponentControl extends Located {
  tag: string;
  role: string | null;
  name: string;
  visible: boolean;
  disabled: boolean;
  href: string | null;
  aria: Record<string, string | null>;
  options: { value: string; label: string }[] | null;
}

export interface ComponentEvidence extends Located {
  kind: string;
  name: string | null;
  heading: string | null;
  sectionHeading: string | null;
  role: string | null;
  roleDescription: string | null;
  describedBy: string | null;
  focusable: boolean;
  controls: ComponentControl[];
  liveRegions: { role: string | null; ariaLive: string | null; text: string; locators: Locator[]; best: Locator | null }[];
  counts: Record<string, number>;
  slides: { name: string | null; visible: boolean }[];
  tables: { caption: string; visible: boolean; columns: string[] }[];
  screenshot: string | null;
}

export interface PageEvidence {
  url: string;
  title: string;
  lang: string | null;
  meta: {
    description: string | null;
    viewport: string | null;
    robots: string | null;
    charset: string | null;
    canonical: string | null;
    favicon: string | null;
    social: Record<string, string | null>;
  };
  headings: { level: number; text: string; visible: boolean; landmark: string | null }[];
  landmarks: { role: string; name: string | null }[];
  skipLink: { text: string; href: string; targetFound: boolean; first: boolean } | null;
  links: LinkEvidence[];
  images: ImageEvidence[];
  media: MediaEvidence[];
  console: { level: string; text: string }[];
  failedRequests: { method: string; url: string; status: number | null }[];
  performance: { domContentLoadedMs: number; loadMs: number; transferKb: number; resources: number } | null;
  responsive: { width: number; height: number; screenshot: string | null; horizontalScroll: boolean }[];
}

export interface Evidence {
  schemaVersion: 1;
  itemId: string;
  kind: ItemKind;
  theme: Theme;
  baseUrl: string;
  path: string;
  url: string;
  generatedAt: string;
  durationMs: number;
  mode: 'deterministic';
  tool: {
    mcp: { package: '@playwright/mcp'; version: string };
    browser: 'chromium';
    headless: boolean;
    viewport: { width: number; height: number };
  };
  site: { bugsOn: string[] | null };
  page: PageEvidence;
  form: FormEvidence | null;
  components: ComponentEvidence[];
  screenshots: Screenshot[];
  session: {
    dir: string;
    calls: number;
    failedCalls: number;
    callLog: string;
    mcpLog: string | null;
    traces: string[];
    snapshots: string[];
  };
  warnings: string[];
}
