import type { Page } from '@playwright/test';
import { expect, isoInDays, test } from './fixtures.js';

const PAGES = ['/', '/contact', '/thank-you', '/service-enquiry', '/booking', '/events', '/video-banner', '/about', '/privacy', '/terms'];

async function fillContact(page: Page, overrides: Record<string, string> = {}) {
  const v = { name: 'Asha Patel', email: 'asha@example.com', mobile: '9876543210', ...overrides };
  await page.getByRole('textbox', { name: 'Full name' }).fill(v.name);
  await page.getByRole('textbox', { name: 'Email address' }).fill(v.email);
  await page.getByRole('textbox', { name: 'Mobile number' }).fill(v.mobile);
  await page.getByRole('combobox', { name: 'Subject' }).selectOption('general');
  await page.getByRole('textbox', { name: 'Message' }).fill('I would like to know more about rooftop solar.');
  await page.getByRole('checkbox', { name: /may contact me/ }).check();
}

async function fillEnquiry(page: Page) {
  await page.getByRole('radio', { name: 'Homeowner' }).check();
  await page.getByRole('textbox', { name: 'Full name' }).fill('Ravi Kumar');
  await page.getByRole('textbox', { name: 'Email address' }).fill('ravi@example.com');
  await page.getByRole('textbox', { name: 'Mobile number' }).fill('9123456780');
  await page.getByRole('combobox', { name: 'State', exact: true }).selectOption('GJ');
  await expect(page.getByRole('combobox', { name: 'City', exact: true })).toBeEnabled();
  await page.getByRole('combobox', { name: 'City', exact: true }).selectOption('surat');
  await page.getByRole('combobox', { name: 'Service needed' }).selectOption('solar-install');
  await page.getByRole('spinbutton', { name: /Average monthly electricity bill/ }).fill('3200');
  const code = (await page.locator('.captcha-code').textContent())?.trim() ?? '';
  await page.getByRole('textbox', { name: 'Enter the characters shown' }).fill(code);
  await page.getByRole('checkbox', { name: /solar quote/ }).check();
}

async function createEnquiryViaApi(request: import('@playwright/test').APIRequestContext) {
  const res = await request.post('/api/enquiry', {
    data: {
      customerType: 'homeowner', fullName: 'Ravi Kumar', email: 'ravi@example.com', mobile: '9123456780',
      state: 'GJ', city: 'surat', service: 'solar-install', monthlyBill: '3200',
      captchaToken: 'demo', captcha: '7K3QX', consent: true,
    },
  });
  expect(res.status()).toBe(200);
  return (await res.json()).enquiryId as string;
}

test.describe('pages', () => {
  for (const path of PAGES) {
    test(`${path} renders in the selected theme without console errors`, async ({ page, theme, consoleErrors }) => {
      await page.goto(path);
      await expect(page.locator('html')).toHaveAttribute('data-site-theme', theme);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page).toHaveTitle(/Nimbus Home Services/);
      await expect(page.locator('meta[name="description"]')).toHaveCount(1);
      await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
      expect(consoleErrors).toEqual([]);
    });
  }

  test('unknown page returns a themed 404', async ({ page, theme }) => {
    const res = await page.goto('/no-such-page');
    expect(res?.status()).toBe(404);
    await expect(page.locator('html')).toHaveAttribute('data-site-theme', theme);
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  });

  test('?theme= switches the theme and remembers it in a cookie', async ({ page, theme }) => {
    const other = theme === 'classic' ? 'modern' : 'classic';
    await page.goto(`/about?theme=${other}`);
    await expect(page.locator('html')).toHaveAttribute('data-site-theme', other);
    await page.goto('/about');
    await expect(page.locator('html')).toHaveAttribute('data-site-theme', other);
  });
});

test.describe('contact form', () => {
  test('empty submit shows required errors wired with aria', async ({ page }) => {
    await page.goto('/contact');
    await page.getByRole('button', { name: 'Send message' }).click();
    const name = page.getByRole('textbox', { name: 'Full name' });
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await expect(name).toBeFocused();
    const errorId = `${await name.getAttribute('id')}-error`;
    await expect(name).toHaveAttribute('aria-describedby', new RegExp(errorId));
    await expect(page.locator(`[id="${errorId}"]`)).toHaveText('Please enter your full name.');
    await expect(page.getByText('Please enter your email address.')).toBeVisible();
    await expect(page.getByText('Please confirm that we may contact you.')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveText('Please correct the 6 highlighted fields.');
  });

  test('invalid email shows the invalid message', async ({ page }) => {
    await page.goto('/contact');
    await fillContact(page, { email: 'not-an-email' });
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByText('Please enter a valid email address.')).toBeVisible();
  });

  test('valid submit redirects to /thank-you', async ({ page }) => {
    await page.goto('/contact');
    await fillContact(page);
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page).toHaveURL(/\/thank-you$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Thank you for contacting us');
  });
});

test.describe('service enquiry', () => {
  test('city is disabled until a state is chosen', async ({ page }) => {
    await page.goto('/service-enquiry');
    const city = page.getByRole('combobox', { name: 'City', exact: true });
    await expect(city).toBeDisabled();
    await page.getByRole('combobox', { name: 'State', exact: true }).selectOption('KA');
    await expect(city).toBeEnabled();
    await expect(city.locator('option')).toContainText(['Select a city', 'Bengaluru', 'Mysuru', 'Mangaluru']);
  });

  test('referral code appears only when its checkbox is ticked', async ({ page }) => {
    await page.goto('/service-enquiry');
    const referral = page.getByRole('textbox', { name: 'Referral code', exact: true });
    await expect(referral).toBeHidden();
    await page.getByRole('checkbox', { name: 'I have a referral code' }).check();
    await expect(referral).toBeVisible();
    await referral.fill('BAD');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('Please enter a valid referral code, for example SUN-1234.')).toBeVisible();
  });

  test('monthly bill out of range is rejected', async ({ page }) => {
    await page.goto('/service-enquiry');
    await page.getByRole('spinbutton', { name: /Average monthly electricity bill/ }).fill('20');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('Enter an amount between 500 and 100000.')).toBeVisible();
  });

  test('wrong captcha is rejected by the server', async ({ page }) => {
    await page.goto('/service-enquiry');
    await fillEnquiry(page);
    await page.getByRole('textbox', { name: 'Enter the characters shown' }).fill('XXXXX');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('The characters you entered do not match. Please try again.')).toBeVisible();
  });

  test('full flow: OTP failure, resend cooldown, OTP success, inline message', async ({ page }) => {
    await page.goto('/service-enquiry');
    await fillEnquiry(page);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'Verify your mobile number' })).toBeVisible();
    await expect(page.getByText('We sent a 6-digit code to +91 ******6780.')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Resend code in \d+s$/ })).toBeDisabled();

    const otp = page.getByRole('textbox', { name: 'Enter the 6-digit code' });
    await otp.fill('123456');
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByText('The code you entered is incorrect. Please try again.')).toBeVisible();
    await expect(otp).toHaveAttribute('aria-invalid', 'true');

    await otp.fill(process.env.OTP ?? '000000');
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByRole('heading', { name: 'Thank you! Your enquiry is confirmed.' })).toBeVisible();
    await expect(page.getByText(/Your reference is NHS-ENQ-\d+/)).toBeVisible();
  });

  test('OTP API: resend cooldown returns 429 and only 000000 verifies', async ({ request }) => {
    const enquiryId = await createEnquiryViaApi(request);
    expect((await request.post('/api/otp/send', { data: { enquiryId } })).status()).toBe(200);
    const again = await request.post('/api/otp/send', { data: { enquiryId } });
    expect(again.status()).toBe(429);
    const body = await again.json();
    expect(body.retryAfter).toBeGreaterThan(0);
    expect(body.retryAfter).toBeLessThanOrEqual(30);
    expect((await request.post('/api/otp/verify', { data: { enquiryId, otp: '111111' } })).status()).toBe(400);
    expect((await request.post('/api/otp/verify', { data: { enquiryId, otp: '000000' } })).status()).toBe(200);
  });
});

test.describe('booking', () => {
  test('three steps with per-step validation, back keeps values, inline confirmation', async ({ page }) => {
    await page.goto('/booking');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByText('Please choose a service.')).toBeVisible();
    await expect(page.getByText('Please choose a date.')).toBeVisible();
    await expect(page.getByText('Please choose a time slot.')).toBeVisible();

    await page.getByRole('combobox', { name: 'Service', exact: true }).selectOption('battery');
    await page.getByLabel('Preferred date').fill(isoInDays(5));
    await page.getByRole('radio', { name: /Afternoon/ }).check();
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByLabel('Address line 1')).toBeVisible();

    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page.getByRole('combobox', { name: 'Service', exact: true })).toHaveValue('battery');
    await page.getByRole('button', { name: 'Next' }).click();

    await page.getByLabel('Address line 1').fill('12 Lake View Road');
    await page.getByLabel('PIN code').fill('12345');
    await page.getByRole('combobox', { name: 'Property type' }).selectOption('house');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByText('Please enter a valid 6-digit PIN code.')).toBeVisible();
    await page.getByLabel('PIN code').fill('380015');
    await page.getByRole('button', { name: 'Next' }).click();

    await expect(page.locator('dd', { hasText: 'Home battery storage' })).toBeVisible();
    await page.getByRole('textbox', { name: 'Full name' }).fill('Meera Shah');
    await page.getByRole('textbox', { name: 'Email address' }).fill('meera@example.com');
    await page.getByRole('textbox', { name: 'Mobile number' }).fill('9988776655');
    await page.getByRole('checkbox', { name: 'I confirm these details are correct.' }).check();
    await page.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page.getByRole('heading', { name: 'Your visit is booked' })).toBeVisible();
    await expect(page.getByText(/Your reference is NHS-BK-\d+/)).toBeVisible();
  });
});

test.describe('events', () => {
  test('carousel, calendar and category filter work', async ({ page, theme, consoleErrors }) => {
    await page.goto('/events');
    const carousel = page.getByRole('region', { name: 'Featured events' });
    await expect(carousel.getByRole('group', { name: /1 of 4/ })).toBeVisible();
    await carousel.getByRole('button', { name: /^Next( slide)?$/ }).click();
    await expect(carousel.getByRole('group', { name: /2 of 4/ })).toBeVisible();
    await expect(carousel.getByRole('group', { name: /1 of 4/ })).toBeHidden();
    await expect(carousel.getByRole('button', { name: 'Play slide show' })).toBeVisible();

    const now = new Date();
    const thisMonth = now.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    await expect(page.getByRole('table', { name: thisMonth })).toBeVisible();
    await page.getByRole('button', { name: 'Next month' }).click();
    await expect(page.getByRole('table', { name: nextMonth })).toBeVisible();
    await expect(page.getByRole('table', { name: thisMonth })).toBeHidden();

    if (theme === 'classic') {
      await page.getByRole('button', { name: 'Workshops' }).click();
      await expect(page.getByRole('button', { name: 'Workshops' })).toHaveAttribute('aria-pressed', 'true');
    } else {
      await page.getByLabel('Category').selectOption('workshop');
    }
    await expect(page.getByRole('status').filter({ hasText: 'Showing' })).toHaveText('Showing 2 of 9 events: Workshops.');
    await expect(page.getByRole('heading', { level: 3, name: 'Monsoon-proofing Your Roof' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Net Metering Made Simple' })).toBeHidden();
    expect(consoleErrors).toEqual([]);
  });
});

test.describe('video banner', () => {
  test('buttons and keyboard control play, mute and captions', async ({ page }) => {
    await page.goto('/video-banner');
    const banner = page.getByRole('region', { name: 'Video banner' });
    const video = banner.locator('video');
    const playToggle = banner.getByRole('button', { name: /^(Play|Pause) video$/ });

    // Make the starting state known, whatever autoplay did.
    if (!(await video.evaluate((v: HTMLVideoElement) => v.paused))) await playToggle.click();
    await expect(banner.getByRole('button', { name: 'Play video' })).toBeVisible();
    await banner.getByRole('button', { name: 'Play video' }).click();
    await expect(banner.getByRole('button', { name: 'Pause video' })).toBeVisible();
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);

    await banner.getByRole('button', { name: 'Unmute' }).click();
    await expect(banner.getByRole('button', { name: 'Mute' })).toBeVisible();
    expect(await video.evaluate((v: HTMLVideoElement) => v.muted)).toBe(false);

    const captions = banner.getByRole('button', { name: 'Captions' });
    await expect(captions).toHaveAttribute('aria-pressed', 'false');
    await captions.click();
    await expect(captions).toHaveAttribute('aria-pressed', 'true');

    await banner.focus();
    await page.keyboard.press('k');
    await expect(banner.getByRole('button', { name: 'Play video' })).toBeVisible();
    await page.keyboard.press('m');
    await expect(banner.getByRole('button', { name: 'Unmute' })).toBeVisible();
    await page.keyboard.press('c');
    await expect(captions).toHaveAttribute('aria-pressed', 'false');
  });
});

test.describe('bug switches', () => {
  test('/__bugs page lists all nine switches', async ({ page }) => {
    await page.goto('/__bugs');
    await expect(page.getByRole('checkbox')).toHaveCount(9);
    await page.getByRole('checkbox', { name: /Missing meta description/ }).check();
    await page.getByRole('button', { name: 'Save switches' }).click();
    await expect(page.getByRole('status')).toContainText('1 of 9 bugs are on.');
    await page.getByRole('button', { name: 'Turn all off' }).click();
    await expect(page.getByRole('status')).toContainText('All bugs are off');
  });

  test('wrong-error-text misspells the email message', async ({ page, bugs }) => {
    await bugs({ 'wrong-error-text': true });
    await page.goto('/contact');
    await fillContact(page, { email: 'nope' });
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByText('Please enter a valid emial address.')).toBeVisible();
  });

  test('email-not-required lets an empty email through', async ({ page, bugs }) => {
    await bugs({ 'email-not-required': true });
    await page.goto('/contact');
    await fillContact(page, { email: '' });
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page).toHaveURL(/\/thank-you$/);
  });

  test('city-never-enables keeps City disabled', async ({ page, bugs }) => {
    await bugs({ 'city-never-enables': true });
    await page.goto('/service-enquiry');
    await page.getByRole('combobox', { name: 'State', exact: true }).selectOption('GJ');
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('combobox', { name: 'City', exact: true })).toBeDisabled();
  });

  test('otp-accepts-anything verifies a wrong code', async ({ request, bugs }) => {
    await bugs({ 'otp-accepts-anything': true });
    const enquiryId = await createEnquiryViaApi(request);
    await request.post('/api/otp/send', { data: { enquiryId } });
    expect((await request.post('/api/otp/verify', { data: { enquiryId, otp: '999999' } })).status()).toBe(200);
  });

  test('broken-footer-link points Privacy policy at a 404', async ({ page, request, bugs }) => {
    await page.goto('/');
    const clean = await page.getByRole('contentinfo').getByRole('link', { name: 'Privacy policy' }).getAttribute('href');
    expect((await request.get(clean ?? '')).status()).toBe(200);
    await bugs({ 'broken-footer-link': true });
    await page.goto('/');
    const broken = await page.getByRole('contentinfo').getByRole('link', { name: 'Privacy policy' }).getAttribute('href');
    expect((await request.get(broken ?? '')).status()).toBe(404);
  });

  test('image-without-alt removes the home image alt', async ({ page, bugs }) => {
    await page.goto('/');
    await expect(page.locator('main img:not([alt])')).toHaveCount(0);
    await bugs({ 'image-without-alt': true });
    await page.goto('/');
    await expect(page.locator('main img:not([alt])')).toHaveCount(1);
  });

  test('console-error-on-events logs an error', async ({ page, bugs, consoleErrors }) => {
    await bugs({ 'console-error-on-events': true });
    await page.goto('/events');
    await expect.poll(() => consoleErrors.length).toBeGreaterThan(0);
    expect(consoleErrors.join('\n')).toContain('EventFeed');
  });

  test('slow-api delays API responses', async ({ request, bugs }) => {
    await bugs({ 'slow-api': true });
    const start = Date.now();
    expect((await request.get('/api/events')).status()).toBe(200);
    expect(Date.now() - start).toBeGreaterThanOrEqual(1400); // smoke server uses SLOW_API_MS=1500
  });

  test('missing-meta-description drops the tag', async ({ page, bugs }) => {
    await bugs({ 'missing-meta-description': true });
    await page.goto('/about');
    await expect(page.locator('meta[name="description"]')).toHaveCount(0);
  });
});
