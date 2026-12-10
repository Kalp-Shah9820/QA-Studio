import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SITE_ROOT = path.resolve(here, '..');
export const REPO_ROOT = path.resolve(SITE_ROOT, '..', '..');

// Load the repo-level .env if present. Values already set (e.g. by cross-env) win.
const envFile = path.join(REPO_ROOT, '.env');
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export const config = {
  port: num('PORT', 4000),
  /** DEMO_MODE=1 (default): OTP is always 000000 and the captcha is fixed, so tests can repeat. */
  demoMode: (process.env.DEMO_MODE ?? '1') === '1',
  otpCooldownSeconds: num('OTP_COOLDOWN_SECONDS', 30),
  slowApiMs: num('SLOW_API_MS', 3500),
  demoOtp: '000000',
  demoCaptcha: '7K3QX',
} as const;
