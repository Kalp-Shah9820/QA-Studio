import { Router } from 'express';
import { BUG_DEFS, isBugId, listBugs, resetBugs, setBug } from '../bugs.js';
import { esc } from '../views/shared.js';

export const bugsRouter = Router();

function page(saved: boolean): string {
  const bugs = listBugs();
  const onCount = bugs.filter((b) => b.enabled).length;
  const rows = bugs
    .map(
      (b) => `<li>
  <input type="checkbox" id="bug-${b.id}" name="${b.id}" value="on"${b.enabled ? ' checked' : ''}>
  <label for="bug-${b.id}"><strong>${esc(b.label)}</strong> <code>${b.id}</code><br><span>${esc(b.description)}</span></label>
</li>`,
    )
    .join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bug switches | Nimbus demo site</title>
<meta name="robots" content="noindex">
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 760px; margin: 2rem auto; padding: 0 1rem; color: #1b1b1b; }
  h1 { margin-bottom: .25rem; }
  ul { list-style: none; padding: 0; }
  li { display: flex; gap: .75rem; align-items: flex-start; padding: .75rem; border: 1px solid #ccc; border-radius: 6px; margin-bottom: .5rem; }
  li:has(input:checked) { border-color: #a4161a; background: #fff1f1; }
  input[type=checkbox] { width: 1.25rem; height: 1.25rem; margin-top: .2rem; }
  code { font-size: .8rem; background: #eee; padding: 0 .25rem; border-radius: 3px; }
  span { color: #444; }
  .status { padding: .5rem .75rem; border-radius: 6px; background: ${onCount ? '#fff1f1' : '#eef7ee'}; }
  .actions { display: flex; gap: .5rem; flex-wrap: wrap; }
  button { font: inherit; padding: .5rem 1rem; border-radius: 6px; border: 1px solid #333; background: #1b1b1b; color: #fff; cursor: pointer; }
  button.secondary { background: #fff; color: #1b1b1b; }
</style>
</head>
<body>
<main>
<h1>Bug switches</h1>
<p>Turn defects on to make the generated tests fail for real reasons. Switches live in memory: restarting the site turns them all off.
API: <code>GET /__bugs/api</code>, <code>PUT /__bugs/api {"id": true}</code>, <code>POST /__bugs/api/reset</code>.</p>
<p class="status" role="status">${saved ? 'Saved. ' : ''}${onCount ? `${onCount} of ${bugs.length} bugs are on.` : 'All bugs are off: the site is clean.'}</p>
<form method="post" action="/__bugs">
<ul>
${rows}
</ul>
<div class="actions">
  <button type="submit" name="action" value="save">Save switches</button>
  <button type="submit" name="action" value="reset" class="secondary">Turn all off</button>
  <a href="/">Open the site</a>
</div>
</form>
</main>
</body>
</html>`;
}

bugsRouter.get('/', (req, res) => {
  res.type('html').set('Cache-Control', 'no-store').send(page(req.query.saved === '1'));
});

bugsRouter.post('/', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (body.action === 'reset') {
    resetBugs();
  } else {
    for (const b of BUG_DEFS) setBug(b.id, body[b.id] === 'on');
  }
  res.redirect(303, '/__bugs?saved=1');
});

bugsRouter.get('/api', (_req, res) => {
  res.json({ bugs: listBugs() });
});

/** Body: { "<bug-id>": true|false, ... }. Only the ids given are changed. */
bugsRouter.put('/api', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const unknown = Object.keys(body).filter((k) => !isBugId(k));
  if (unknown.length) {
    res.status(400).json({ ok: false, error: `Unknown bug id(s): ${unknown.join(', ')}` });
    return;
  }
  for (const [id, value] of Object.entries(body)) {
    if (isBugId(id)) setBug(id, value === true);
  }
  res.json({ ok: true, bugs: listBugs() });
});

bugsRouter.post('/api/reset', (_req, res) => {
  resetBugs();
  res.json({ ok: true, bugs: listBugs() });
});
