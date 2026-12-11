import { nhs001 } from './data/nhs-001-contact-us.js';
import { nhs002 } from './data/nhs-002-service-enquiry.js';
import { nhs003 } from './data/nhs-003-booking-multistep.js';
import { nhs004 } from './data/nhs-004-events-page.js';
import { nhs005 } from './data/nhs-005-video-banner.js';
import type { SampleSpec } from './types.js';

export const SAMPLES: SampleSpec[] = [nhs001, nhs002, nhs003, nhs004, nhs005];
export { buildBrd } from './docx-writer.js';
export { buildSheet } from './xlsx-writer.js';
