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

- **Exploration** uses [Playwright MCP](https://github.com/microsoft/playwright-mcp), driven by deterministic code
  plus a **local LLM in LM Studio** (free, offline, private) for small, focused jobs.
- **Regression** uses plain generated Playwright specs: fast, repeatable, no LLM needed, CI-friendly.
- Every test case ends as **Pass, Fail, Not run, Manual or Unverified, with a reason**. None silently disappears.

Everything targets a **fictional demo website** that ships in this repo. There is no real company data anywhere.

## Status

| # | Milestone | State |
| --- | --- | --- |
| M1 | Monorepo skeleton + demo site (two themes, forms, mock OTP, bug switches) | ✅ Done |
| M2 | Samples generator + ingest parsers + unit tests | ⏳ Next |
| M3 | MCP client + deterministic discovery | |
| M4 | LM Studio client + agent loop with guardrails | |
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

## Scripts

All scripts run from the repo root and work in PowerShell.

| Command | What it does |
| --- | --- |
| `npm run dev:site` | Demo site with auto-restart, `DEMO_MODE=1` |
| `npm run start:site` | Demo site, `DEMO_MODE=1` |
| `npm run start:site:live` | Demo site with random OTP and captcha |
| `npm run smoke:site` | Playwright smoke tests for the demo site (both themes, every bug switch), on port 4100 |
| `npm run typecheck` | TypeScript check of every workspace |
| `npm run media` | Re-generate the banner video and poster with ffmpeg (already committed) |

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
samples/          generated BRDs + test-case sheets (M2)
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
