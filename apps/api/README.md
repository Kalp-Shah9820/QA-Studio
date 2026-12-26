# QA Studio API (M7)

The local API connects document uploads, browser exploration, human review, generated tests and reports.
The [React interface](../web/README.md) uses these endpoints. The CLI still works. Run one API process per workspace and avoid
changing a job's inputs with the CLI while it runs.

## Start on Windows

Use Node 22 and npm 10. In the repository root, run the first three commands once after checkout.

```powershell
npm install
npx playwright install chromium
npm run mcp:browser
npm run start:api
```

The install script generates Prisma Client. Startup applies the SQLite migrations to
`workspace/studio.db`, indexes CLI items and past reports, and starts Nimbus if needed. Wait for the
API URL to appear. Ctrl+C stops the server and any Nimbus process it started. A separately started
Nimbus stays running. Use the default demo mode and leave bug switches off during discovery.

The defaults are `API_PORT=4001` and `PORT=4000` for Nimbus. Override these in the root `.env`.
Discovery and runs target the configured Nimbus origin. The API listens only on 127.0.0.1. Use it
with trusted demo documents. It has no account system. A future frontend can proxy `/api` on the same origin.
Optional LM Studio settings are in [the root README](../../README.md). A request with `useLlm: false`
does not contact the model. If the model is unavailable, deterministic discovery and rule mapping still work.

## Evaluate without manual setup

After installing dependencies and browsers, run `npm run validate:full` from the root.
It stops on the first failing stage. It needs port 4100 free for the demo smoke tests. Use
`npm run validate` for the faster type and unit/integration checks and `npm run evaluate:m7`
for the browser evaluation alone. The evaluation starts private HTTP servers and a fresh SQLite database.
It leaves its evidence in a new `workspace/evaluations/m7-*` directory and prints its path.

The evaluation uses Contact Us on classic and Video Banner on modern. It verifies live and replayed
events, queued and active cancellation, screenshots, a scripted agent's rejected claim, a shared
discovery and agent session, offline mapping, approval, generation,
coverage, a clean Chromium run, CSV/JSON/HTML downloads and a second run with the wrong email error.
It checks that TC_005 fails with a screenshot and trace, then reopens the database and checks history.
A successful evaluation ends with `M7 evaluation passed`. This exercises real browsers with a scripted
OpenAI-compatible service for the agent trial. Check your own model separately with `npm run llm:health`.

## Try the API by hand

Leave `npm run start:api` running. In a second PowerShell terminal at the repository root, use
`curl.exe` for multipart uploads and streaming so Windows PowerShell does not substitute its curl alias.
A distinct ID keeps your original sample separate.

```powershell
$api = 'http://127.0.0.1:4001/api'
Invoke-RestMethod "$api/health"
Invoke-RestMethod "$api/llm/health"
$id = 'NHS-001_demo_' + (Get-Date -Format yyyyMMddHHmmss)
$item = "$api/items/$id"
curl.exe -fsS -F "id=$id" -F "brd=@samples/NHS-001_contact-us.brd.docx" -F "sheet=@samples/NHS-001_contact-us.testcases.xlsx" "$api/items"
$body = '{"theme":"classic","useLlm":false}'
$session = Invoke-RestMethod "$item/discover" -Method Post -ContentType application/json -Body $body
curl.exe -fsSN "$api/agent-sessions/$($session.id)/stream"
```

Wait for the final `done` event with `status=completed`. Build a draft and review it before approving.

```powershell
$draft = Invoke-RestMethod "$item/contract" -Method Post -ContentType application/json -Body $body
$draft.contract.testCases | Format-Table tcId,status,reason
$draft.contract.review | Format-Table
```

Once satisfied, approve, generate, check coverage and run.

```powershell
Invoke-RestMethod "$item/contract/classic/approve" -Method Post -ContentType application/json -Body '{"by":"QA reviewer"}'
Invoke-RestMethod "$item/codegen" -Method Post -ContentType application/json -Body '{"theme":"classic"}'
Invoke-RestMethod "$item/coverage?theme=classic"
$options = @{ itemIds = @($id); theme = 'classic'; browsers = @('chromium'); headed = $false } | ConvertTo-Json
$run = Invoke-RestMethod "$api/runs" -Method Post -ContentType application/json -Body $options
$url = "$api/runs/$($run.id)"
curl.exe -fsSN "$url/stream"
(Invoke-RestMethod $url).tcs | Format-Table tcId,status,reason
Invoke-WebRequest "$url/export.csv" -OutFile "$id.csv" -UseBasicParsing
Start-Process "$url/report"
```

## Endpoint reference

All paths below start with `/api`. JSON requests use `Content-Type: application/json`.
Theme defaults to `classic`. Other supported values are `modern` for theme, `local` or the configured
Nimbus origins listed in `GET /settings` under `sites` for `env`, and `chromium`, `firefox`, `webkit`, `chrome` or `msedge` for browsers.
Install additional browsers before requesting them. Use the complete item ID returned from upload.

| Method and path | Input or output |
| --- | --- |
| GET /health, /settings, /llm/health | API/database status, public defaults and model availability |
| POST /items | Multipart `brd` and `sheet`, optional `id`. 16 MB total limit. Identical uploads reuse the item. Changed documents need another ID. |
| GET /items, /items/:id | Item list with artifacts, or one item and parsed ingest |
| GET /items/:id/artifacts/:type?theme=classic | ingest, evidence, agent, contract, spec, data or saved coverage |
| POST /items/:id/discover | Optional theme, env, headed, useLlm, model, temperature. Add tcId for an isolated single-case trial. Returns 202 and sessionId. |
| GET /agent-sessions?itemId=..., /agent-sessions/:id | Session history, or one session with steps and usage |
| GET /agent-sessions/:id/stream | SSE timeline. Screenshot events have a fetchable URL. |
| POST /agent-sessions/:id/stop | Request cancellation while queued or running |
| POST /items/:id/contract | Optional theme, useLlm, model, temperature, force. An approved contract requires explicit force to rebuild. |
| GET or PUT /items/:id/contract/:theme | Read or replace the complete contract JSON. Saving validates the edit and resets approval. |
| POST /items/:id/contract/:theme/approve | Optional reviewer name in `by` |
| POST /items/:id/codegen | Optional theme. Returns generated data, spec and coverage. |
| GET /items/:id/coverage?theme=classic | Recompute the gate against current files |
| POST /runs | Required itemIds array, optional theme, env, browsers and headed. Returns 202 and runId. |
| GET /runs?itemId=..., /runs/:id | History summaries, or details with tests and tcs |
| GET /runs/:id/stream | SSE logs, progress, individual results and completion |
| GET /runs/:id/export.csv, /runs/:id/export.json | Download results |
| GET /runs/:id/report | Playwright HTML report and trace viewer. Attachment paths are relative to /api/runs/:id/ with forward slashes. |

The queue runs one discovery or suite at a time. Streams replay earlier events, accept the
`Last-Event-ID` header and end with a JSON `done` message. Close a browser EventSource on that message.
A run ending in `failed` has test failures. A job ending in `error` encountered an execution problem.
An API restart marks unfinished jobs interrupted. Rerun them explicitly.

A completed rediscovery archives the theme's previous evidence, contract and generated files in
`workspace/sessions/<sessionId>/previous/`. Build, review and approve a new contract before another run.
Stopping before publication preserves the previous files. A single-case trial never replaces them.
Invalid inputs return 400 or 422. Missing records return 404. Busy items, missing prerequisites and
failed coverage checks return 409. Read the JSON error and details before retrying.

### Recheck existing work from earlier milestones

If the workspace already contains approved and generated suites for all five samples and both themes,
run the following separately. This avoids rebuilding or approving your files. The last command runs
every generated suite, which can take several minutes. Leave the demo site's bug switches off.

```powershell
npm run evidence:check
npm run contract:check
npm run suite:samples -- --theme both
```

The browser evaluation above is independent of these files and works on a fresh workspace.
