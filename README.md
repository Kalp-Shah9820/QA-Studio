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
| M4 | LM Studio client + agent loop with guardrails | ⏳ Next |
| M5 | Contract builder + schema + LLM/rule mapping | |
| M6 | Codegen, generic suites, audits, reporter, coverage gate | |
| M7 | API server + SQLite + job queue + live streams | |
| M8 | React UI (live agent view, contract review, run console, reports) | |
| M9 | Polish, seed data, CI | |

## Quick start

Requirements: **Node 20.12+** (developed on Node 22) and npm 10. Windows PowerShell, macOS and Linux all work.

```powershell
npm install
npm run dev:site          # demo site on http://localhost:4000 (restarts on change)
```

Optional: `copy .env.example .env` (PowerShell) to change the port or other settings.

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
facts" check applies to LLM answers (M4). Locators are ranked `getByRole` > `getByLabel` > `[name]` > `data-*` > CSS. Hashed ids
(`form-text-2634404922`), state classes and positional selectors are rejected. Buttons that repeat in every step
(Next, Back) also get a locator scoped to their step.

If `http://localhost:4000` is not answering, `discover` starts the demo site for the run and stops it afterwards.
Options: `--theme classic|modern|both`, `--base-url <url>`, `--headed` (watch the browser),
`--no-resend-wait`, `--verbose` (print every MCP call). If bug switches are on, the evidence gets a warning.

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
| `npm run evidence:check` | Validate all evidence files and list what each one found |
| `npm test` | Unit tests (parsers, messy-input cases, golden `ingest.json` files, sample reproducibility, discovery helpers) |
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
  api/            QA Studio API server            (M7)
  web/            QA Studio React UI              (M8)
packages/
  engine/         parsers, MCP discovery, contract builder, codegen, suites, reporter (M2–M6)
    src/ingest/     BRD (.docx) and test-case (.xlsx) parsers, ingest.json schema
    src/mcp/        Playwright MCP client (stdio session, call log, tracing) and result parsing
    src/discovery/  deterministic discovery: in-page helper, form and page flows, values, locators, evidence schema
    src/cli/        command-line entry points
    samples/        sample generator: data/ (one file per item), docx and xlsx writers
    test/           unit tests and golden/ ingest.json files
samples/          generated BRDs + test-case sheets (committed)
workspace/        generated artifacts, git-ignored
```

## Principles the generated tests follow

- Specs contain logic only. Selectors, values and messages live in data files generated from reviewed contracts.
- Expected messages are harvested from the live page, never guessed.
- Locators: `getByRole` > `getByLabel` > `[name]` > stable `data-*` > CSS. No `nth-child`, hashed classes or `waitForTimeout`.
- Error state comes from `aria-invalid` and `aria-describedby`, never colour.
- LLM output is untrusted: it is schema-validated and rejected if it names a selector or message the browser never showed.
- Everything works with the LLM switched off.

## License and data

Every company, person, address and event on the demo site is fictional. Images and video were generated for this
project.
