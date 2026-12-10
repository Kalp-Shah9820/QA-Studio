import type { FieldSpec } from './content.js';

export type Values = Record<string, unknown>;
export type FieldErrors = Record<string, string>;

/** Accepts body keys posted by either theme ("./email" or "email") and returns canonical keys. */
export function normaliseBody(body: unknown): Values {
  const out: Values = {};
  if (body && typeof body === 'object') {
    for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
      out[k.replace(/^\.\//, '')] = v;
    }
  }
  return out;
}

export function truthy(v: unknown): boolean {
  return v === true || v === 'true' || v === 'on' || v === '1';
}

export function str(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number') return String(v);
  return '';
}

function matchesPattern(pattern: string, value: string): boolean {
  return new RegExp(`^(?:${pattern})$`, 'u').test(value);
}

function isValid(f: FieldSpec, v: string): boolean {
  if (f.pattern && !matchesPattern(f.pattern, v)) return false;
  if (f.minLength !== undefined && v.length < f.minLength) return false;
  if (f.maxLength !== undefined && v.length > f.maxLength) return false;
  if (f.kind === 'number') {
    const n = Number(v);
    if (!Number.isFinite(n)) return false;
    if (f.min !== undefined && n < Number(f.min)) return false;
    if (f.max !== undefined && n > Number(f.max)) return false;
  }
  if (f.kind === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    if (f.min !== undefined && v < f.min) return false;
    if (f.max !== undefined && v > f.max) return false;
  }
  if (f.options && !f.options.some((o) => o.value === v)) return false;
  return true;
}

/** Same rules as the browser validator (public/js/form-core.js). */
export function validateFields(fields: FieldSpec[], values: Values): FieldErrors {
  const errors: FieldErrors = {};
  for (const f of fields) {
    if (f.conditionalOn && !truthy(values[f.conditionalOn])) continue;
    if (f.kind === 'checkbox') {
      if (f.required && !truthy(values[f.key])) errors[f.key] = f.messages.required ?? 'Required.';
      continue;
    }
    const v = str(values[f.key]);
    if (!v) {
      if (f.required) errors[f.key] = f.messages.required ?? 'Required.';
      continue;
    }
    if (!isValid(f, v)) {
      errors[f.key] = f.messages.invalid ?? f.messages.required ?? 'Invalid value.';
    }
  }
  return errors;
}
