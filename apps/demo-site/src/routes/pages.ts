import { Router } from 'express';
import type { Request, Response } from 'express';
import { bugFlags } from '../bugs.js';
import { newCaptcha } from '../store.js';
import type { ThemeName } from '../theme.js';
import { classic } from '../views/classic.js';
import type { Kit } from '../views/kit.js';
import { modern } from '../views/modern.js';
import { PAGES, renderNotFound, renderPage } from '../views/pages.js';
import type { PageCtx } from '../views/pages.js';

const KITS: Record<ThemeName, Kit> = { classic, modern };

export function pageContext(res: Response): PageCtx {
  const theme = (res.locals.theme as ThemeName | undefined) ?? 'classic';
  return { kit: KITS[theme], bugs: bugFlags(), captcha: newCaptcha(), today: new Date() };
}

function send(res: Response, status: number, html: string): void {
  res.status(status).type('html').set('Cache-Control', 'no-store').send(html);
}

export const pageRouter = Router();

for (const [key, def] of Object.entries(PAGES)) {
  pageRouter.get(def.path, (_req: Request, res: Response) => {
    send(res, 200, renderPage(key, pageContext(res)));
  });
}

export function notFound(req: Request, res: Response): void {
  if (req.path.startsWith('/api/')) {
    res.status(404).json({ ok: false, error: 'Not found' });
    return;
  }
  send(res, 404, renderNotFound(pageContext(res), req.path));
}
