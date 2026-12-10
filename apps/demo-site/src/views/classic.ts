/**
 * Classic theme: imitates a component-based CMS (AEM-style) page.
 * Wrapper-heavy markup, `cmp-*` BEM classes, generated numeric ids, field names like "./email",
 * JS hooks via data-cmp-hook, visible-text buttons, category filter as toggle buttons.
 */
import { SITE, categoryLabel } from '../content.js';
import type { FieldSpec, Option, SiteEvent } from '../content.js';
import { constraintAttrs, inputType, isTextLike, LOGO_SVG } from './fields.js';
import { footerLinks, NAV, SCRIPT_TAGS } from './kit.js';
import type { ButtonProps, CalendarMonth, CardItem, FieldOpts, Kit, LayoutProps } from './kit.js';
import { attrs, esc, formatDate, hash } from './shared.js';

const hook = (name: string) => ` data-cmp-hook="${esc(name)}"`;

const required = (f: FieldSpec) =>
  f.required ? '<span class="cmp-form-field__required" aria-hidden="true"> *</span>' : '';

function msgAttrs(f: FieldSpec) {
  return {
    'data-cmp-required-message': f.messages.required,
    'data-cmp-constraint-message': f.messages.invalid,
  };
}

function controlsAttr(o: FieldOpts) {
  if (!o.controls) return {};
  return { [o.controls.broken ? 'data-cmp-control' : 'data-cmp-controls']: o.controls.targetId };
}

function fieldId(formId: string, f: Pick<FieldSpec, 'key' | 'kind'>): string {
  const prefix = isTextLike(f.kind) || f.kind === 'textarea' ? 'form-text' : 'form-options';
  return `${prefix}-${hash(`${formId}:${f.key}`)}`;
}

function error(id: string) {
  return `<p class="cmp-form-field__error" id="${id}-error" hidden></p>`;
}

function hint(id: string, f: FieldSpec, o: FieldOpts) {
  const content = o.hintHtml ?? (f.hint ? esc(f.hint) : '');
  return content ? `<p class="cmp-form-text__help-message" id="${id}-hint">${content}</p>` : '';
}

function field(formId: string, f: FieldSpec, o: FieldOpts = {}): string {
  const id = fieldId(formId, f);
  const name = `./${f.key}`;
  const wrapperExtra = `${o.hidden ? ' hidden' : ''}${o.wrapperHook ? hook(o.wrapperHook) : ''}`;
  const describedBy = f.hint || o.hintHtml ? `${id}-hint` : undefined;
  const inputHook = o.inputHook ? hook(o.inputHook) : '';

  if (f.kind === 'radio') {
    const radios = (f.options ?? [])
      .map(
        (opt) =>
          `<label class="cmp-form-options__field-label"><input class="cmp-form-options__field cmp-form-options__field--radio" type="radio"${attrs(
            { name, value: opt.value, required: f.required === true, ...msgAttrs(f) },
          )}> <span class="cmp-form-options__field-description">${esc(opt.label)}</span></label>`,
      )
      .join('\n');
    return `<fieldset class="cmp-form-options cmp-form-options--radio cmp-form-field" id="${id}"${wrapperExtra}>
  <legend class="cmp-form-options__legend">${esc(f.label)}${required(f)}</legend>
  <div class="cmp-form-options__items">${radios}</div>
  ${error(id)}
</fieldset>`;
  }

  if (f.kind === 'checkbox') {
    return `<div class="cmp-form-options cmp-form-options--checkbox cmp-form-field"${wrapperExtra}>
  <label class="cmp-form-options__field-label" for="${id}"><input class="cmp-form-options__field cmp-form-options__field--checkbox" type="checkbox"${attrs(
    { id, name, value: 'true', required: f.required === true, ...msgAttrs(f) },
  )}${inputHook}> <span class="cmp-form-options__field-description">${esc(f.label)}</span>${required(f)}</label>
  ${error(id)}
</div>`;
  }

  if (f.kind === 'select') {
    const opts = [
      `<option value="">${esc(f.placeholder ?? 'Select an option')}</option>`,
      ...(f.options ?? []).map((opt) => `<option value="${esc(opt.value)}">${esc(opt.label)}</option>`),
    ].join('');
    return `<div class="cmp-form-options cmp-form-options--drop-down cmp-form-field"${wrapperExtra}>
  <label class="cmp-form-options__label" for="${id}">${esc(f.label)}${required(f)}</label>
  <select class="cmp-form-options__field cmp-form-options__field--drop-down"${attrs({
    id,
    name,
    required: f.required === true,
    disabled: o.disabled === true,
    'aria-describedby': describedBy,
    ...msgAttrs(f),
    ...controlsAttr(o),
  })}${inputHook}>${opts}</select>
  ${hint(id, f, o)}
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
      ? `<textarea class="cmp-form-text__textarea" rows="5"${attrs(common)}${inputHook}></textarea>`
      : `<input class="cmp-form-text__text"${attrs({ type: inputType(f.kind), ...common })}${inputHook}>`;
  return `<div class="cmp-form-text cmp-form-field" data-cmp-is="formText"${wrapperExtra}>
  <label class="cmp-form-text__label" for="${id}">${esc(f.label)}${required(f)}</label>
  ${control}
  ${hint(id, f, o)}
  ${error(id)}
</div>`;
}

function layout(p: LayoutProps): string {
  const nav = NAV.map((item) => {
    const active = item.href === p.path;
    return `<li class="cmp-navigation__item cmp-navigation__item--level-0${active ? ' cmp-navigation__item--active' : ''}"><a class="cmp-navigation__item-link" href="${item.href}"${active ? ' aria-current="page"' : ''}>${esc(item.label)}</a></li>`;
  }).join('\n');
  const footer = footerLinks(p.bugs)
    .map(
      (col) => `<div class="cmp-footer__column"><h2 class="cmp-footer__heading">${esc(col.heading)}</h2><ul class="cmp-footer__list">${col.links
        .map((l) => `<li><a class="cmp-footer__link" href="${esc(l.href)}">${esc(l.label)}</a></li>`)
        .join('')}</ul></div>`,
    )
    .join('\n');
  const description = p.bugs['missing-meta-description']
    ? ''
    : `<meta name="description" content="${esc(p.description)}">`;
  return `<!DOCTYPE html>
<html lang="en-IN" data-site-theme="classic">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.title)} | ${esc(SITE.name)}</title>
${description}
<meta property="og:title" content="${esc(p.title)} | ${esc(SITE.name)}">
<meta property="og:type" content="website">
<link rel="icon" href="/img/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/css/classic.css">
${SCRIPT_TAGS(p.scripts)}
</head>
<body class="page basicpage">
<a class="cmp-skip-link" href="#main-content">Skip to main content</a>
<div class="root responsivegrid"><div class="aem-Grid aem-Grid--12">
<header class="cmp-header experiencefragment">
  <div class="cmp-header__inner">
    <a class="cmp-header__brand" href="/">${LOGO_SVG}<span class="cmp-header__brand-name">${esc(SITE.name)}</span></a>
    <nav class="cmp-navigation" aria-label="Main"><ul class="cmp-navigation__group">
${nav}
    </ul></nav>
  </div>
</header>
<main class="cmp-main" id="main-content" tabindex="-1">
${p.body}
</main>
<footer class="cmp-footer experiencefragment">
  <div class="cmp-footer__inner">
${footer}
  </div>
  <p class="cmp-footer__copyright">© ${new Date().getFullYear()} ${esc(SITE.name)}. A fictional company for a QA demo. Call ${esc(SITE.phone)} or write to ${esc(SITE.email)}.</p>
</footer>
</div></div>
${p.inlineScript ? `<script>${p.inlineScript}</script>` : ''}
</body>
</html>`;
}

function button(p: ButtonProps): string {
  return `<button class="cmp-button cmp-button--${p.variant ?? 'primary'}" type="${p.type ?? 'button'}"${
    p.hook ? hook(p.hook) : ''
  }${p.disabled ? ' disabled' : ''}><span class="cmp-button__text">${esc(p.label)}</span></button>`;
}

function carousel(events: SiteEvent[]): string {
  const total = events.length;
  const slides = events
    .map(
      (e, i) => `<div class="cmp-carousel__item${i === 0 ? ' cmp-carousel__item--active' : ''}" role="group" aria-roledescription="slide" aria-label="${i + 1} of ${total}"${hook('slide')}${i === 0 ? '' : ' hidden'}>
      <div class="cmp-teaser cmp-teaser--featured">
        <div class="cmp-teaser__image"><img class="cmp-image__image" src="${e.image.src}" alt="${esc(e.image.alt)}" width="480" height="270"></div>
        <div class="cmp-teaser__content">
          <p class="cmp-teaser__pretitle">${esc(categoryLabel(e.category))}</p>
          <h3 class="cmp-teaser__title">${esc(e.title)}</h3>
          <p class="cmp-teaser__description"><time datetime="${e.date}">${esc(formatDate(e.date))}</time>, ${esc(e.time)}, ${esc(e.location)}</p>
          <a class="cmp-teaser__action-link" href="#event-${e.id}">Details for ${esc(e.title)}</a>
        </div>
      </div>
    </div>`,
    )
    .join('\n');
  const dots = events
    .map(
      (e, i) =>
        `<button type="button" class="cmp-carousel__indicator${i === 0 ? ' cmp-carousel__indicator--active' : ''}" data-index="${i}" aria-label="Show slide ${i + 1} of ${total}: ${esc(e.title)}"${i === 0 ? ' aria-current="true"' : ''}${hook('carousel-dot')}></button>`,
    )
    .join('');
  return `<section class="cmp-carousel" aria-roledescription="carousel" aria-label="Featured events"${hook('carousel')}>
  <div class="cmp-carousel__content" aria-live="off"${hook('carousel-track')}>
${slides}
  </div>
  <div class="cmp-carousel__actions">
    <button type="button" class="cmp-carousel__action cmp-carousel__action--previous"${hook('carousel-prev')}><span aria-hidden="true">‹ </span>Previous</button>
    <button type="button" class="cmp-carousel__action cmp-carousel__action--pause"${hook('carousel-toggle')}>Pause slide show</button>
    <button type="button" class="cmp-carousel__action cmp-carousel__action--next"${hook('carousel-next')}>Next<span aria-hidden="true"> ›</span></button>
  </div>
  <div class="cmp-carousel__indicators" role="group" aria-label="Choose a slide">${dots}</div>
</section>`;
}

function calendar(months: CalendarMonth[]): string {
  const heads = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
    .map((d) => `<th scope="col" abbr="${d}">${d.slice(0, 3)}</th>`)
    .join('');
  const tables = months
    .map((m, i) => {
      const rows = m.weeks
        .map(
          (week) =>
            `<tr>${week
              .map((day) => {
                if (!day) return '<td class="cmp-calendar__day cmp-calendar__day--outside"></td>';
                const has = day.events.length > 0;
                const list = has
                  ? `<ul class="cmp-calendar__events">${day.events
                      .map((e) => `<li><a href="#event-${e.id}">${esc(e.title)}</a></li>`)
                      .join('')}</ul>`
                  : '';
                return `<td class="cmp-calendar__day${has ? ' cmp-calendar__day--has-event' : ''}"><span class="cmp-calendar__date">${day.day}</span>${list}</td>`;
              })
              .join('')}</tr>`,
        )
        .join('\n');
      return `<table class="cmp-calendar__grid" data-month="${m.key}" data-label="${esc(m.label)}"${hook('calendar-month')}${i === 0 ? '' : ' hidden'}>
  <caption class="cmp-visually-hidden">${esc(m.label)}</caption>
  <thead><tr>${heads}</tr></thead>
  <tbody>${rows}</tbody>
</table>`;
    })
    .join('\n');
  return `<div class="cmp-calendar"${hook('calendar')}>
  <div class="cmp-calendar__header">
    <button type="button" class="cmp-button cmp-button--secondary"${hook('calendar-prev')} disabled><span class="cmp-button__text">Previous month</span></button>
    <h3 class="cmp-calendar__title" aria-live="polite"${hook('calendar-label')}>${esc(months[0]?.label ?? '')}</h3>
    <button type="button" class="cmp-button cmp-button--secondary"${hook('calendar-next')}><span class="cmp-button__text">Next month</span></button>
  </div>
${tables}
</div>`;
}

function filter(categories: Option[]): string {
  const buttons = [{ value: 'all', label: 'All events' }, ...categories]
    .map(
      (c) =>
        `<button type="button" class="cmp-filter__button" data-category="${esc(c.value)}" aria-pressed="${c.value === 'all'}"${hook('filter-button')}>${esc(c.label)}</button>`,
    )
    .join('');
  return `<div class="cmp-filter">
  <div class="cmp-filter__buttons" role="group" aria-label="Filter events by category">${buttons}</div>
  <p class="cmp-filter__status" role="status"${hook('filter-status')}></p>
</div>`;
}

function eventList(events: SiteEvent[]): string {
  const items = events
    .map(
      (e) => `<li class="cmp-list__item cmp-event" id="event-${e.id}" data-category="${e.category}"${hook('event-card')}>
    <article class="cmp-event__article">
      <img class="cmp-event__image" src="${e.image.src}" alt="${esc(e.image.alt)}" width="320" height="180" loading="lazy">
      <div class="cmp-event__body">
        <p class="cmp-event__category">${esc(categoryLabel(e.category))}</p>
        <h3 class="cmp-event__title">${esc(e.title)}</h3>
        <p class="cmp-event__meta"><time datetime="${e.date}">${esc(formatDate(e.date))}</time>, ${esc(e.time)}, ${esc(e.location)}</p>
        <p class="cmp-event__summary">${esc(e.summary)}</p>
      </div>
    </article>
  </li>`,
    )
    .join('\n');
  return `<ul class="cmp-list cmp-event-list"${hook('event-list')}>
${items}
</ul>`;
}

function videoBanner(p: { title: string; text: string; cta: { href: string; label: string }; level: 1 | 2 }): string {
  const h = `h${p.level}`;
  return `<section class="cmp-video-banner" aria-label="Video banner" aria-describedby="video-banner-keys" tabindex="0"${hook('video-banner')}>
  <video class="cmp-video-banner__video" muted loop playsinline preload="metadata" poster="/media/banner-poster.jpg"${hook('video')}>
    <source src="/media/banner.webm" type="video/webm">
    <track kind="captions" src="/media/banner.vtt" srclang="en" label="English">
  </video>
  <div class="cmp-video-banner__content">
    <${h} class="cmp-video-banner__title">${esc(p.title)}</${h}>
    <p class="cmp-video-banner__text">${esc(p.text)}</p>
    <a class="cmp-button cmp-button--primary" href="${p.cta.href}"><span class="cmp-button__text">${esc(p.cta.label)}</span></a>
  </div>
  <div class="cmp-video-banner__controls" role="group" aria-label="Video controls">
    <button type="button" class="cmp-video-banner__control"${hook('video-play')}>Play video</button>
    <button type="button" class="cmp-video-banner__control"${hook('video-mute')}>Unmute</button>
    <button type="button" class="cmp-video-banner__control" aria-pressed="false"${hook('video-captions')}>Captions</button>
  </div>
  <p class="cmp-visually-hidden" id="video-banner-keys">Keyboard shortcuts: K or Space plays and pauses, M mutes and unmutes, C turns captions on and off.</p>
  <p class="cmp-visually-hidden" role="status"${hook('video-status')}></p>
</section>`;
}

export const classic: Kit = {
  name: 'classic',
  hook,
  fieldId,
  layout,
  field,
  button,
  carousel,
  calendar,
  filter,
  eventList,
  videoBanner,
  pageHeader: (p) => `<div class="cmp-page-header">
  <div class="cmp-title"><h1 class="cmp-title__text">${esc(p.title)}</h1></div>
  ${p.intro ? `<div class="cmp-text"><p>${esc(p.intro)}</p></div>` : ''}
</div>`,
  section: (p) => `<section class="cmp-container cmp-section">
  ${p.title ? `<div class="cmp-title"><h2 class="cmp-title__text">${esc(p.title)}</h2></div>` : ''}
  ${p.intro ? `<div class="cmp-text"><p>${esc(p.intro)}</p></div>` : ''}
  ${p.body}
</section>`,
  prose: (html) => `<div class="cmp-text">${html}</div>`,
  cards: (items: CardItem[]) => `<div class="cmp-list cmp-teaser-list"><ul class="cmp-list__items">
${items
  .map(
    (c) => `<li class="cmp-teaser">
  <h3 class="cmp-teaser__title">${esc(c.title)}</h3>
  <p class="cmp-teaser__description">${esc(c.text)}</p>
  ${c.link ? `<a class="cmp-teaser__action-link" href="${c.link.href}">${esc(c.link.label)}</a>` : ''}
</li>`,
  )
  .join('\n')}
</ul></div>`,
  mediaText: (p) => `<div class="cmp-image-text">
  <div class="cmp-image"><img class="cmp-image__image"${attrs({ src: p.img.src, alt: p.img.alt, width: 560, height: 315, loading: 'lazy' })}></div>
  <div class="cmp-image-text__content"><h2 class="cmp-title__text">${esc(p.title)}</h2><p>${esc(p.text)}</p></div>
</div>`,
  form: (p) => `<div class="cmp-form-container">
<form class="cmp-form" id="${p.id}" aria-label="${esc(p.label)}" method="post" action="#" novalidate${hook(p.hook)}>
${p.body}
</form>
</div>`,
  hidden: (name, value) => `<input type="hidden" name="./${esc(name)}" value="${esc(value)}">`,
  actions: (buttons) => `<div class="cmp-form-button-group">${buttons.join('')}</div>`,
  formAlert: () => `<div class="cmp-form__alert" role="alert"${hook('form-alert')} hidden></div>`,
  panel: (p) => `<div class="cmp-panel"${hook(p.hook)}${p.hidden ? ' hidden' : ''}>
  <h2 class="cmp-panel__title" tabindex="-1">${esc(p.title)}</h2>
  <div class="cmp-panel__body">${p.body}</div>
</div>`,
  stepper: (steps) => `<ol class="cmp-progress-bar" aria-label="Booking progress"${hook('stepper')}>
${steps
  .map(
    (s, i) =>
      `<li class="cmp-progress-bar__step${i === 0 ? ' cmp-progress-bar__step--current' : ''}" data-step="${i + 1}"${i === 0 ? ' aria-current="step"' : ''}${hook('stepper-item')}><span class="cmp-progress-bar__number">${i + 1}</span> <span class="cmp-progress-bar__label">${esc(s)}</span></li>`,
  )
  .join('\n')}
</ol>`,
  step: (p) => `<div class="cmp-form-step" data-step="${p.n}"${hook('step')}${p.hidden ? ' hidden' : ''}>
  <h2 class="cmp-form-step__title" tabindex="-1">Step ${p.n} of 3: ${esc(p.title)}</h2>
  ${p.body}
</div>`,
};
