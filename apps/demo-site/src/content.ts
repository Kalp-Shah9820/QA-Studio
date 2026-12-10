/**
 * Site content shared by both themes. Field definitions, labels and messages live here once;
 * each theme renders them with its own markup. The server validates with the same definitions.
 */
import type { BugFlags } from './bugs.js';

export const SITE = {
  name: 'Nimbus Home Services',
  shortName: 'Nimbus',
  tagline: 'Rooftop solar and home repairs, done properly.',
  phone: '1800 000 0000',
  email: 'hello@nimbus-home.example',
} as const;

export interface Option {
  value: string;
  label: string;
}

export type FieldKind =
  | 'text'
  | 'email'
  | 'tel'
  | 'number'
  | 'date'
  | 'select'
  | 'radio'
  | 'checkbox'
  | 'textarea';

export interface FieldSpec {
  /** Canonical field key. Classic theme posts it as "./key", modern as "key". */
  key: string;
  kind: FieldKind;
  label: string;
  required?: boolean;
  /** HTML pattern (anchored), written to be valid under the browser's `v` regex flag. */
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  min?: string;
  max?: string;
  options?: Option[];
  placeholder?: string;
  hint?: string;
  autocomplete?: string;
  inputMode?: string;
  /** Only shown (and validated) when this checkbox key is checked. */
  conditionalOn?: string;
  /** Select whose options are loaded after this other select has a value. */
  dependsOn?: string;
  /** Booking form step (1-3). */
  step?: number;
  messages: { required?: string; invalid?: string };
}

export const PATTERNS = {
  name: "[A-Za-z][A-Za-z .'\\-]*",
  email: '[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}',
  mobile: '[6-9][0-9]{9}',
  referral: '[A-Z]{3}-[0-9]{4}',
  pinCode: '[1-9][0-9]{5}',
  otp: '[0-9]{6}',
} as const;

export const SERVICES: Option[] = [
  { value: 'solar-install', label: 'Rooftop solar installation' },
  { value: 'battery', label: 'Home battery storage' },
  { value: 'solar-cleaning', label: 'Solar panel cleaning' },
  { value: 'roof-repair', label: 'Roof repair and waterproofing' },
  { value: 'electrical', label: 'Electrical repairs' },
  { value: 'plumbing', label: 'Plumbing' },
];

export const LOCATIONS: Record<string, { label: string; cities: Option[] }> = {
  GJ: {
    label: 'Gujarat',
    cities: [
      { value: 'ahmedabad', label: 'Ahmedabad' },
      { value: 'surat', label: 'Surat' },
      { value: 'vadodara', label: 'Vadodara' },
      { value: 'rajkot', label: 'Rajkot' },
    ],
  },
  MH: {
    label: 'Maharashtra',
    cities: [
      { value: 'mumbai', label: 'Mumbai' },
      { value: 'pune', label: 'Pune' },
      { value: 'nagpur', label: 'Nagpur' },
    ],
  },
  KA: {
    label: 'Karnataka',
    cities: [
      { value: 'bengaluru', label: 'Bengaluru' },
      { value: 'mysuru', label: 'Mysuru' },
      { value: 'mangaluru', label: 'Mangaluru' },
    ],
  },
  TN: {
    label: 'Tamil Nadu',
    cities: [
      { value: 'chennai', label: 'Chennai' },
      { value: 'coimbatore', label: 'Coimbatore' },
      { value: 'madurai', label: 'Madurai' },
    ],
  },
  RJ: {
    label: 'Rajasthan',
    cities: [
      { value: 'jaipur', label: 'Jaipur' },
      { value: 'jodhpur', label: 'Jodhpur' },
      { value: 'udaipur', label: 'Udaipur' },
    ],
  },
};

export const STATE_OPTIONS: Option[] = Object.entries(LOCATIONS).map(([value, s]) => ({
  value,
  label: s.label,
}));

// ---------- Messages shared by several forms ----------

const MSG = {
  fullName: {
    required: 'Please enter your full name.',
    invalid: 'Please enter a name using letters only.',
  },
  email: {
    required: 'Please enter your email address.',
    invalid: 'Please enter a valid email address.',
  },
  emailInvalidBuggy: 'Please enter a valid emial address.',
  mobile: {
    required: 'Please enter your mobile number.',
    invalid: 'Please enter a valid 10-digit mobile number.',
  },
} as const;

function fullNameField(): FieldSpec {
  return {
    key: 'fullName',
    kind: 'text',
    label: 'Full name',
    required: true,
    pattern: PATTERNS.name,
    minLength: 2,
    maxLength: 80,
    autocomplete: 'name',
    messages: { ...MSG.fullName },
  };
}

function emailField(bugs: BugFlags): FieldSpec {
  return {
    key: 'email',
    kind: 'email',
    label: 'Email address',
    required: !bugs['email-not-required'],
    pattern: PATTERNS.email,
    maxLength: 120,
    autocomplete: 'email',
    messages: {
      required: MSG.email.required,
      invalid: bugs['wrong-error-text'] ? MSG.emailInvalidBuggy : MSG.email.invalid,
    },
  };
}

function mobileField(): FieldSpec {
  return {
    key: 'mobile',
    kind: 'tel',
    label: 'Mobile number',
    required: true,
    pattern: PATTERNS.mobile,
    maxLength: 10,
    inputMode: 'numeric',
    autocomplete: 'tel-national',
    hint: '10-digit mobile number, without +91.',
    messages: { ...MSG.mobile },
  };
}

// ---------- Contact Us ----------

export function contactFields(bugs: BugFlags): FieldSpec[] {
  return [
    fullNameField(),
    emailField(bugs),
    mobileField(),
    {
      key: 'subject',
      kind: 'select',
      label: 'Subject',
      required: true,
      placeholder: 'Select a subject',
      options: [
        { value: 'general', label: 'General question' },
        { value: 'service', label: 'Service request' },
        { value: 'billing', label: 'Billing' },
        { value: 'feedback', label: 'Feedback' },
      ],
      messages: { required: 'Please choose a subject.' },
    },
    {
      key: 'message',
      kind: 'textarea',
      label: 'Message',
      required: true,
      minLength: 20,
      maxLength: 500,
      hint: 'At least 20 characters.',
      messages: {
        required: 'Please enter a message.',
        invalid: 'Your message must be between 20 and 500 characters.',
      },
    },
    {
      key: 'consent',
      kind: 'checkbox',
      label: 'I agree that Nimbus Home Services may contact me about this request.',
      required: true,
      messages: { required: 'Please confirm that we may contact you.' },
    },
  ];
}

// ---------- Service Enquiry ----------

export function enquiryFields(bugs: BugFlags): FieldSpec[] {
  return [
    {
      key: 'customerType',
      kind: 'radio',
      label: 'I am a',
      required: true,
      options: [
        { value: 'homeowner', label: 'Homeowner' },
        { value: 'business', label: 'Business' },
        { value: 'society', label: 'Housing society' },
      ],
      messages: { required: 'Please select a customer type.' },
    },
    fullNameField(),
    emailField(bugs),
    mobileField(),
    {
      key: 'state',
      kind: 'select',
      label: 'State',
      required: true,
      placeholder: 'Select a state',
      options: STATE_OPTIONS,
      messages: { required: 'Please select your state.' },
    },
    {
      key: 'city',
      kind: 'select',
      label: 'City',
      required: true,
      placeholder: 'Select a city',
      dependsOn: 'state',
      hint: 'Choose a state first.',
      messages: { required: 'Please select your city.' },
    },
    {
      key: 'service',
      kind: 'select',
      label: 'Service needed',
      required: true,
      placeholder: 'Select a service',
      options: SERVICES,
      messages: { required: 'Please choose a service.' },
    },
    {
      key: 'monthlyBill',
      kind: 'number',
      label: 'Average monthly electricity bill (₹)',
      required: true,
      min: '500',
      max: '100000',
      inputMode: 'numeric',
      hint: 'Between 500 and 100000.',
      messages: {
        required: 'Please enter your average monthly bill.',
        invalid: 'Enter an amount between 500 and 100000.',
      },
    },
    {
      key: 'hasReferral',
      kind: 'checkbox',
      label: 'I have a referral code',
      messages: {},
    },
    {
      key: 'referralCode',
      kind: 'text',
      label: 'Referral code',
      required: true,
      conditionalOn: 'hasReferral',
      pattern: PATTERNS.referral,
      maxLength: 8,
      hint: 'For example SUN-1234.',
      messages: {
        required: 'Please enter your referral code.',
        invalid: 'Please enter a valid referral code, for example SUN-1234.',
      },
    },
    {
      key: 'captcha',
      kind: 'text',
      label: 'Enter the characters shown',
      required: true,
      maxLength: 5,
      autocomplete: 'off',
      messages: {
        required: 'Please enter the characters shown.',
        invalid: 'The characters you entered do not match. Please try again.',
      },
    },
    {
      key: 'consent',
      kind: 'checkbox',
      label: 'I agree to receive a call about my solar quote and accept the privacy policy.',
      required: true,
      messages: { required: 'Please accept the terms to continue.' },
    },
  ];
}

export const OTP_FIELD: FieldSpec = {
  key: 'otp',
  kind: 'text',
  label: 'Enter the 6-digit code',
  required: true,
  pattern: PATTERNS.otp,
  maxLength: 6,
  inputMode: 'numeric',
  autocomplete: 'one-time-code',
  messages: {
    required: 'Please enter the 6-digit code.',
    invalid: 'The code must be 6 digits.',
  },
};

export const OTP_MESSAGES = {
  incorrect: 'The code you entered is incorrect. Please try again.',
  notRequested: 'Please request a code first.',
  cooldown: (seconds: number) => `Please wait ${seconds} seconds before requesting a new code.`,
  sent: (masked: string) => `We sent a 6-digit code to ${masked}.`,
  resent: (masked: string) => `A new code has been sent to ${masked}.`,
} as const;

// ---------- Booking (3 steps) ----------

export function isoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function addDays(d: Date, days: number): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  copy.setDate(copy.getDate() + days);
  return copy;
}

export const BOOKING_STEPS = ['Service', 'Address', 'Contact and review'] as const;

export function bookingFields(bugs: BugFlags, today = new Date()): FieldSpec[] {
  return [
    {
      key: 'service',
      kind: 'select',
      label: 'Service',
      required: true,
      step: 1,
      placeholder: 'Select a service',
      options: SERVICES,
      messages: { required: 'Please choose a service.' },
    },
    {
      key: 'visitDate',
      kind: 'date',
      label: 'Preferred date',
      required: true,
      step: 1,
      min: isoDate(addDays(today, 1)),
      max: isoDate(addDays(today, 60)),
      hint: 'Any day from tomorrow up to 60 days ahead.',
      messages: {
        required: 'Please choose a date.',
        invalid: 'Please choose a date between tomorrow and 60 days from today.',
      },
    },
    {
      key: 'timeSlot',
      kind: 'radio',
      label: 'Time slot',
      required: true,
      step: 1,
      options: [
        { value: 'morning', label: 'Morning (9 am to 12 pm)' },
        { value: 'afternoon', label: 'Afternoon (12 pm to 4 pm)' },
        { value: 'evening', label: 'Evening (4 pm to 7 pm)' },
      ],
      messages: { required: 'Please choose a time slot.' },
    },
    {
      key: 'addressLine1',
      kind: 'text',
      label: 'Address line 1',
      required: true,
      step: 2,
      maxLength: 120,
      autocomplete: 'address-line1',
      messages: { required: 'Please enter your address.' },
    },
    {
      key: 'addressLine2',
      kind: 'text',
      label: 'Address line 2 (optional)',
      step: 2,
      maxLength: 120,
      autocomplete: 'address-line2',
      messages: {},
    },
    {
      key: 'pinCode',
      kind: 'text',
      label: 'PIN code',
      required: true,
      step: 2,
      pattern: PATTERNS.pinCode,
      maxLength: 6,
      inputMode: 'numeric',
      autocomplete: 'postal-code',
      messages: {
        required: 'Please enter your PIN code.',
        invalid: 'Please enter a valid 6-digit PIN code.',
      },
    },
    {
      key: 'propertyType',
      kind: 'select',
      label: 'Property type',
      required: true,
      step: 2,
      placeholder: 'Select a property type',
      options: [
        { value: 'house', label: 'Independent house' },
        { value: 'apartment', label: 'Apartment' },
        { value: 'commercial', label: 'Commercial building' },
      ],
      messages: { required: 'Please choose a property type.' },
    },
    { ...fullNameField(), step: 3 },
    { ...emailField(bugs), step: 3 },
    { ...mobileField(), step: 3 },
    {
      key: 'notes',
      kind: 'textarea',
      label: 'Notes for the technician (optional)',
      step: 3,
      maxLength: 300,
      messages: { invalid: 'Notes must be 300 characters or fewer.' },
    },
    {
      key: 'consent',
      kind: 'checkbox',
      label: 'I confirm these details are correct.',
      required: true,
      step: 3,
      messages: { required: 'Please confirm your details.' },
    },
  ];
}

// ---------- Events ----------

export const EVENT_CATEGORIES: Option[] = [
  { value: 'workshop', label: 'Workshops' },
  { value: 'webinar', label: 'Webinars' },
  { value: 'open-house', label: 'Open house' },
  { value: 'community', label: 'Community' },
];

export interface SiteEvent {
  id: string;
  title: string;
  category: string;
  date: string;
  time: string;
  location: string;
  summary: string;
  image: { src: string; alt: string };
  featured: boolean;
}

const EVENT_SEEDS = [
  { id: 'solar-101', title: 'Rooftop Solar 101', category: 'workshop', month: 0, day: 6, time: '10:00 am', location: 'Nimbus Experience Centre', summary: 'A two-hour introduction to rooftop solar: sizing, costs, subsidies and maintenance.', img: 'solar-roof', featured: true },
  { id: 'installer-qa', title: 'Ask an Installer: Live Q&A', category: 'webinar', month: 0, day: 14, time: '6:30 pm', location: 'Online', summary: 'Bring your questions about panels, inverters and roof readiness to our senior installer.', img: 'technician', featured: false },
  { id: 'battery-explained', title: 'Battery Storage Explained', category: 'webinar', month: 0, day: 21, time: '7:00 pm', location: 'Online', summary: 'When does a home battery pay for itself? We walk through real-world numbers.', img: 'technician', featured: false },
  { id: 'open-house-solar', title: 'Experience Centre Open House', category: 'open-house', month: 0, day: 27, time: '11:00 am', location: 'Nimbus Experience Centre', summary: 'See working solar, battery and smart-meter setups and talk to our advisors.', img: 'community', featured: true },
  { id: 'cleanup-day', title: 'Community Solar Clean-up Day', category: 'community', month: 1, day: 4, time: '8:00 am', location: 'Lakeside Community Hall', summary: 'Volunteers learn safe panel cleaning and help clean panels at the community hall.', img: 'community', featured: true },
  { id: 'monsoon-roof', title: 'Monsoon-proofing Your Roof', category: 'workshop', month: 1, day: 11, time: '10:30 am', location: 'Nimbus Experience Centre', summary: 'Find and fix leaks, choose waterproofing and protect your solar mounts.', img: 'solar-roof', featured: false },
  { id: 'net-metering', title: 'Net Metering Made Simple', category: 'webinar', month: 1, day: 19, time: '6:00 pm', location: 'Online', summary: 'How net metering works, what to ask your electricity board and how to read your bill.', img: 'technician', featured: false },
  { id: 'energy-fair', title: 'Neighbourhood Energy Fair', category: 'community', month: 2, day: 8, time: '9:00 am', location: 'Green Park Grounds', summary: 'Stalls, talks and free roof assessments for the whole family.', img: 'community', featured: true },
  { id: 'open-house-repairs', title: 'Open House: Home Repairs', category: 'open-house', month: 2, day: 16, time: '11:00 am', location: 'Nimbus Experience Centre', summary: 'Meet our electricians and plumbers and book a free home check.', img: 'technician', featured: false },
];

const IMAGE_ALTS: Record<string, string> = {
  'solar-roof': 'Illustration of solar panels on a sloped roof under a bright sun',
  technician: 'Illustration of a technician with a toolbox next to a house',
  community: 'Illustration of a group of neighbours in front of a community hall',
};

/** Events are placed relative to the current month so the calendar always has content. */
export function buildEvents(today = new Date()): SiteEvent[] {
  return EVENT_SEEDS.map((e) => {
    const date = new Date(today.getFullYear(), today.getMonth() + e.month, e.day);
    return {
      id: e.id,
      title: e.title,
      category: e.category,
      date: isoDate(date),
      time: e.time,
      location: e.location,
      summary: e.summary,
      image: { src: `/img/${e.img}.svg`, alt: IMAGE_ALTS[e.img] ?? '' },
      featured: e.featured,
    };
  });
}

export function categoryLabel(value: string): string {
  return EVENT_CATEGORIES.find((c) => c.value === value)?.label ?? value;
}

export const HOME_IMAGE = { src: '/img/solar-roof.svg', alt: IMAGE_ALTS['solar-roof'] ?? '' };
