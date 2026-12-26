# QA Studio browser guide

Run commands from the repository root. Use Node 22.12 or newer and npm 10.

```powershell
npm install
npx playwright install chromium
npm run mcp:browser
npm run dev
```

Wait for the API address in the terminal, then open [QA Studio](http://127.0.0.1:5173/).
The development server forwards `/api` to [the local API](http://127.0.0.1:4001/api/health).
The API starts [Nimbus](http://localhost:4000/) if needed. Stop the stack with Ctrl+C.
If you already have the API running, use `npm run dev:web` alone.
Use one API process per workspace.

## Try one complete item

1. Under **Settings**, set your reviewer name, choose Classic and Chromium, uncheck
   **Use local AI when available**, then save. This makes the example reproducible with no model.
2. Choose **New item** and load **NHS-005_video-banner**, or drop its Word and Excel
   files from `samples/`. Give it a fresh ID such as `video-demo-8` to preserve existing work.
   Select **Ingest documents** and check the requirements and 16 test cases.
3. Open **Discover**, keep **Full discovery** and press **Start discovery**.
   Watch the screenshots, expand actions to see their inputs and results, and open **Test cases**
   for progress. **Stop** cancels discovery. Completed sessions can be replayed.
   A successful full rediscovery archives that theme’s old contract and code.
4. On **Contract**, select **Build contract**. Click a case to find it in the JSON.
   Review the mappings and notes. If you edit anything, resolve any validation messages
   and **Save draft** before navigating away. Select **Approve** when ready.
   Saving a changed contract requires new approval and generation.
5. Select **Open code** and **Generate code**. Review the Playwright spec, test data,
   and coverage gate. Passing the gate allows **Configure run**. Leave Chromium selected
   and click **Start run**. You can also include other generated items for the same theme.
6. Follow the log, then **View report**. On clean Nimbus with the sample and rules above,
   expect 12 passing browser checks, including seven audits. The sheet has a different
   count because checks can cover multiple cases, and some cases need human review.
   Expect 4 passed, 3 manual and 9 unverified. Use **Download QA CSV**, **JSON** or
   **Playwright report** to inspect the results.
7. Open **Run history** to filter by item or compare two completed runs.
   Compare the check counts as well as the case changes. An audit can fail independently
   of the spreadsheet cases.

## Optional settings

The defaults work without a root `.env`. To change them, copy `.env.example` to `.env`
if you have no existing file. Restart the servers after changing it.

- Use distinct `WEB_PORT`, `API_PORT` and `PORT` for the UI, API and demo.
  To select additional local Nimbus instances, start them separately and list their ports
  in `QA_DEMO_PORTS`, for example `QA_DEMO_PORTS=4200,4300`.
- For AI-assisted discovery or **Try … live** on a single case, load a chat model in LM Studio
  and start its local server. The default `LLM_BASE_URL` is `http://localhost:1234/v1`.
  Use **Settings → Test connection**, select the loaded model, enable local AI and save.
  A single-case trial leaves the saved contract intact. Full discovery and contract generation
  can use deterministic rules when LM Studio is offline.
- Preferences are specific to the browser and origin. Items, approvals, runs and evidence
  live in the server workspace. Classic and Modern have separate approvals.
- Use `npx playwright install firefox webkit` before selecting Firefox or WebKit.
  Chrome and Edge require those browsers to be installed locally.

## Verify changes

| Command | What it checks |
| --- | --- |
| `npm run validate` | Workspace types and unit/integration tests, including API and UI data handling |
| `npm run evaluate:m8` | Production build and real Chromium walkthrough with isolated data |
| `npm run validate:full` | Fast checks, two-theme demo smoke tests, M7 API evaluation, then M8 UI evaluation |

Leave port 4100 free for the demo smoke test. The M8 evaluation uses its own temporary ports
and workspace under `workspace/evaluations/m8-*`. It prints the exact folder, which retains
the screenshots, SQLite database and run reports. It checks a clean run and then deliberately
removes the meta description on its private demo site. The second run must fail the SEO audit
with 11 of 12 checks passing. The evaluation itself should finish with **M8 evaluation passed**
and exit code 0. No LM Studio process or running development server is required.
