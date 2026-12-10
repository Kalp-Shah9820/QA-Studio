import type { NextFunction, Request, Response } from 'express';

export const THEMES = ['classic', 'modern'] as const;
export type ThemeName = (typeof THEMES)[number];
export const THEME_COOKIE = 'nhs_theme';
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

export function isTheme(value: unknown): value is ThemeName {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value);
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}

/** Theme comes from ?theme= (which also sets the cookie), then the cookie, then defaults to classic. */
export function themeMiddleware(req: Request, res: Response, next: NextFunction): void {
  const fromQuery = req.query.theme;
  let theme: ThemeName = 'classic';
  if (isTheme(fromQuery)) {
    theme = fromQuery;
    res.cookie(THEME_COOKIE, theme, { path: '/', maxAge: ONE_YEAR_MS, sameSite: 'lax' });
  } else {
    const fromCookie = readCookie(req.headers.cookie, THEME_COOKIE);
    if (isTheme(fromCookie)) theme = fromCookie;
  }
  res.locals.theme = theme;
  next();
}
