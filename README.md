# QA Studio

**From a BRD and a test-case sheet to a tested web page, driven from a web UI.**

QA teams get a requirements document (BRD, `.docx`) and a test-case sheet (`.xlsx`) for every new page or form.
Turning those into automated browser tests is slow, manual work: read the BRD, open the page, find selectors,
trigger every validation error to record its exact text, write Playwright code, then report which test cases
passed, failed or still need a person.

QA Studio automates that pipeline from one UI:

```
Upload BRD + sheet → Ingest → AI agent explores the page (Playwright MCP) → Contract (human review)
     → Generate Playwright tests → Run in real browsers → Per-test-case traceability report
```

- **Exploration** uses Playwright MCP (`@playwright/mcp`), driven by deterministic code
  plus a **local LLM in LM Studio** (free, offline, private) for small, focused jobs.
- **Regression** uses plain generated Playwright specs: fast, repeatable, no LLM needed, CI-friendly.
- Every test case ends as **Pass, Fail, Not run, Manual or Unverified, with a reason**. None silently disappears.

Everything targets a **fictional demo website** that ships in this repo. There is no real company data anywhere.

## Status

| # | Milestone | State |
| --- | --- | --- |
| M1 | Monorepo skeleton + demo site (two themes, forms, mock OTP, bug switches) | ✅ Done |
| M2 | Samples generator + ingest parsers + unit tests | ✅ Done |
| M3 | MCP client + deterministic discovery | ✅ Done |
| M4 | LM Studio client + agent loop with guardrails | ✅ Done |
| M5 | Contract builder + schema + LLM/rule mapping | ✅ Done |
| M6 | Codegen, generic suites, audits, reporter, coverage gate | ✅ Done |
| M7 | API server + SQLite + job queue + live streams | ✅ Done |
| M8 | React UI (live agent view, contract review, run console, reports) | ✅ Implemented |
| M9 | Polish, seed data, CI | ⏳ Next |

## Quick start

Use **Node 22.12+** and npm 10. The web build also supports Node 20.19+ on the Node 20 line.

```powershell
npm install
npx playwright install chromium
npm run mcp:browser
npm run dev
```

Optional: `copy .env.example .env` (PowerShell) to change the port or other settings.

Open [QA Studio](http://127.0.0.1:5173) once the terminal prints the API address.
This single command starts Vite, the [local API](http://127.0.0.1:4001/api/health) and
[Nimbus](http://localhost:4000). Stop them with Ctrl+C. To run just the API and Nimbus use
`npm run start:api`. Use `npm run dev:web` if you already started the API separately.
See [the M8 guide](apps/web/README.md) for the browser walkthrough and settings.
See [the M7 walkthrough and endpoint reference](apps/api/README.md) to try the pipeline in PowerShell.
For the demo site alone with auto-restart, use `npm run dev:site`.

### Check the installation

Run these from the repository root. The browser checks use their own Nimbus processes and do not need the API running.

| Command | Checks |
| --- | --- |
| `npm run validate` | TypeScript, engine and web unit tests, queue and HTTP tests with a fresh SQLite database |
| `npm run evaluate:m7` | Isolated real-browser API pipeline, including a deliberate failure and restart |
| `npm run build` | Build the web UI, Monaco workers, fonts and samples into apps/web/dist |
| `npm run evaluate:m8` | Build, then drive the UI through discovery, review, a clean run, a broken run, exports and history in Chromium |
| `npm run validate:full` | All of the above plus the demo-site smoke tests on port 4100 for both themes |

The evaluation exits successfully only if the clean suite passes and the deliberately broken site fails as expected.
It uses a scripted model for a guardrail test. LM Studio is optional. First installation needs network access for npm,
Prisma engines and both Playwright browser builds. Generated reports stay under `workspace/evaluations/`.

## The demo site: Nimbus Home Services

A fictional rooftop-solar and home-repair company, in [apps/demo-site](apps/demo-site). It is the system under test.

| Page | What it exercises |
| --- | --- |
| `/contact` | Classic form: required and invalid errors, success is a **redirect** to `/thank-you` |
| `/service-enquiry` | Radio group; **state → city** dependent select (city disabled until a state is chosen); **conditional** referral code; number range; text captcha; consent; **OTP step** (verify, wrong code, resend with 30 s cooldown); **inline** success message |
| `/booking` | **3-step** form: per-step validation, Back keeps values, review step, inline confirmation |
| `/events` | Carousel (prev/next, dots, pause), month calendar, category filter |
| `/video-banner` and `/` | Video banner: play/pause, mute, captions, keyboard shortcuts (K or Space, M, C) |
| `/about`, `/privacy`, `/terms`, 404 | Plain pages for link, SEO and accessibility checks |

### Two themes, same content, different markup

The same site is rendered two ways. This recreates the common situation where one page exists on two
platforms (for example a component CMS and a document-based site) and needs a separate test contract for each.

| | `classic` (component-CMS style) | `modern` (blocks style) |
| --- | --- | --- |
| Field names | `./email` | `email` |
| Field ids | generated, e.g. `form-text-2634404922` | readable, e.g. `enquiry-email` |
| Classes | `cmp-form-text`, `cmp-form-field--error` | `field-wrapper`, `field-invalid` |
| Error message attrs | `data-cmp-required-message` | `data-required-msg` |
| Video buttons | visible text | icons with `aria-label` |
| Event filter | toggle buttons (`aria-pressed`) | a `<select>` |

Switch with `?theme=modern` or `?theme=classic` (remembered in a cookie), or use the footer links.
In both themes an invalid field gets `aria-invalid="true"` and `aria-describedby` pointing at its error message.

### Mock OTP and captcha

- `DEMO_MODE=1` (the default): the OTP is always **`000000`** and the captcha is fixed, so tests can repeat.
- A wrong OTP returns *"The code you entered is incorrect. Please try again."*
- Requesting a new code within **30 s** returns HTTP 429 with the seconds left. The UI shows a countdown.
- `npm run start:site:live` runs with `DEMO_MODE=0`: a random OTP is printed in the server console and the captcha is random.

### Bug switches: `/__bugs`

Turn real defects on so generated tests fail for real reasons. Switches live in memory, so restarting the site
turns them all off.

| Switch | Effect |
| --- | --- |
| `wrong-error-text` | The invalid-email message is misspelled on every form |
| `email-not-required` | Email stops being required, in the browser and on the server |
| `city-never-enables` | City stays disabled after a state is chosen |
| `otp-accepts-anything` | Any OTP verifies |
| `broken-footer-link` | Footer "Privacy policy" link returns 404 |
| `image-without-alt` | The home page image loses its `alt` |
| `console-error-on-events` | The Events page logs a console error |
| `slow-api` | Every page and API response is delayed (3.5 s by default), so performance budgets fail |
| `missing-meta-description` | Pages are served without a meta description |

Scriptable too: `GET /__bugs/api`, `PUT /__bugs/api` with `{"city-never-enables": true}`, `POST /__bugs/api/reset`.

### Site API (mock backend)

```
POST /api/contact                 → { ok, redirect } or 400 { errors: { field: message } }
GET  /api/locations/:state/cities
POST /api/enquiry                 → { ok, enquiryId, maskedMobile }
POST /api/otp/send   { enquiryId } → 200, or 429 { retryAfter }
POST /api/otp/verify { enquiryId, otp }
POST /api/booking
GET  /api/events
GET  /__health
```

## Samples: five BRDs and test-case sheets

[samples/](samples) holds five work items for the demo site, each a BRD (`.brd.docx`) plus a test-case sheet
(`.testcases.xlsx`). They are generated by code in [packages/engine/samples](packages/engine/samples), so
they are reproducible byte for byte, and they are deliberately varied the way real documents are:

| Item | Page | Kind | TCs | What makes it interesting |
| --- | --- | --- | --- | --- |
| `NHS-001_contact-us` | `/contact` | form | 20 | Requirements as a table, AC as a list, redirect success |
| `NHS-002_service-enquiry` | `/service-enquiry` | form | 28 | Requirements as a list, 13 fields incl. conditional ones, AC as a Given/When/Then table, Data Events sheet, OTP |
| `NHS-003_booking-multistep` | `/booking` | form | 20 | 3-step form, 12 fields, a rule the site does not implement |
| `NHS-004_events-page` | `/events` | page | 18 | Component behaviour instead of fields, AC as a text table; the sheet uses **different column names** and a header on row 1 |
| `NHS-005_video-banner` | `/video-banner` | page | 16 | Media component, keyboard shortcuts, captions, AC as a text table |

Some BRD messages **intentionally differ** from what the site shows (for example the BRD says
*"valid email ID."*). Later milestones must catch that by reading the live page, not trust the BRD. Every
sheet also contains test cases a browser cannot check (CRM entry, SMS, Figma, CMS), which must end as
`manual`, not disappear.

## Ingest: documents → `ingest.json`

```powershell
npm run ingest:samples                     # all five → workspace/items/<id>/ingest.json
npm run ingest -- my.brd.docx my.testcases.xlsx --id NHS-123_my-page
```

The parsers are built for messy input: section headings found by keyword, requirements as tables, lists or
paragraphs (`FR-1`, `fr_01`, `FR 1:` all become `FR-01`), field tables found by their headers wherever they
are, header rows searched below title blocks, merged cells filled, `Module:` label rows, missing or
duplicate TC IDs renamed with a warning, steps split from `1. … 2. …` text.

Each `ingest.json` holds: page path and URL, page kind (`form` or `page`), requirements, acceptance
criteria (split into Given/When/Then), field specs with their BRD messages, components, links, scope, test
cases with their requirement refs, data events, regression URLs, warnings, and source file hashes. It has no
timestamps, is validated against a JSON Schema, and ingesting the same files twice gives identical bytes.

## Discover: the live page → `evidence.<theme>.json`

```powershell
npm run mcp:browser                        # once: Chromium for the Playwright build inside @playwright/mcp
npm run discover:samples                   # all five items, both themes (about 8 minutes)
npm run discover -- NHS-002 --theme modern --headed
npm run evidence:check                     # schema, screenshots on disk, must-have findings
```

Discovery is **deterministic and needs no LLM**. The engine starts the
Playwright MCP server (`@playwright/mcp`, pinned) over stdio
with `@modelcontextprotocol/sdk`: one session per item and theme, closed at the end. Every step is an MCP tool call
(`browser_navigate`, `browser_click`, `browser_type`, `browser_select_option`, `browser_evaluate`,
`browser_take_screenshot`, ...). A small in-page helper ([inpage.js](packages/engine/src/discovery/inpage.js)),
run through `browser_evaluate`, reads fields, error states and regions. It marks the elements it reports with
`data-qa-ref` so later calls can target them; those refs are never offered as locators.

**Form items**, step by step (multi-step forms are walked one step at a time with their Next button):

1. Inventory: name, type, label, required, pattern, min/max length, min/max, options, visibility, hints,
   `data-*` message attributes, and ranked locators for every field.
2. Required errors: submit empty, read each field's message through `aria-describedby` (fallback: the error-class
   element) and the form alert. The error class added to the field wrapper is recorded.
3. Dependencies: change each dropdown, checkbox and radio group, and diff the other fields: e.g.
   *state → city enabled (options loaded)*, *referral checkbox → referral code shown (and hidden again)*.
   Revealed fields get their own required check.
4. Invalid values, one rule at a time (pattern, type, min length, number/date range), plus a max-length check.
5. Valid fill, then server-only checks (a wrong captcha), then a real submit. The result is classified as
   **redirect**, **inline** message, or an **OTP** step.
6. OTP probe: code sent message; empty, wrong format and wrong code (`123456`) errors; wait for the resend cooldown and
   press Resend (skip with `--no-resend-wait`); then the right code from env `OTP` (default `000000`) and the
   success message.
7. Reset: back from the success page and a reload; which fields kept a value.

When a validation press uses the real submit button (single-step forms, last step), discovery checks that it did
not really post the form. If it did (a redirect, a verification step, or a success panel with no field errors),
probing stops with a warning and that outcome is recorded as the submit result. Discovery also stops with a warning
and keeps what it found so far when the form disappears from the page, when a step does not advance, or when a
browser action fails. A disabled button is not pressed; the run notes it instead. Fields and buttons outside
every step container (a shared consent box, a Submit button below the steps) belong to the last step.

**Page items** (and every form page): title, meta, headings, landmarks, skip link; every link (internal ones
requested over HTTP, `#anchors` checked); images (alt, size, status; external ones are not requested); video/audio (attributes, state, tracks);
console errors and failed requests; components (carousel, calendar, filter, list, video banner) with their
controls, live regions and an element screenshot; and a phone-width screenshot with a horizontal-scroll check.

Output, per item:

```
workspace/items/<id>/
  evidence.classic.json        evidence.modern.json      (ajv-validated against evidence.schema.json)
  discovery/<theme>/
    screenshots/*.png           full page and element screenshots, referenced from the evidence
    snapshots/*.yml             accessibility snapshots
    calls.json                  every MCP call: tool, arguments, time, result (shortened)
    session-*/session.md        the MCP server's own session log
    traces/*.trace              Playwright trace of the session
```

Every message in the evidence was read from the page, with the phase and screenshot where it was seen. As a
consistency check, every reported message and locator name must appear verbatim in the session's MCP results,
or it becomes a warning. This catches text the engine altered after reading it. It does not prove the text is
the right one, because the in-page helper's own results are part of those MCP results. The strict "no invented
facts" check applies to LLM answers (see Agent below). Locators are ranked `getByRole` > `getByLabel` > `[name]` > `data-*` > CSS. Hashed ids
(`form-text-2634404922`), state classes and positional selectors are rejected. Buttons that repeat in every step
(Next, Back) also get a locator scoped to their step.

If `http://localhost:4000` is not answering, `discover` starts the demo site for the run and stops it afterwards.
Options: `--theme classic|modern|both`, `--base-url <url>`, `--headed` (watch the browser),
`--no-resend-wait`, `--verbose` (print every MCP call). If bug switches are on, the evidence gets a warning.

## Agent: one test case at a time with a local LLM → `agent.<theme>.json`

```powershell
npm run llm:health                                # is LM Studio up, which model will be used
npm run agent -- NHS-001 --tc TC_004 --headed     # one test case, watch the browser
npm run agent -- NHS-001 --auto                   # every test case of the item
npm run agent -- NHS-001 --auto --no-llm          # force no-LLM mode
npm run test:agent-e2e                            # real MCP + browser + demo site, scripted fake model
```

**LM Studio setup:** install LM Studio, download an instruct model with tool support (for example
*Qwen2.5-7B-Instruct*, Q4_K_M), load it, and start the local server (Developer tab, port 1234). Settings come
from `.env` (see `.env.example`): `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`, `LLM_TEMPERATURE` (default 0),
`LLM_TIMEOUT_MS`, `LLM_CACHE`. If the configured model is not loaded, `llm:health` names the stand-in it will use.

Each test case is routed first, without the model:

- **Manual**: needs something the browser can't reach (a design file, the CMS, a mailbox, a CRM, a real device or
  screen reader) or a person's judgement (brand guidelines, a storyboard, captions against the voice-over). Status
  `manual` with the reason.
- **Audit**: covered by the generic audits of M6 (accessibility scan, SEO/meta, performance, broken links,
  analytics). Status `unverified` with the reason, until then.
- **Agent**: everything else. With `--tc`, the named test cases always go to the agent.

For each agent test case the engine opens the page in a Playwright MCP session, takes a snapshot and gives the
model the test case, the discovery evidence for the item (fields, steps, useful values such as the OTP) and the
trimmed snapshot. The model then works through MCP tool calls and ends with a structured answer
`{tcId, status, observed, selectorsUsed, screenshot, reason}`.

Guardrails (all required, none optional):

- **Tool allowlist**: `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_fill_form`,
  `browser_select_option`, `browser_press_key`, `browser_wait_for`, `browser_console_messages`,
  `browser_take_screenshot`. Arguments are checked with ajv against pruned schemas. Navigation must stay on the site's
  origin, which the browser also enforces. Waits are capped at 5 s. A blocked call is fed back to the model as an error.
  `browser_navigate_back` is added only for a test case whose steps press the browser Back button.
- **Step guard**: a step such as *"Leave the consent checkbox unticked"* or *"Leave Full name empty"* protects that
  field. The prompt states it, and any call that would change the field (or click its label) is blocked before it
  reaches the browser. A small model otherwise tends to fill in everything and report a false fail.
- **Snapshot trimming**: only the form (or the `main` landmark) subtree, with a length cap. Action results are shown
  as the page diff, not the full page, and older tool results in the history are shortened.
- **Step limit and timeout**: 15 tool calls and 180 s per test case by default (`--max-steps`, `--timeout`).
  Either one ends as `unverified`, never `pass`.
- **Structured answer**: requested with `response_format: json_schema` and validated with ajv, with one retry on
  invalid JSON. If it is still invalid, the result is `unverified`.
- **No invented facts**: every observed message and selector must appear in this session's MCP results (what the
  model was actually shown). If any does not, the answer is rejected and the test case becomes `unverified`, with the
  quoted text in the reason. A `pass` with nothing observed is rejected too. Matching ignores only snapshot syntax
  (quotes, `[ref=…]`, the `:` before an element's text); every word and state marker must be there.
- **Verdict held against the test case** (deterministic, only ever lowers trust): if the agent made fewer page actions
  than the steps ask for (click, enter, submit, Back, refresh, ...), or said `pass` while a message the expected
  result quotes never appeared, or said `fail` although that message did appear, the result is `unverified` with the
  reason. After typing, the model is shown the field as the page holds it (value, selected option), so it can quote it.
- **Cache**: model answers are cached in `workspace/llm-cache`, keyed by a hash of the model, prompt and inputs.
  Temperature is 0.
- **No-LLM mode**: if LM Studio is off (or `--no-llm`), no browser is opened and the run still finishes. Agent test
  cases become `unverified` with source `no-llm` and the reason; routed ones keep their `manual`/`unverified`
  result. The run exits 0.

Output, per item:

```
workspace/items/<id>/
  agent.<theme>.json            (ajv-validated against agent.schema.json; checked by evidence:check)
  agent/<theme>/
    screenshots/<tc>-step-N.png  after each browser action, and <tc>-final.png
    transcripts/<tc>.json        the full conversation with the model, tool calls and results
    calls.json                   every MCP call
    page-*.yml                   snapshots written by the MCP server after actions
    session-*/session.md         the MCP server's own session log
    traces/*.trace               Playwright trace of the session
```

Each result has the status, reason, source (`agent`, `rule` or `no-llm`), what was observed, the selectors used,
the steps with timings and token counts. A `pass` is only allowed from the agent, with observed text and passed checks;
the schema rejects anything else. Options: `--theme classic|modern|both`, `--base-url`, `--headed`,
`--max-steps`, `--timeout <seconds>`, `--verbose`. If the site is not answering and the model is up, the demo site is
started for the run.

Tried with Qwen2.5-7B-Instruct (Q4_K_M, context 16384) on NHS-001. `npm run test:agent-e2e` checks the same
loop without LM Studio: a scripted OpenAI-compatible fake model drives the real MCP server, browser and demo site,
including a rejected invented answer and a blocked step-guard call.

## Contract: evidence + test cases → `contract.<theme>.json`

```powershell
npm run contract:samples                          # build every item, both themes (rules + LM Studio if it is up)
npm run contract -- build NHS-001 --no-llm        # one item, rules only
npm run contract -- show NHS-001                  # checks, test-case mapping, review items (classic)
npm run contract -- approve NHS-001 --by "QA lead"   # approve both themes
npm run contract:check                            # validate every contract against today's evidence
```

The contract is the reviewed plan the generated suite follows. It is built from `ingest.json`,
`evidence.<theme>.json` and, when present, `agent.<theme>.json`, and validated with ajv against
`contract.schema.json` plus the rules a schema cannot express.

1. **Check catalogue, from evidence only**: page load, field presence, hidden/disabled fields, dropdown options,
   the required-error matrix (per step for multi-step forms), each invalid-value probe with the message it showed,
   max lengths, dependencies, step navigation, success, the OTP cases, error accessibility, reset after Back/reload,
   component state, and the page audits. Every expectation carries `verified` and its `source` (`evidence`,
   `agent`, `sheet`, `brd`). A check is verified only when every expectation in it was seen on the page.
2. **Each test case is mapped** to checks, or to `manual` / `unverified` with a reason. Nothing is dropped:
   every test case of the sheet appears exactly once. A test case is `automated` only through verified checks.
   When it needs something discovery did not observe (a city list for another state, the carousel after Next, focus),
   it gets a check with the expectation marked unverified, and the reason names what is missing and how to get it
   (usually: run the agent for that test case).
3. **Rules first, the model second**. Rules map test cases deterministically, which is the whole mapping when
   LM Studio is off. With LM Studio up, the model proposes a mapping per test case under `response_format:
   json_schema`, where the check ids are an enum of the real ids, so it cannot name a check that does not exist.
   Answers are validated with ajv, with one retry. A confident rule mapping is kept and any disagreement is
   listed for review; where no rule matched, the model's proposal is used, but still only through verified checks.
4. **Agent results count only when they were checked**: a `pass` from the agent with no rejected answer and no
   unseen text can verify a component action (source `agent`, listed for review).
5. **Review items** for the person approving: the sheet's text differs from the page's (the contract uses the
   page's text, never the sheet's), options differ, something was not observed, a BRD field is not on the page,
   the model disagrees, the agent failed, discovery ran with bug switches on.

**Approval**: `approve` validates the contract again and records who, when, and a sha256 hash of the content.
Any later change voids it (`contract:check` reports it), and `build` refuses to overwrite an approved contract
without `--force`: it says "kept: it is approved" and exits 0 (keeping it is not a failure). Codegen reads approved contracts only.
`approve --samples` approves every item that has a contract.

Rules-only result on the samples (classic): NHS-001 16 automated / 1 unverified / 3 manual; NHS-002 23 / 1 / 4;
NHS-003 13 / 5 / 2; NHS-004 6 / 10 / 2; NHS-005 4 / 9 / 3. Most of the unverified ones are component actions
(carousel, filter, video controls) waiting for an agent run.

## Codegen: approved contract → data file + thin spec

```powershell
npm run codegen:samples                           # every item, both themes (items not built or approved yet are skipped)
npm run codegen -- NHS-001 --theme classic        # one item (or NHS-001,NHS-002)
```

Templates only, no LLM. For each approved contract it writes into `workspace/generated/`:

- `data/<id>.<theme>.data.json`: every locator, value, option list and expected message of the suite, the
  traceability (each test case: automated / manual / unverified, its checks, its reason) and the checks that will
  not run with their reason. The OTP is `{ "env": "OTP", "fallback": "000000" }`, dates are relative to the run day.
- `tests/<id>.<theme>.spec.ts`: three lines that call `formSuite(dataFile)` or `pageSuite(dataFile)`. The spec has
  no selector, value or message in it.

Codegen refuses (exit 1) a contract that is not approved, that changed after approval, or that no longer validates.
With `--samples` it skips items with no contract or an unapproved one, but still fails on the other two:
their old generated suite would be stale.

### Coverage gate

Codegen writes `workspace/items/<id>/coverage.<theme>.json`, and `npm run suite` recomputes it before every run.
A failing gate blocks the run. It checks:

1. the data was generated from the approved contract (same hash), and the contract still validates against
   today's ingest and evidence (rediscovery can change them);
2. every test case of the sheet appears exactly once in the traceability;
3. every manual or unverified test case has a reason;
4. every automated test case is verified by at least one generated test;
5. lint: no `waitForTimeout` or `setTimeout`, no `nth-child` / `.nth()`, no colour assertion in the spec or the
   generic suites, and no positional or hashed locator in the data.

### Generic suites (`packages/engine/src/suites`)

`formSuite` runs one Playwright test per contract check: page load, field presence (label, type, required,
hidden or disabled at first), dropdown options, the required-error matrix (empty submit per step, and each
conditional field once it is shown), each invalid value and max length, dependent fields (state → city,
referral checkbox), step navigation, error accessibility, OTP success, OTP failure, OTP resend with its
cooldown, one happy-path submit, and the form after browser Back and after a reload. `pageSuite` runs the
component checks (carousel, filters, calendar, video). Both run the audits:

| Audit | Passes when |
| --- | --- |
| Accessibility | axe finds no serious or critical violation |
| SEO | the title matches discovery and the page has a non-empty meta description (the discovered one when known) |
| Links | every same-origin link answers < 400, every `#hash` target exists |
| Images | every image has alt text (or is decorative) and loads |
| Console | no console error, page error or failed response while the page loads |
| Performance | the page loads within 3000 ms |
| Responsive | no horizontal scroll at the widths of the BRD (375, 390, 768 and 1440 px on the samples) |

How the suites behave:

- An error is found through `aria-invalid` and the control's accessible description (`aria-describedby`), never colour.
- A conditional field is checked visible and enabled before it is filled. The action that reveals it (tick a
  checkbox, choose a state) is done on its step; a field outside every step container belongs to the last step.
- A submit is resolved by one race: redirect, inline success or OTP panel, or a field marked invalid.
- No hard waits: only web-first assertions and `expect.poll`.
- Each test is titled `CHK-xxx <title>` and tagged `@CHK-xxx @TC_xxx @NHS-xxx @classic`. Use `--grep @TC_004` to run one test case.

## Run: the suites → per-test-case results

```powershell
npm run suite:samples                             # every item, classic theme, Chromium
npm run suite:samples -- --theme both             # both themes
npm run suite -- NHS-002 --theme modern --headed  # one item, with a visible browser
npm run suite -- NHS-001 --grep "@TC_004"         # one test case
$env:OTP='123456'; npm run suite -- NHS-002       # another OTP (the demo site accepts only 000000)
```

The run starts the demo site if it is not running and runs the coverage gate. It then runs
`npx playwright test` with `packages/engine/playwright.config.ts` and a streaming reporter, which prints each
test as it ends. Options: `--browsers chromium,firefox,webkit` (`npx playwright install firefox` first),
`--workers 2`, `--headed`, `--grep`, `--base-url`.

Each run writes `workspace/runs/<runId>/`:

- `run.json`: what ran, and which bug switches were on;
- `events.jsonl`: a JSON line per test start / end;
- `results.json`;
- `results.csv` (a cell that starts with `=`, `+`, `-` or `@` is prefixed with `'`, so Excel shows it as text);
- `playwright-report/` (open it with `npx playwright show-report workspace/runs/<runId>/playwright-report`);
- `test-results/`: a trace and a screenshot for each failure.

The terminal and the CSV show one row per test case and browser:

| Status | Meaning |
| --- | --- |
| Pass | every check of the test case passed |
| Fail | a check failed; the reason is the first line of its error |
| Not run | a check did not run (interrupted, filtered out) |
| Manual | needs a person; the reason comes from the contract |
| Unverified | discovery did not observe what it needs; the reason says what is missing |

The run exits 1 when a test fails.

Results on the samples (Chromium):

- Clean site: 305/305 tests pass on both themes (153 classic, 152 modern). Per theme, that is 62 test cases pass,
  14 manual and 26 unverified.
- With each bug switch on (classic), the run fails where it should:

| Bug switch | Failing tests | Failing test cases |
| --- | --- | --- |
| `wrong-error-text` | 5: the invalid-email checks (NHS-001, 002, 003) | NHS-001 TC_005, NHS-002 TC_009 |
| `email-not-required` | 5: empty-submit matrix and error accessibility | NHS-001 TC_003, TC_014; NHS-002 TC_004; NHS-003 TC_013 |
| `city-never-enables` | 25: every NHS-002 check that needs a city, including OTP and submit | 17 NHS-002 test cases |
| `otp-accepts-anything` | 1: the wrong code is accepted | NHS-002 TC_019 |
| `broken-footer-link` | 5: the links audit on every page | NHS-004 TC_015 |
| `console-error-on-events` | 1: the console audit on the events page | NHS-004 TC_014 |
| `slow-api` | 5: the performance budget on every page | none (no sheet test case covers performance; the run still fails) |
| `missing-meta-description` | 5: the SEO audit on every page | NHS-001 TC_020 |
| `image-without-alt` | none: the broken image is on the home page, which no sample item covers | none |

## Scripts

All scripts run from the repo root and work in PowerShell.

| Command | What it does |
| --- | --- |
| `npm run dev:site` | Demo site with auto-restart, `DEMO_MODE=1` |
| `npm run start:site` | Demo site, `DEMO_MODE=1` |
| `npm run start:site:live` | Demo site with random OTP and captcha |
| `npm run smoke:site` | Playwright smoke tests for the demo site (both themes, every bug switch), on port 4100 |
| `npm run samples` | Re-generate the five sample BRDs and sheets in `samples/` |
| `npm run ingest:samples` | Parse every sample into `workspace/items/<id>/ingest.json` |
| `npm run ingest -- <brd> <sheet> [--id X]` | Parse one BRD + sheet pair |
| `npm run mcp:browser` | Install Chromium for the Playwright build bundled with `@playwright/mcp` (once) |
| `npm run discover:samples` | Discover every ingested item in both themes → `evidence.<theme>.json` + screenshots |
| `npm run discover -- <id> [--theme X] [--headed]` | Discover one item (`NHS-002` or the full folder name) |
| `npm run evidence:check` | Validate all evidence and agent files and list what each one found |
| `npm run llm:health` | Check LM Studio: reachable, models, the model that will be used (`--strict` exits 1 when off) |
| `npm run agent -- <id> (--tc TC_001[,TC_002] \| --auto) [--theme X] [--headed] [--no-llm]` | Run test cases with the LLM agent → `agent.<theme>.json` |
| `npm run test:agent-e2e` | Agent end to end: real MCP, browser and demo site with a scripted fake model |
| `npm run contract:samples` | Build `contract.<theme>.json` for every item, both themes (`--no-llm` for rules only) |
| `npm run contract -- build\|show\|check\|approve <id> [--theme X] [--no-llm] [--force] [--by "name"]` | Build, print, validate or approve one item's contract |
| `npm run contract:check` | Validate every contract against the current ingest and evidence (approval hash included) |
| `npm run contract -- approve --samples --by "name"` | Approve every item's contract, both themes |
| `npm run codegen:samples` | Generate data + spec for every approved item, both themes, and run the coverage gate |
| `npm run codegen -- <id>[,<id>] [--theme X]` | Generate one item |
| `npm run suite:samples` | Run every generated suite (classic, Chromium) → per-test-case table, `results.json`, `results.csv` |
| `npm run suite -- <id>[,<id>] [--theme classic\|modern\|both] [--browsers X] [--headed] [--workers N] [--grep X]` | Run one item's suite |
| `npm run fixtures:evidence -w @qa-studio/engine` | Copy each sample's classic evidence into the contract test fixtures (after discovery changes) |
| `npm test` | Unit tests (parsers, messy-input cases, golden `ingest.json` files, sample reproducibility, discovery helpers, LLM client, agent loop and guardrails, contract builder on real evidence, codegen, coverage gate, per-test-case results) |
| `npm run typecheck` | TypeScript check of every workspace |
| `npm run media` | Re-generate the banner video and poster with ffmpeg (already committed) |

If an intended parser change alters the output, review the diff and refresh the golden files with
`$env:UPDATE_GOLDEN='1'; npm test; Remove-Item Env:UPDATE_GOLDEN`.

The engine reads `.xlsx` with SheetJS installed from the official SheetJS CDN (`cdn.sheetjs.com`), because
the copy on the npm registry is outdated and has known security advisories.

The first time you run the smoke tests, install the browser with `npx playwright install chromium`.

## Repository layout

```
apps/
  demo-site/      Nimbus Home Services (Express + TypeScript, server-rendered, plain browser JS)
    src/            server, routes, content (fields + messages), validation, bug switches
    src/views/      kit.ts (theme interface), classic.ts, modern.ts, pages.ts (pages composed once)
    public/         css, js (validator + per-page behaviour), media, img
    smoke/          Playwright smoke tests for the site itself
  api/            Express API, FIFO job queue, live event streams and history (M7)
    prisma/         SQLite schema and migrations
    src/            server, routes, discovery jobs, queue and storage
    test/           isolated HTTP tests and real browser evaluation
  web/            React, Vite, Tailwind, TanStack Query, Monaco and Recharts (M8)
    src/            screens, API and live stream hooks, shared UI and styles
    test/           UI unit tests and browser evaluation
packages/
  engine/         parsers, MCP discovery, contract builder, codegen, suites, reporter (M2–M6)
    src/ingest/     BRD (.docx) and test-case (.xlsx) parsers, ingest.json schema
    src/mcp/        Playwright MCP client (stdio session, call log, tracing) and result parsing
    src/discovery/  deterministic discovery: in-page helper, form and page flows, values, locators, evidence schema
    src/llm/        LM Studio client (OpenAI-compatible): config from .env, health check, tool calls, cache
    src/agent/      per-test-case agent: routing, prompts, tool allowlist, snapshot trimming, loop, answer check, schema
    src/contract/   contract builder: check catalogue, rule and LLM mapping, validation, approval, schema
    src/codegen/    contract → data file + thin spec, coverage gate
    src/suites/     formSuite / pageSuite (generic Playwright suites), form driver, audits
    src/runner/     coverage gate + `playwright test` run, run manifest
    src/reporter/   streaming reporter, per-test-case results and CSV
    playwright.config.ts  config for the generated suites (browsers, workers, traces)
    src/cli/        command-line entry points
    samples/        sample generator: data/ (one file per item), docx and xlsx writers
    test/           unit tests, golden/ ingest.json files, fixtures/evidence/ (discovery output for the contract
                    tests), helpers/ (fake OpenAI server), e2e/ (agent end to end)
samples/          generated BRDs + test-case sheets (committed)
workspace/        generated artifacts, git-ignored: items/<id>/ (ingest, evidence, contract, coverage),
                  generated/ (data + specs), runs/<runId>/ (results, report, traces)
```

## Principles the generated tests follow

- Specs contain logic only. Selectors, values and messages live in data files generated from reviewed contracts.
- Expected messages are harvested from the live page, never guessed.
- Locators: `getByRole` > `getByLabel` > `[name]` > stable `data-*` > CSS. No `nth-child`, hashed classes or `waitForTimeout`.
- Every form suite has OTP success and OTP failure; the OTP comes from env `OTP` (default `000000`).
- Nothing is skipped: every test case is Pass, Fail, Not run, Manual or Unverified, with a reason.
- Error state comes from `aria-invalid` and `aria-describedby`, never colour.
- LLM output is untrusted: it is schema-validated and rejected if it names a selector or message the browser never showed.
- Everything works with the LLM switched off.

## License and data

Every company, person, address and event on the demo site is fictional. Images and video were generated for this
project.
