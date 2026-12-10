import { randomBytes, randomInt } from 'node:crypto';
import { config } from './config.js';

/** In-memory state for the mock backend. Resets when the server restarts. */

const CAPTCHA_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const captchas = new Map<string, string>();

export function newCaptcha(): { token: string; code: string } {
  if (config.demoMode) return { token: 'demo', code: config.demoCaptcha };
  const code = Array.from({ length: 5 }, () => CAPTCHA_CHARS[randomInt(CAPTCHA_CHARS.length)]).join('');
  const token = randomBytes(8).toString('hex');
  captchas.set(token, code);
  if (captchas.size > 1000) {
    const oldest = captchas.keys().next().value;
    if (oldest !== undefined) captchas.delete(oldest);
  }
  return { token, code };
}

export function checkCaptcha(token: string, answer: string): boolean {
  const expected = token === 'demo' && config.demoMode ? config.demoCaptcha : captchas.get(token);
  return expected !== undefined && expected.toUpperCase() === answer.trim().toUpperCase();
}

export interface Enquiry {
  id: string;
  reference: string;
  fullName: string;
  mobile: string;
  otp?: { code: string; sentAt: number };
  verified: boolean;
}

const enquiries = new Map<string, Enquiry>();
let enquirySeq = 1000;
let bookingSeq = 5000;

export function createEnquiry(fullName: string, mobile: string): Enquiry {
  enquirySeq += 1;
  const enquiry: Enquiry = {
    id: randomBytes(6).toString('hex'),
    reference: `NHS-ENQ-${enquirySeq}`,
    fullName,
    mobile,
    verified: false,
  };
  enquiries.set(enquiry.id, enquiry);
  return enquiry;
}

export function getEnquiry(id: unknown): Enquiry | undefined {
  return typeof id === 'string' ? enquiries.get(id) : undefined;
}

export function nextBookingReference(): string {
  bookingSeq += 1;
  return `NHS-BK-${bookingSeq}`;
}

export function newOtpCode(): string {
  return config.demoMode ? config.demoOtp : String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function maskMobile(mobile: string): string {
  return `+91 ******${mobile.slice(-4)}`;
}
