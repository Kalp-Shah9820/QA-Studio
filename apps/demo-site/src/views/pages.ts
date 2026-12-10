/** Every page, composed once from the theme kit. Content is identical across themes; markup is not. */
import type { BugFlags } from '../bugs.js';
import {
  BOOKING_STEPS,
  bookingFields,
  buildEvents,
  contactFields,
  enquiryFields,
  EVENT_CATEGORIES,
  HOME_IMAGE,
  isoDate,
  OTP_FIELD,
  SITE,
} from '../content.js';
import type { FieldSpec, SiteEvent } from '../content.js';
import type { CalendarMonth, Kit } from './kit.js';
import { esc } from './shared.js';

export interface PageCtx {
  kit: Kit;
  bugs: BugFlags;
  captcha: { token: string; code: string };
  today: Date;
}

export interface RenderedPage {
  status: number;
  html: string;
}

function fieldsHtml(kit: Kit, formId: string, fields: FieldSpec[], ctx: PageCtx): string {
  return fields
    .map((f) => {
      switch (f.key) {
        case 'state': {
          const city = fields.find((x) => x.key === 'city');
          return kit.field(formId, f, {
            controls: city
              ? { targetId: kit.fieldId(formId, city), broken: ctx.bugs['city-never-enables'] }
              : undefined,
          });
        }
        case 'city':
          return kit.field(formId, f, { disabled: true });
        case 'hasReferral':
          return kit.field(formId, f, { inputHook: 'referral-toggle' });
        case 'referralCode':
          return kit.field(formId, f, { hidden: true, wrapperHook: 'referral-field' });
        case 'captcha':
          return kit.field(formId, f, {
            hintHtml: `Code: <strong class="captcha-code">${esc(ctx.captcha.code)}</strong>`,
          });
        default:
          return kit.field(formId, f);
      }
    })
    .join('\n');
}

function home(ctx: PageCtx): string {
  const { kit } = ctx;
  return [
    kit.videoBanner({
      level: 1,
      title: 'Clean energy for every rooftop',
      text: 'Nimbus designs, installs and looks after rooftop solar, home batteries and the rest of your home.',
      cta: { href: '/service-enquiry', label: 'Get a free solar quote' },
    }),
    kit.section({
      title: 'What we do',
      intro: 'One team for your roof, your power and your repairs.',
      body: kit.cards([
        {
          title: 'Rooftop solar',
          text: 'Panels sized to your bill, installed in a day, with 25-year performance cover.',
          link: { href: '/service-enquiry', label: 'Request a solar quote' },
        },
        {
          title: 'Home visits',
          text: 'Electricians, plumbers and roofers who arrive in the slot you choose.',
          link: { href: '/booking', label: 'Book a home visit' },
        },
        {
          title: 'Learn with us',
          text: 'Free workshops, webinars and open days at our experience centre.',
          link: { href: '/events', label: 'See upcoming events' },
        },
      ]),
    }),
    kit.section({
      body: kit.mediaText({
        img: { src: HOME_IMAGE.src, alt: ctx.bugs['image-without-alt'] ? null : HOME_IMAGE.alt },
        title: 'Installed by our own team',
        text: 'Every installation is surveyed, fitted and checked by trained Nimbus technicians, never subcontracted.',
      }),
    }),
  ].join('\n');
}

function contact(ctx: PageCtx): string {
  const { kit } = ctx;
  const formId = 'contact';
  return [
    kit.pageHeader({
      title: 'Contact us',
      intro: 'Questions about solar, a repair or your bill? Send us a message and we will reply within one working day.',
    }),
    kit.section({
      body: kit.form({
        id: formId,
        label: 'Contact us',
        hook: 'contact-form',
        body: [
          kit.formAlert(),
          fieldsHtml(kit, formId, contactFields(ctx.bugs), ctx),
          kit.actions([kit.button({ label: 'Send message', type: 'submit' })]),
        ].join('\n'),
      }),
    }),
  ].join('\n');
}

function thankYou(ctx: PageCtx): string {
  const { kit } = ctx;
  return [
    kit.pageHeader({
      title: 'Thank you for contacting us',
      intro: 'We have received your message and will reply within one working day.',
    }),
    kit.section({ body: kit.prose('<p><a href="/">Back to the home page</a></p>') }),
  ].join('\n');
}

function serviceEnquiry(ctx: PageCtx): string {
  const { kit } = ctx;
  const formId = 'enquiry';
  const enquiryForm = kit.form({
    id: formId,
    label: 'Solar quote enquiry',
    hook: 'enquiry-form',
    body: [
      kit.formAlert(),
      fieldsHtml(kit, formId, enquiryFields(ctx.bugs), ctx),
      kit.hidden('captchaToken', ctx.captcha.token),
      kit.actions([kit.button({ label: 'Continue', type: 'submit' })]),
    ].join('\n'),
  });
  const otpForm = kit.form({
    id: 'otp',
    label: 'Verify your mobile number',
    hook: 'otp-form',
    body: [
      kit.field('otp', OTP_FIELD),
      kit.actions([
        kit.button({ label: 'Verify', type: 'submit' }),
        kit.button({ label: 'Resend code', variant: 'secondary', hook: 'otp-resend', disabled: true }),
      ]),
    ].join('\n'),
  });
  return [
    kit.pageHeader({
      title: 'Get a free solar quote',
      intro: 'Tell us about your home and your electricity bill. We will verify your mobile number and call you with a quote.',
    }),
    kit.section({
      body: [
        enquiryForm,
        kit.panel({
          hook: 'otp-panel',
          title: 'Verify your mobile number',
          hidden: true,
          body: `<p${kit.hook('otp-message')}></p>\n${otpForm}`,
        }),
        kit.panel({
          hook: 'success-panel',
          title: 'Thank you! Your enquiry is confirmed.',
          hidden: true,
          body: `<p${kit.hook('success-text')}></p><p><a href="/">Back to the home page</a></p>`,
        }),
      ].join('\n'),
    }),
  ].join('\n');
}

function booking(ctx: PageCtx): string {
  const { kit } = ctx;
  const formId = 'booking';
  const fields = bookingFields(ctx.bugs, ctx.today);
  const stepFields = (n: number) => fieldsHtml(kit, formId, fields.filter((f) => f.step === n), ctx);
  const next = kit.button({ label: 'Next', hook: 'step-next' });
  const back = kit.button({ label: 'Back', variant: 'secondary', hook: 'step-back' });
  const steps = [
    kit.step({ n: 1, title: BOOKING_STEPS[0], hidden: false, body: stepFields(1) + kit.actions([next]) }),
    kit.step({ n: 2, title: BOOKING_STEPS[1], hidden: true, body: stepFields(2) + kit.actions([back, next]) }),
    kit.step({
      n: 3,
      title: BOOKING_STEPS[2],
      hidden: true,
      body:
        stepFields(3) +
        `<div class="booking-review"><h3>Your booking so far</h3><dl${kit.hook('review')}></dl></div>` +
        kit.actions([back, kit.button({ label: 'Confirm booking', type: 'submit' })]),
    }),
  ];
  return [
    kit.pageHeader({
      title: 'Book a home visit',
      intro: 'Three short steps: choose a service and slot, tell us where, then confirm your details.',
    }),
    kit.section({
      body: [
        kit.stepper(BOOKING_STEPS),
        kit.form({
          id: formId,
          label: 'Book a home visit',
          hook: 'booking-form',
          body: [kit.formAlert(), ...steps].join('\n'),
        }),
        kit.panel({
          hook: 'success-panel',
          title: 'Your visit is booked',
          hidden: true,
          body: `<p${kit.hook('success-text')}></p><p><a href="/">Back to the home page</a></p>`,
        }),
      ].join('\n'),
    }),
  ].join('\n');
}

export function buildMonths(today: Date, events: SiteEvent[], count = 3): CalendarMonth[] {
  const months: CalendarMonth[] = [];
  for (let i = 0; i < count; i++) {
    const first = new Date(today.getFullYear(), today.getMonth() + i, 1);
    const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const lead = (first.getDay() + 6) % 7; // Monday = 0
    const cells: CalendarMonth['weeks'][number] = Array.from({ length: lead }, () => null);
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = isoDate(new Date(first.getFullYear(), first.getMonth(), d));
      cells.push({ day: d, iso, events: events.filter((e) => e.date === iso) });
    }
    while (cells.length % 7 !== 0) cells.push(null);
    const weeks: CalendarMonth['weeks'] = [];
    for (let w = 0; w < cells.length; w += 7) weeks.push(cells.slice(w, w + 7));
    months.push({
      key: `${first.getFullYear()}-${String(first.getMonth() + 1).padStart(2, '0')}`,
      label: first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }),
      weeks,
    });
  }
  return months;
}

function events(ctx: PageCtx): string {
  const { kit } = ctx;
  const all = buildEvents(ctx.today);
  return [
    kit.pageHeader({
      title: 'Events',
      intro: 'Workshops, webinars and open days to help you get the most from solar and your home.',
    }),
    kit.section({ title: 'Featured events', body: kit.carousel(all.filter((e) => e.featured)) }),
    kit.section({ title: 'Event calendar', body: kit.calendar(buildMonths(ctx.today, all)) }),
    kit.section({ title: 'All events', body: kit.filter(EVENT_CATEGORIES) + kit.eventList(all) }),
  ].join('\n');
}

function videoBannerPage(ctx: PageCtx): string {
  const { kit } = ctx;
  return [
    kit.pageHeader({
      title: 'Our story in 12 seconds',
      intro: 'A short look at how Nimbus works. Use the buttons, or focus the banner and use the keyboard, to control the video.',
    }),
    kit.section({
      body: kit.videoBanner({
        level: 2,
        title: 'Clean energy for every rooftop',
        text: 'Survey, install, support: one team from first call to final check.',
        cta: { href: '/service-enquiry', label: 'Get a free solar quote' },
      }),
    }),
  ].join('\n');
}

function textPage(kit: Kit, title: string, intro: string, paragraphs: string[]): string {
  return [
    kit.pageHeader({ title, intro }),
    kit.section({ body: kit.prose(paragraphs.map((p) => `<p>${esc(p)}</p>`).join('\n')) }),
  ].join('\n');
}

interface PageDef {
  path: string;
  title: string;
  description: string;
  scripts?: string[];
  body: (ctx: PageCtx) => string;
  inlineScript?: (ctx: PageCtx) => string | undefined;
}

export const PAGES: Record<string, PageDef> = {
  home: {
    path: '/',
    title: 'Rooftop solar and home services',
    description: `${SITE.name} installs rooftop solar and home batteries and fixes roofs, wiring and plumbing.`,
    scripts: ['video'],
    body: home,
  },
  contact: {
    path: '/contact',
    title: 'Contact us',
    description: `Send ${SITE.name} a message about solar, repairs or billing. We reply within one working day.`,
    scripts: ['form-core', 'contact'],
    body: contact,
  },
  thankYou: {
    path: '/thank-you',
    title: 'Thank you',
    description: 'Your message has been sent. We will reply within one working day.',
    body: thankYou,
  },
  serviceEnquiry: {
    path: '/service-enquiry',
    title: 'Get a free solar quote',
    description: 'Request a free rooftop solar quote. Tell us about your home and bill and we will call you back.',
    scripts: ['form-core', 'enquiry'],
    body: serviceEnquiry,
  },
  booking: {
    path: '/booking',
    title: 'Book a home visit',
    description: 'Book a Nimbus technician for solar, battery, roof, electrical or plumbing work in three steps.',
    scripts: ['form-core', 'booking'],
    body: booking,
  },
  events: {
    path: '/events',
    title: 'Events',
    description: 'Free solar workshops, webinars, open houses and community days from Nimbus Home Services.',
    scripts: ['events'],
    body: events,
    inlineScript: (ctx) =>
      ctx.bugs['console-error-on-events']
        ? `console.error("EventFeed: could not parse date for event 'net-metering' (Invalid Date)");`
        : undefined,
  },
  videoBanner: {
    path: '/video-banner',
    title: 'Our story in 12 seconds',
    description: 'Watch a 12-second video about how Nimbus surveys, installs and supports rooftop solar.',
    scripts: ['video'],
    body: videoBannerPage,
  },
  about: {
    path: '/about',
    title: 'About us',
    description: `${SITE.name} is a fictional home services company created for a QA automation demo.`,
    body: (ctx) =>
      textPage(ctx.kit, 'About us', 'Rooftop solar and home repairs, done properly.', [
        `${SITE.name} is a fictional company. This website exists to demonstrate automated testing and contains no real customer data.`,
        'Our imaginary team of surveyors, installers, electricians and plumbers works across five states.',
      ]),
  },
  privacy: {
    path: '/privacy',
    title: 'Privacy policy',
    description: `How ${SITE.name} handles the details you send through this demo website.`,
    body: (ctx) =>
      textPage(ctx.kit, 'Privacy policy', 'This is a demo website. Nothing you enter is stored beyond the running server.', [
        'Form submissions are kept in memory only and are lost when the demo server restarts.',
        'No cookies are used except one that remembers the site theme you chose.',
      ]),
  },
  terms: {
    path: '/terms',
    title: 'Terms of use',
    description: `Terms of use for the ${SITE.name} demo website.`,
    body: (ctx) =>
      textPage(ctx.kit, 'Terms of use', 'This website is provided for testing and teaching only.', [
        'Quotes, bookings and events shown here are fictional and create no obligations.',
      ]),
  },
};

export function renderPage(key: keyof typeof PAGES, ctx: PageCtx): string {
  const def = PAGES[key];
  if (!def) throw new Error(`Unknown page ${String(key)}`);
  return ctx.kit.layout({
    title: def.title,
    description: def.description,
    path: def.path,
    bugs: ctx.bugs,
    scripts: def.scripts,
    body: def.body(ctx),
    inlineScript: def.inlineScript?.(ctx),
  });
}

export function renderNotFound(ctx: PageCtx, path: string): string {
  return ctx.kit.layout({
    title: 'Page not found',
    description: 'The page you were looking for could not be found.',
    path,
    bugs: ctx.bugs,
    body: textPage(ctx.kit, 'Page not found', 'Sorry, we could not find that page.', [
      'Check the address, or use the menu to find what you need.',
    ]).concat(ctx.kit.section({ body: ctx.kit.prose('<p><a href="/">Go to the home page</a></p>') })),
  });
}
