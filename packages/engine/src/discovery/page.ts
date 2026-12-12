/**
 * Page discovery (spec §5.2, page mode): meta, headings, landmarks, links (with HTTP status),
 * images, media, console errors, failed requests, components and responsive views.
 * Also run for form pages, so every evidence file has the page facts.
 */
import { located } from './driver.js';
import type { Driver } from './driver.js';
import type { RawCandidate } from './locators.js';
import { parseConsoleMessages, parseNetworkRequests } from '../mcp/result.js';
import type { ComponentEvidence, ImageEvidence, LinkEvidence, MediaEvidence, PageEvidence } from './types.js';

interface RawPage {
  url: string;
  title: string;
  lang: string | null;
  meta: PageEvidence['meta'];
  headings: { level: number; text: string; visible: boolean; landmark: string | null }[];
  landmarks: { role: string; name: string | null }[];
  skipLink: PageEvidence['skipLink'];
  links: {
    text: string;
    href: string;
    url: string;
    rel: string | null;
    target: string | null;
    landmark: string | null;
    visible: boolean;
    hashTargetFound: boolean | null;
  }[];
  images: {
    src: string;
    alt: string | null;
    role: string | null;
    width: string | null;
    height: string | null;
    loading: string | null;
    complete: boolean;
    naturalWidth: number;
    landmark: string | null;
  }[];
  media: (Omit<MediaEvidence, 'locators' | 'best'> & { ref: string; candidates: RawCandidate[] })[];
  performance: PageEvidence['performance'];
  documentHeight: number;
}

interface RawControl {
  ref: string;
  tag: string;
  role: string | null;
  name: string;
  type: string | null;
  visible: boolean;
  disabled: boolean;
  href: string | null;
  hook: string | null;
  aria: Record<string, string | null>;
  options: { value: string; label: string }[] | null;
  candidates: RawCandidate[];
}

export interface RawComponent {
  ref: string;
  tag: string;
  role: string | null;
  roleDescription: string | null;
  name: string | null;
  hook: string | null;
  classes: string[];
  data: Record<string, string>;
  heading: string | null;
  sectionHeading: string | null;
  visible: boolean;
  tabIndex: string | null;
  describedBy: string | null;
  candidates: RawCandidate[];
  controls: RawControl[];
  liveRegions: { role: string | null; ariaLive: string | null; text: string; candidates: RawCandidate[] }[];
  counts: Record<string, number>;
  slides: { name: string | null; visible: boolean }[];
  tables: { caption: string; visible: boolean; columns: string[] }[];
}

/** A short kind for a component, from its ARIA description, hooks, classes and content. Pure. */
export function componentKind(c: Pick<RawComponent, 'roleDescription' | 'hook' | 'classes' | 'name' | 'counts' | 'controls' | 'tag'>): string {
  const words = [c.roleDescription ?? '', c.hook ?? '', ...c.classes, c.name ?? ''].join(' ').toLowerCase();
  if (/carousel|slider|slideshow/.test(words) || (c.counts.slides ?? 0) > 1) return 'carousel';
  if ((c.counts.videos ?? 0) > 0 || /video/.test(words)) return 'video-banner';
  if (/calendar/.test(words)) return 'calendar';
  if (/filter/.test(words) || c.controls.some((x) => x.aria.pressed !== null && x.aria.pressed !== undefined && /filter|categor/.test(words))) return 'filter';
  if (/tabs?\b|tablist/.test(words)) return 'tabs';
  if (/accordion/.test(words)) return 'accordion';
  if (/hero|banner/.test(words)) return 'banner';
  if ((c.counts.listItems ?? 0) >= 2 && /list|cards?|grid/.test(words)) return 'list';
  if (c.controls.some((x) => x.tag === 'select')) return 'filter';
  if ((c.counts.listItems ?? 0) >= 2) return 'list';
  return 'component';
}

async function httpStatus(url: string): Promise<number | null> {
  for (const method of ['HEAD', 'GET'] as const) {
    try {
      const res = await fetch(url, { method, redirect: 'follow', signal: AbortSignal.timeout(8000) });
      if (method === 'HEAD' && (res.status === 405 || res.status === 501)) continue;
      if (method === 'GET') await res.body?.cancel();
      return res.status;
    } catch {
      /* try GET, then give up */
    }
  }
  return null;
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

function withoutHash(u: string): string {
  try {
    const x = new URL(u);
    x.hash = '';
    return x.toString();
  } catch {
    return u;
  }
}

export interface PageContext {
  pageUrl: string;
  /** Viewports for the responsive check, besides the default one. */
  viewports: { width: number; height: number }[];
  defaultViewport: { width: number; height: number };
  /** Take element screenshots of components. */
  componentShots: boolean;
}

export async function discoverPage(d: Driver, ctx: PageContext): Promise<{ page: PageEvidence; components: ComponentEvidence[] }> {
  d.phase('page:inventory');
  await d.waitIdle(5000, 500);
  const raw = await d.qa<RawPage>('pageInfo');
  await d.screenshot('page', 'Full page', 'page');
  await d.snapshot('page');

  // Links: one entry per distinct href, with internal ones checked over HTTP.
  d.phase('page:links');
  const byHref = new Map<string, LinkEvidence>();
  for (const l of raw.links) {
    const key = `${l.href}\u0000${l.text}`;
    const existing = byHref.get(key);
    if (existing) {
      existing.count += 1;
      continue;
    }
    byHref.set(key, {
      text: l.text,
      href: l.href,
      url: l.url,
      internal: sameOrigin(l.url, ctx.pageUrl),
      landmark: l.landmark,
      count: 1,
      status: null,
      ok: null,
      hashTargetFound: l.hashTargetFound,
    });
  }
  const statusCache = new Map<string, number | null>();
  for (const link of byHref.values()) {
    if (/^(mailto|tel|javascript):/i.test(link.href)) {
      link.note = 'not an HTTP link';
      continue;
    }
    if (!link.internal) {
      link.note = 'external: not requested';
      continue;
    }
    const target = withoutHash(link.url);
    if (!statusCache.has(target)) statusCache.set(target, await httpStatus(target));
    link.status = statusCache.get(target) ?? null;
    link.ok = link.status !== null && link.status < 400 && link.hashTargetFound !== false;
    if (link.href === '') link.note = 'empty href: points to the current page';
  }

  d.phase('page:images');
  const images: ImageEvidence[] = [];
  for (const img of raw.images) {
    // Like links: only the site's own images are requested. An external image keeps the browser's own
    // load result (`loaded`) and gets a note instead of an HTTP status.
    const external = !!img.src && !/^data:/i.test(img.src) && !sameOrigin(img.src, ctx.pageUrl);
    if (!external && !statusCache.has(img.src)) {
      statusCache.set(img.src, img.src && !/^data:/i.test(img.src) ? await httpStatus(img.src) : null);
    }
    images.push({
      src: img.src,
      alt: img.alt,
      decorative: img.alt === '' || img.role === 'presentation' || img.role === 'none',
      width: img.width,
      height: img.height,
      loading: img.loading,
      landmark: img.landmark,
      status: external ? null : (statusCache.get(img.src) ?? null),
      loaded: img.complete && img.naturalWidth > 0,
      ...(external ? { note: 'external: not requested' } : {}),
    });
  }
  const media: MediaEvidence[] = raw.media.map(({ candidates, ref: _ref, ...m }) => ({ ...m, ...located(candidates) }));

  // Console errors and failed requests, as the MCP recorded them since the page loaded.
  const consoleLines = await d.session.call('browser_console_messages', { level: 'warning' }).then(
    (r) => parseConsoleMessages(r.text),
    () => [],
  );
  const network = await d.session.call('browser_network_requests', { static: true }).then(
    (r) => parseNetworkRequests(r.text),
    () => [],
  );

  d.phase('page:components');
  const rawComponents = await d.qa<RawComponent[]>('components');
  const components: ComponentEvidence[] = [];
  for (const c of rawComponents) {
    const kind = componentKind(c);
    const shot =
      ctx.componentShots && c.visible
        ? await d.screenshot(`component-${kind}`, `Component: ${c.name ?? c.heading ?? kind}`, 'components', { ref: c.ref })
        : null;
    components.push({
      kind,
      name: c.name,
      heading: c.heading,
      sectionHeading: c.sectionHeading,
      role: c.role,
      roleDescription: c.roleDescription,
      describedBy: c.describedBy,
      focusable: c.tabIndex === '0',
      controls: c.controls.map((x) => ({
        tag: x.tag,
        role: x.role,
        name: x.name,
        visible: x.visible,
        disabled: x.disabled,
        href: x.href,
        aria: x.aria,
        options: x.options,
        ...located(x.candidates),
      })),
      liveRegions: c.liveRegions.map((l) => ({ role: l.role, ariaLive: l.ariaLive, text: l.text, ...located(l.candidates) })),
      counts: c.counts,
      slides: c.slides,
      tables: c.tables,
      screenshot: shot,
      ...located(c.candidates),
    });
    d.session.emit({ type: 'finding', message: `Component: ${kind}${c.name ? ` "${c.name}"` : ''} (${c.controls.length} controls)` });
  }

  // Responsive views: resize, measure horizontal scrolling, screenshot, restore.
  d.phase('page:responsive');
  const responsive: PageEvidence['responsive'] = [];
  for (const vp of ctx.viewports) {
    try {
      await d.session.call('browser_resize', vp);
      await d.waitIdle(2000, 300);
      const m = await d.session.evaluate<{ sw: number; cw: number }>(
        '() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })',
      );
      const shot = await d.screenshot(`viewport-${vp.width}x${vp.height}`, `Viewport ${vp.width}×${vp.height}`, 'responsive');
      responsive.push({ ...vp, screenshot: shot, horizontalScroll: (m?.sw ?? 0) > (m?.cw ?? 0) + 1 });
    } catch (err) {
      d.warn(`Responsive check at ${vp.width}x${vp.height} failed: ${(err as Error).message}`);
    }
  }
  if (ctx.viewports.length) await d.session.call('browser_resize', ctx.defaultViewport).catch(() => undefined);

  const page: PageEvidence = {
    url: raw.url,
    title: raw.title,
    lang: raw.lang,
    meta: raw.meta,
    headings: raw.headings.map(({ level, text, visible, landmark }) => ({ level, text, visible, landmark })),
    landmarks: raw.landmarks.map(({ role, name }) => ({ role, name })),
    skipLink: raw.skipLink,
    links: [...byHref.values()],
    images,
    media,
    console: consoleLines.filter((l) => l.level === 'error' || l.level === 'warning'),
    failedRequests: network.filter((n) => n.status !== null && n.status >= 400).map(({ method, url, status }) => ({ method, url, status })),
    performance: raw.performance,
    responsive,
  };
  return { page, components };
}
