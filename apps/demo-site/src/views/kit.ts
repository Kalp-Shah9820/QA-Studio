import type { BugFlags } from '../bugs.js';
import type { FieldSpec, Option, SiteEvent } from '../content.js';
import type { ThemeName } from '../theme.js';

export interface Link {
  href: string;
  label: string;
}

export interface LayoutProps {
  title: string;
  description: string;
  path: string;
  body: string;
  bugs: BugFlags;
  scripts?: string[];
  inlineScript?: string;
}

export interface FieldOpts {
  /** Wrapper starts hidden (conditional field). */
  hidden?: boolean;
  /** Control starts disabled (dependent field). */
  disabled?: boolean;
  /** This select controls another field (state → city). `broken` writes a misspelled hook attribute. */
  controls?: { targetId: string; broken: boolean };
  inputHook?: string;
  wrapperHook?: string;
  /** Trusted HTML shown as the hint (used by the captcha). */
  hintHtml?: string;
}

export interface CardItem {
  title: string;
  text: string;
  link?: Link;
}

export interface ButtonProps {
  label: string;
  type?: 'submit' | 'button';
  variant?: 'primary' | 'secondary';
  hook?: string;
  disabled?: boolean;
}

export interface CalendarDay {
  day: number;
  iso: string;
  events: SiteEvent[];
}

export interface CalendarMonth {
  key: string;
  label: string;
  /** Weeks start on Monday; null = padding day outside the month. */
  weeks: (CalendarDay | null)[][];
}

/** Everything a page needs; each theme renders it with its own markup and class names. */
export interface Kit {
  name: ThemeName;
  /** Attribute(s) that mark an element for the site's own JavaScript. */
  hook(name: string): string;
  fieldId(formId: string, f: Pick<FieldSpec, 'key' | 'kind'>): string;
  layout(p: LayoutProps): string;
  pageHeader(p: { title: string; intro?: string }): string;
  section(p: { title?: string; intro?: string; body: string }): string;
  prose(html: string): string;
  cards(items: CardItem[]): string;
  mediaText(p: { img: { src: string; alt: string | null }; title: string; text: string }): string;
  form(p: { id: string; label: string; body: string; hook: string }): string;
  field(formId: string, f: FieldSpec, o?: FieldOpts): string;
  hidden(name: string, value: string): string;
  button(p: ButtonProps): string;
  actions(buttons: string[]): string;
  formAlert(): string;
  panel(p: { hook: string; title: string; body: string; hidden?: boolean }): string;
  stepper(steps: readonly string[]): string;
  step(p: { n: number; title: string; body: string; hidden: boolean }): string;
  carousel(events: SiteEvent[]): string;
  calendar(months: CalendarMonth[]): string;
  filter(categories: Option[]): string;
  eventList(events: SiteEvent[]): string;
  videoBanner(p: { title: string; text: string; cta: Link; level: 1 | 2 }): string;
}

export const NAV: Link[] = [
  { href: '/', label: 'Home' },
  { href: '/service-enquiry', label: 'Get a solar quote' },
  { href: '/booking', label: 'Book a visit' },
  { href: '/events', label: 'Events' },
  { href: '/contact', label: 'Contact us' },
];

export function footerLinks(bugs: BugFlags): { heading: string; links: Link[] }[] {
  return [
    {
      heading: 'Company',
      links: [
        { href: '/about', label: 'About us' },
        { href: '/events', label: 'Events' },
        { href: '/video-banner', label: 'Our story in 12 seconds' },
        { href: '/contact', label: 'Contact us' },
      ],
    },
    {
      heading: 'Legal',
      links: [
        { href: bugs['broken-footer-link'] ? '/privacy-polcy' : '/privacy', label: 'Privacy policy' },
        { href: '/terms', label: 'Terms of use' },
      ],
    },
    {
      heading: 'Site theme',
      links: [
        { href: '?theme=classic', label: 'Classic theme' },
        { href: '?theme=modern', label: 'Modern theme' },
      ],
    },
  ];
}

export const SCRIPT_TAGS = (scripts: string[] = []) =>
  scripts.map((s) => `<script src="/js/${s}.js" defer></script>`).join('\n');
