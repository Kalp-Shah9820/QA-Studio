import { Router } from 'express';
import { bugFlags, isOn } from '../bugs.js';
import { config } from '../config.js';
import {
  bookingFields,
  buildEvents,
  contactFields,
  enquiryFields,
  LOCATIONS,
  OTP_FIELD,
  OTP_MESSAGES,
} from '../content.js';
import { checkCaptcha, createEnquiry, getEnquiry, maskMobile, newOtpCode, nextBookingReference } from '../store.js';
import { normaliseBody, str, validateFields } from '../validation.js';

export const apiRouter = Router();

apiRouter.post('/contact', (req, res) => {
  const values = normaliseBody(req.body);
  const errors = validateFields(contactFields(bugFlags()), values);
  if (Object.keys(errors).length) {
    res.status(400).json({ ok: false, errors });
    return;
  }
  res.json({ ok: true, redirect: '/thank-you' });
});

apiRouter.get('/locations/:state/cities', (req, res) => {
  const state = LOCATIONS[req.params.state];
  if (!state) {
    res.status(404).json({ ok: false, error: 'Unknown state' });
    return;
  }
  res.json({ ok: true, state: req.params.state, cities: state.cities });
});

apiRouter.post('/enquiry', (req, res) => {
  const values = normaliseBody(req.body);
  const fields = enquiryFields(bugFlags());
  const errors = validateFields(fields, values);
  const state = LOCATIONS[str(values.state)];
  const city = str(values.city);
  if (!errors.city && state && city && !state.cities.some((c) => c.value === city)) {
    errors.city = fields.find((f) => f.key === 'city')?.messages.required ?? 'Please select your city.';
  }
  if (!errors.captcha && !checkCaptcha(str(values.captchaToken), str(values.captcha))) {
    errors.captcha = fields.find((f) => f.key === 'captcha')?.messages.invalid ?? 'Captcha does not match.';
  }
  if (Object.keys(errors).length) {
    res.status(400).json({ ok: false, errors });
    return;
  }
  const enquiry = createEnquiry(str(values.fullName), str(values.mobile));
  res.json({ ok: true, enquiryId: enquiry.id, maskedMobile: maskMobile(enquiry.mobile) });
});

apiRouter.post('/otp/send', (req, res) => {
  const enquiry = getEnquiry(req.body?.enquiryId);
  if (!enquiry) {
    res.status(404).json({ ok: false, error: 'Enquiry not found.' });
    return;
  }
  const now = Date.now();
  if (enquiry.otp) {
    const elapsed = (now - enquiry.otp.sentAt) / 1000;
    if (elapsed < config.otpCooldownSeconds) {
      const retryAfter = Math.ceil(config.otpCooldownSeconds - elapsed);
      res.status(429).set('Retry-After', String(retryAfter)).json({
        ok: false,
        error: OTP_MESSAGES.cooldown(retryAfter),
        retryAfter,
      });
      return;
    }
  }
  const resend = enquiry.otp !== undefined;
  enquiry.otp = { code: newOtpCode(), sentAt: now };
  if (!config.demoMode) {
    console.log(`[mock SMS] OTP for ${maskMobile(enquiry.mobile)} (${enquiry.reference}): ${enquiry.otp.code}`);
  }
  const masked = maskMobile(enquiry.mobile);
  res.json({
    ok: true,
    message: resend ? OTP_MESSAGES.resent(masked) : OTP_MESSAGES.sent(masked),
    resendAvailableIn: config.otpCooldownSeconds,
  });
});

apiRouter.post('/otp/verify', (req, res) => {
  const enquiry = getEnquiry(req.body?.enquiryId);
  if (!enquiry) {
    res.status(404).json({ ok: false, error: 'Enquiry not found.' });
    return;
  }
  const values = normaliseBody(req.body);
  const errors = validateFields([OTP_FIELD], values);
  if (Object.keys(errors).length) {
    res.status(400).json({ ok: false, errors });
    return;
  }
  if (!enquiry.otp) {
    res.status(400).json({ ok: false, errors: { otp: OTP_MESSAGES.notRequested } });
    return;
  }
  const correct = str(values.otp) === enquiry.otp.code;
  if (!correct && !isOn('otp-accepts-anything')) {
    res.status(400).json({ ok: false, errors: { otp: OTP_MESSAGES.incorrect } });
    return;
  }
  enquiry.verified = true;
  const firstName = enquiry.fullName.split(' ')[0] ?? enquiry.fullName;
  res.json({
    ok: true,
    reference: enquiry.reference,
    message: `Thanks, ${firstName}. Your reference is ${enquiry.reference}. A solar advisor will call you within 2 working days.`,
  });
});

apiRouter.post('/booking', (req, res) => {
  const values = normaliseBody(req.body);
  const errors = validateFields(bookingFields(bugFlags()), values);
  if (Object.keys(errors).length) {
    res.status(400).json({ ok: false, errors });
    return;
  }
  const reference = nextBookingReference();
  res.json({
    ok: true,
    reference,
    message: `Booking confirmed. Your reference is ${reference}. We will send a reminder the day before your visit.`,
  });
});

apiRouter.get('/events', (_req, res) => {
  res.json({ ok: true, events: buildEvents() });
});
