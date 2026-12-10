import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { listBugs, slowMiddleware } from './bugs.js';
import { config, SITE_ROOT } from './config.js';
import { apiRouter } from './routes/api.js';
import { bugsRouter } from './routes/bugs.js';
import { notFound, pageRouter } from './routes/pages.js';
import { themeMiddleware } from './theme.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '50kb' }));
  app.use(express.urlencoded({ extended: false, limit: '50kb' }));

  // Static assets: never delayed by the slow-API bug.
  app.use(express.static(path.join(SITE_ROOT, 'public'), { index: false, maxAge: '1h' }));

  app.get('/__health', (_req, res) => {
    res.json({ ok: true, demoMode: config.demoMode, bugsOn: listBugs().filter((b) => b.enabled).map((b) => b.id) });
  });
  app.use('/__bugs', bugsRouter);

  app.use(slowMiddleware);
  app.use(themeMiddleware);
  app.use('/api', apiRouter);
  app.use(pageRouter);
  app.use(notFound);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    const status = (err as { status?: number }).status ?? 500;
    res.status(status).json({ ok: false, error: status === 400 ? 'Bad request' : 'Server error' });
  });
  return app;
}

const app = createApp();
app.listen(config.port, () => {
  console.log(`Nimbus demo site on http://localhost:${config.port}  (DEMO_MODE=${config.demoMode ? 1 : 0})`);
  console.log(`Bug switches:  http://localhost:${config.port}/__bugs`);
});
