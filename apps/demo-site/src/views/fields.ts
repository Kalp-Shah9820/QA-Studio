import type { FieldKind, FieldSpec } from '../content.js';
import type { AttrValue } from './shared.js';

const INPUT_TYPES: Partial<Record<FieldKind, string>> = {
  text: 'text',
  email: 'email',
  tel: 'tel',
  number: 'number',
  date: 'date',
};

export function inputType(kind: FieldKind): string {
  return INPUT_TYPES[kind] ?? 'text';
}

/** Native constraint attributes, read by the site's validator (forms use novalidate). */
export function constraintAttrs(f: FieldSpec): Record<string, AttrValue> {
  return {
    required: f.required === true,
    pattern: f.pattern,
    minlength: f.minLength,
    maxlength: f.maxLength,
    min: f.min,
    max: f.max,
    autocomplete: f.autocomplete,
    inputmode: f.inputMode,
  };
}

export function isTextLike(kind: FieldKind): boolean {
  return kind in INPUT_TYPES;
}

export const LOGO_SVG = `<svg class="logo-mark" aria-hidden="true" focusable="false" width="36" height="36" viewBox="0 0 36 36"><circle cx="24" cy="12" r="7" fill="#f5a623"/><path d="M8 28a7 7 0 0 1 1-13.9A9 9 0 0 1 26 17a5.5 5.5 0 0 1 0 11z" fill="currentColor"/></svg>`;
