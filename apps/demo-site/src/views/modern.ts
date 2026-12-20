/**
 * Modern theme: imitates a document-based "blocks" site (EDS-style).
 * Lean markup, block/wrapper classes, readable ids, plain field names, JS hooks via `js-*` classes,
 * icon-only video controls with aria-labels, category filter as a <select>.
 */
import { SITE, categoryLabel } from '../content.js';
import type { FieldSpec, Option, SiteEvent } from '../content.js';
import { constraintAttrs, inputType, LOGO_SVG } from './fields.js';
import { footerLinks, NAV, SCRIPT_TAGS } from './kit.js';
import type { ButtonProps, CalendarMonth, CardItem, FieldOpts, Kit, LayoutProps } from './kit.js';
import { attrs, esc, formatDate, kebab } from './shared.js';

/** Build a class attribute, optionally with a `js-<hook>` class. */
const cls = (base: string, hookName?: string) =>
  ` class="${esc([base, hookName ? `js-${hookName}` : ''].filter(Boolean).join(' '))}"`;

function msgAttrs(f: FieldSpec) {
  return { 'data-required-msg': f.messages.required, 'data-invalid-msg': f.messages.invalid };
}

function controlsAttr(o: FieldOpts) {
  if (!o.controls) return {};
  return { [o.controls.broken ? 'data-control' : 'data-controls']: o.controls.targetId };
}

function fieldId(formId: string, f: Pick<FieldSpec, 'key' | 'kind'>): string {
  return `${formId}-${kebab(f.key)}`;
}

const error = (id: string) => `<div class="field-error" id="${id}-error" hidden></div>`;

function description(id: string, f: FieldSpec, o: FieldOpts) {
  const content = o.hintHtml ?? (f.hint ? esc(f.hint) : '');
  return content ? `<div class="field-description" id="${id}-description">${content}</div>` : '';
}

function field(formId: string, f: FieldSpec, o: FieldOpts = {}): string {
  const id = fieldId(formId, f);
  const name = f.key;
  const hiddenAttr = o.hidden ? ' hidden' : '';
  const describedBy = f.hint || o.hintHtml ? `${id}-description` : undefined;
  const inputClass = o.inputHook ? ` class="js-${o.inputHook}"` : '';

  if (f.kind === 'radio') {
    const radios = (f.options ?? [])
      .map((opt) => {
        const rid = `${id}-${opt.value}`;
        return `<div class="radio-wrapper"><input type="radio"${attrs({
          id: rid,
          name,
          value: opt.value,
          required: f.required === true,
          ...msgAttrs(f),
        })}><label for="${rid}">${esc(opt.label)}</label></div>`;
      })
      .join('\n');
    return `<fieldset${cls('field-wrapper radio-group-wrapper', o.wrapperHook)} id="${id}"${hiddenAttr}>
  <legend class="field-label">${esc(f.label)}</legend>
${radios}
  ${error(id)}
</fieldset>`;
  }

  if (f.kind === 'checkbox') {
    return `<div${cls('field-wrapper checkbox-wrapper', o.wrapperHook)}${hiddenAttr}>
  <input type="checkbox"${attrs({ id, name, value: 'true', required: f.required === true, ...msgAttrs(f) })}${inputClass}>
  <label for="${id}" class="field-label">${esc(f.label)}</label>
  ${error(id)}
</div>`;
  }

  if (f.kind === 'select') {
    const opts = [
      `<option value="">${esc(f.placeholder ?? 'Select an option')}</option>`,
      ...(f.options ?? []).map((opt) => `<option value="${esc(opt.value)}">${esc(opt.label)}</option>`),
    ].join('');
    return `<div${cls('field-wrapper select-wrapper', o.wrapperHook)}${hiddenAttr}>
  <label for="${id}" class="field-label">${esc(f.label)}</label>
  <select${attrs({
    id,
    name,
    required: f.required === true,
    disabled: o.disabled === true,
    'aria-describedby': describedBy,
    ...msgAttrs(f),
    ...controlsAttr(o),
  })}${inputClass}>${opts}</select>
  ${description(id, f, o)}
  ${error(id)}
</div>`;
  }

  const common = {
    id,
    name,
    ...constraintAttrs(f),
    disabled: o.disabled === true,
    'aria-describedby': describedBy,
    ...msgAttrs(f),
  };
  const control =
    f.kind === 'textarea'
      ? `<textarea rows="5"${attrs(common)}${inputClass}></textarea>`
      : `<input${attrs({ type: inputType(f.kind), ...common })}${inputClass}>`;
  return `<div${cls(`field-wrapper ${f.kind === 'textarea' ? 'textarea' : inputType(f.kind)}-wrapper`, o.wrapperHook)}${hiddenAttr}>
  <label for="${id}" class="field-label">${esc(f.label)}</label>
  ${control}
  ${description(id, f, o)}
  ${error(id)}
</div>`;
}

function layout(p: LayoutProps): string {
  const nav = NAV.map((item) => {
    const active = item.href === p.path;
    return `<li${active ? ' class="active"' : ''}><a href="${item.href}"${active ? ' aria-current="page"' : ''}>${esc(item.label)}</a></li>`;
  }).join('');
  const footer = footerLinks(p.bugs)
    .map(
      (col) =>
        `<div><p class="footer-heading">${esc(col.heading)}</p><ul>${col.links
          .map((l) => `<li><a href="${esc(l.href)}">${esc(l.label)}</a></li>`)
          .join('')}</ul></div>`,
    )
    .join('');
  const description = p.bugs['missing-meta-description']
    ? ''
    : `<meta name="description" content="${esc(p.description)}">`;
  return `<!DOCTYPE html>
<html lang="en-IN" data-site-theme="modern">
<head>
<title>${esc(p.title)} | ${esc(SITE.name)}</title>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${description}
<meta property="og:title" content="${esc(p.title)} | ${esc(SITE.name)}">
<link rel="icon" href="/img/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/css/modern.css">
${SCRIPT_TAGS(p.scripts)}
</head>
<body class="appear">
<a class="skip-link" href="#main">Skip to main content</a>
<header class="header-wrapper"><div class="header block" data-block-name="header">
  <nav id="nav" aria-label="Main">
    <div class="nav-brand"><a href="/">${LOGO_SVG}<span>${esc(SITE.shortName)}<span class="nav-brand-sub"> Home Services</span></span></a></div>
    <div class="nav-sections"><ul>${nav}</ul></div>
  </nav>
</div></header>
<main id="main" tabindex="-1">
${p.body}
</main>
<footer class="footer-wrapper"><div class="footer block" data-block-name="footer">
  <div class="footer-columns">${footer}</div>
  <p class="footer-copyright">© ${new Date().getFullYear()} ${esc(SITE.name)} (fictional demo company) · ${esc(SITE.phone)} · ${esc(SITE.email)}</p>
</div></footer>
${p.inlineScript ? `<script>${p.inlineScript}</script>` : ''}
</body>
</html>`;
}

function button(p: ButtonProps): string {
  return `<button type="${p.type ?? 'button'}"${cls(`button ${p.variant ?? 'primary'}`, p.hook)}${p.disabled ? ' disabled' : ''}>${esc(p.label)}</button>`;
}

function carousel(events: SiteEvent[]): string {
  const total = events.length;
  const slides = events
    .map(
      (e, i) => `<div${cls(`carousel-slide${i === 0 ? ' active' : ''}`, 'slide')} role="group" aria-roledescription="slide" aria-label="${esc(e.title)} (${i + 1} of ${total})"${i === 0 ? '' : ' hidden'}>
      <div class="carousel-slide-image"><picture><img src="${e.image.src}" alt="${esc(e.image.alt)}" width="480" height="270"></picture></div>
      <div class="carousel-slide-content">
        <h3>${esc(e.title)}</h3>
        <p><time datetime="${e.date}">${esc(formatDate(e.date))}</time> · ${esc(e.location)}</p>
        <p class="button-container"><a href="#event-${e.id}" class="button secondary">View ${esc(e.title)}</a></p>
      </div>
    </div>`,
    )
    .join('\n');
  const dots = events
    .map(
      (e, i) =>
        `<li><button type="button"${cls(`slide-indicator${i === 0 ? ' active' : ''}`, 'carousel-dot')} data-index="${i}" aria-label="Show slide ${i + 1} of ${total}: ${esc(e.title)}"${i === 0 ? ' aria-current="true"' : ''}></button></li>`,
    )
    .join('');
  return `<div${cls('carousel block', 'carousel')} role="region" aria-roledescription="carousel" aria-label="Featured events">
  <div class="carousel-slides-container">
    <div${cls('carousel-slides', 'carousel-track')} aria-live="off">
${slides}
    </div>
    <div class="carousel-navigation-buttons">
      <button type="button"${cls('slide-prev', 'carousel-prev')} aria-label="Previous slide"></button>
      <button type="button"${cls('slide-next', 'carousel-next')} aria-label="Next slide"></button>
    </div>
  </div>
  <div class="carousel-footer">
    <ol class="carousel-slide-indicators" aria-label="Choose a slide">${dots}</ol>
    <button type="button"${cls('button secondary carousel-toggle', 'carousel-toggle')}>Pause slide show</button>
  </div>
</div>`;
}

function calendar(months: CalendarMonth[]): string {
  const heads = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    .map((d) => `<th scope="col">${d}</th>`)
    .join('');
  const tables = months
    .map((m, i) => {
      const rows = m.weeks
        .map(
          (week) =>
            `<tr>${week
              .map((day) => {
                if (!day) return '<td class="empty"></td>';
                const list = day.events
                  .map((e) => `<a class="calendar-event ${e.category}" href="#event-${e.id}">${esc(e.title)}</a>`)
                  .join('');
                return `<td${day.events.length ? ' class="has-events"' : ''}><time datetime="${day.iso}">${day.day}</time>${list}</td>`;
              })
              .join('')}</tr>`,
        )
        .join('');
      return `<table${cls('calendar-table', 'calendar-month')} data-month="${m.key}" data-label="${esc(m.label)}"${i === 0 ? '' : ' hidden'}>
  <caption>${esc(m.label)}</caption>
  <thead><tr>${heads}</tr></thead>
  <tbody>${rows}</tbody>
</table>`;
    })
    .join('\n');
  return `<div${cls('calendar block', 'calendar')}>
  <div class="calendar-toolbar">
    <button type="button"${cls('button secondary', 'calendar-prev')} aria-label="Previous month" disabled>‹</button>
    <p class="calendar-current" aria-live="polite"><span class="js-calendar-label">${esc(months[0]?.label ?? '')}</span></p>
    <button type="button"${cls('button secondary', 'calendar-next')} aria-label="Next month">›</button>
  </div>
${tables}
</div>`;
}

function filter(categories: Option[]): string {
  const opts = [{ value: 'all', label: 'All events' }, ...categories]
    .map((c) => `<option value="${esc(c.value)}">${esc(c.label)}</option>`)
    .join('');
  return `<div class="event-filter">
  <label for="event-category">Category</label>
  <select id="event-category" class="js-filter-select">${opts}</select>
  <p class="event-filter-status js-filter-status" role="status"></p>
</div>`;
}

function eventList(events: SiteEvent[]): string {
  const items = events
    .map(
      (e) => `<li${cls('cards-card', 'event-card')} id="event-${e.id}" data-category="${e.category}">
    <div class="cards-card-image"><picture><img src="${e.image.src}" alt="${esc(e.image.alt)}" width="320" height="180" loading="lazy"></picture></div>
    <div class="cards-card-body">
      <p class="event-tag">${esc(categoryLabel(e.category))}</p>
      <h3>${esc(e.title)}</h3>
      <p class="event-when"><time datetime="${e.date}">${esc(formatDate(e.date))}</time> · ${esc(e.time)}</p>
      <p class="event-where">${esc(e.location)}</p>
      <p>${esc(e.summary)}</p>
    </div>
  </li>`,
    )
    .join('\n');
  return `<div class="cards block"><ul${cls('cards-list', 'event-list')}>
${items}
</ul></div>`;
}

const ICONS = {
  play:
    '<svg class="icon-play" aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="20" height="20"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>' +
    '<svg class="icon-pause" aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="20" height="20"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/></svg>',
  mute:
    '<svg class="icon-muted" aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="20" height="20"><path d="M4 9v6h4l5 5V4L8 9z" fill="currentColor"/><path d="M16 9l5 6M21 9l-5 6" stroke="currentColor" stroke-width="2"/></svg>' +
    '<svg class="icon-sound" aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="20" height="20"><path d="M4 9v6h4l5 5V4L8 9z" fill="currentColor"/><path d="M16 8a5 5 0 0 1 0 8M18.5 5.5a8.5 8.5 0 0 1 0 13" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  cc: '<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="20" height="20"><rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 10H8v4h2M16 10h-2v4h2" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
};

function videoBanner(p: { title: string; text: string; cta: { href: string; label: string }; level: 1 | 2 }): string {
  const h = `h${p.level}`;
  return `<div${cls('hero video-hero block', 'video-banner')} role="region" aria-label="Video banner" aria-describedby="hero-video-help" tabindex="0">
  <div class="hero-video-wrapper">
    <video${cls('hero-video', 'video')} muted loop playsinline preload="metadata" poster="/media/banner-poster.jpg">
      <source src="/media/banner.webm" type="video/webm">
      <track kind="captions" src="/media/banner.vtt" srclang="en" label="English">
    </video>
  </div>
  <div class="hero-content">
    <${h}>${esc(p.title)}</${h}>
    <p>${esc(p.text)}</p>
    <p class="button-container"><a class="button primary" href="${p.cta.href}">${esc(p.cta.label)}</a></p>
  </div>
  <div class="hero-video-controls">
    <button type="button"${cls('icon-button', 'video-play')} aria-label="Play video">${ICONS.play}</button>
    <button type="button"${cls('icon-button', 'video-mute')} aria-label="Unmute">${ICONS.mute}</button>
    <button type="button"${cls('icon-button', 'video-captions')} aria-label="Captions" aria-pressed="false">${ICONS.cc}</button>
  </div>
  <p id="hero-video-help" class="sr-only">Keyboard shortcuts: K or Space plays and pauses, M mutes and unmutes, C turns captions on and off.</p>
  <p class="sr-only js-video-status" role="status"></p>
</div>`;
}

export const modern: Kit = {
  name: 'modern',
  hook: (name) => ` class="js-${esc(name)}"`,
  fieldId,
  layout,
  field,
  button,
  carousel,
  calendar,
  filter,
  eventList,
  videoBanner,
  pageHeader: (p) => `<div class="section page-title"><div class="default-content-wrapper">
  <h1>${esc(p.title)}</h1>
  ${p.intro ? `<p>${esc(p.intro)}</p>` : ''}
</div></div>`,
  section: (p) => `<div class="section"><div class="default-content-wrapper">
  ${p.title ? `<h2>${esc(p.title)}</h2>` : ''}
  ${p.intro ? `<p>${esc(p.intro)}</p>` : ''}
</div>
${p.body}
</div>`,
  prose: (html) => `<div class="default-content-wrapper prose">${html}</div>`,
  cards: (items: CardItem[]) => `<div class="cards block"><ul class="cards-list">
${items
  .map(
    (c) => `<li class="cards-card"><div class="cards-card-body">
  <h3>${esc(c.title)}</h3>
  <p>${esc(c.text)}</p>
  ${c.link ? `<p><a href="${c.link.href}">${esc(c.link.label)}</a></p>` : ''}
</div></li>`,
  )
  .join('\n')}
</ul></div>`,
  mediaText: (p) => `<div class="columns block"><div class="columns-row">
  <div class="columns-img-col"><picture><img${attrs({ src: p.img.src, alt: p.img.alt, width: 560, height: 315, loading: 'lazy' })}></picture></div>
  <div><h2>${esc(p.title)}</h2><p>${esc(p.text)}</p></div>
</div></div>`,
  form: (p) => `<div class="form block" data-block-name="form">
<form id="${p.id}" aria-label="${esc(p.label)}" method="post" action="#" novalidate class="js-${esc(p.hook)}">
${p.body}
</form>
</div>`,
  hidden: (name, value) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`,
  actions: (buttons) => `<div class="form-actions">${buttons.join('')}</div>`,
  formAlert: () => `<div class="form-message error js-form-alert" role="alert" hidden></div>`,
  panel: (p) => `<div${cls('form-panel', p.hook)}${p.hidden ? ' hidden' : ''}>
  <h2 tabindex="-1">${esc(p.title)}</h2>
  ${p.body}
</div>`,
  stepper: (steps) => `<nav class="wizard-steps" aria-label="Booking progress"><ol${cls('wizard-steps-list', 'stepper')}>
${steps
  .map(
    (s, i) =>
      `<li${cls(i === 0 ? 'current' : '', 'stepper-item')} data-step="${i + 1}"${i === 0 ? ' aria-current="step"' : ''}>${esc(s)}</li>`,
  )
  .join('')}
</ol></nav>`,
  step: (p) => `<fieldset${cls('wizard-step', 'step')} data-step="${p.n}"${p.hidden ? ' hidden' : ''}>
  <legend class="wizard-step-title">Step ${p.n} of 3: ${esc(p.title)}</legend>
  ${p.body}
</fieldset>`,
};
