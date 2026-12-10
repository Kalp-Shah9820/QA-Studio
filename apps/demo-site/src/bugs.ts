import type { NextFunction, Request, Response } from 'express';
import { config } from './config.js';

/** Defects that can be switched on at /__bugs so generated tests fail for real reasons. */
export const BUG_DEFS = [
  {
    id: 'wrong-error-text',
    label: 'Wrong error text',
    description: 'The invalid-email error message is misspelled on every form.',
  },
  {
    id: 'email-not-required',
    label: 'Email not required',
    description: 'Email is no longer required, in the browser and on the server.',
  },
  {
    id: 'city-never-enables',
    label: 'City never enables',
    description: 'On Service Enquiry the City select stays disabled after a state is chosen.',
  },
  {
    id: 'otp-accepts-anything',
    label: 'OTP accepts anything',
    description: 'The OTP check accepts any code, not only the right one.',
  },
  {
    id: 'broken-footer-link',
    label: 'Broken footer link',
    description: 'The footer "Privacy policy" link points to a page that does not exist (404).',
  },
  {
    id: 'image-without-alt',
    label: 'Image without alt',
    description: 'The home page roof image is served without an alt attribute.',
  },
  {
    id: 'console-error-on-events',
    label: 'Console error on Events',
    description: 'The Events page logs an error to the browser console.',
  },
  {
    id: 'slow-api',
    label: 'Slow API',
    description: `Every page and API response is delayed by ${config.slowApiMs} ms, so performance budgets fail.`,
  },
  {
    id: 'missing-meta-description',
    label: 'Missing meta description',
    description: 'Pages are served without a meta description tag.',
  },
] as const;

export type BugId = (typeof BUG_DEFS)[number]['id'];
export type BugFlags = Record<BugId, boolean>;

const state = new Map<BugId, boolean>();

export function isBugId(value: unknown): value is BugId {
  return typeof value === 'string' && BUG_DEFS.some((b) => b.id === value);
}

export function isOn(id: BugId): boolean {
  return state.get(id) === true;
}

export function setBug(id: BugId, enabled: boolean): void {
  state.set(id, enabled);
}

export function resetBugs(): void {
  state.clear();
}

export function bugFlags(): BugFlags {
  return Object.fromEntries(BUG_DEFS.map((b) => [b.id, isOn(b.id)])) as BugFlags;
}

export function listBugs() {
  return BUG_DEFS.map((b) => ({ ...b, enabled: isOn(b.id) }));
}

/** "slow-api" bug: delay every dynamic response (pages + API). Static files and /__bugs are not delayed. */
export function slowMiddleware(_req: Request, _res: Response, next: NextFunction): void {
  if (isOn('slow-api')) {
    setTimeout(() => next(), config.slowApiMs);
  } else {
    next();
  }
}
