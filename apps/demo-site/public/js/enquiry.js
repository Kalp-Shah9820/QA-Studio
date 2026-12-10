/*
 * Service Enquiry: state -> city dependent select, conditional referral code,
 * submit -> OTP step (send, verify, resend with cooldown) -> inline success message.
 */
(function () {
  'use strict';
  var NHS = window.NHS;
  var form = NHS.q(document, 'enquiry-form');
  if (!form) return;
  NHS.bindLive(form);

  // ---- State -> City ----
  var controller = form.querySelector(NHS.theme === 'classic' ? '[data-cmp-controls]' : '[data-controls]');
  if (controller) {
    var city = document.getElementById(
      controller.getAttribute(NHS.theme === 'classic' ? 'data-cmp-controls' : 'data-controls')
    );
    var placeholder = city.options[0] ? city.options[0].textContent : 'Select a city';
    controller.addEventListener('change', function () {
      city.disabled = true;
      city.innerHTML = '';
      city.appendChild(new Option(placeholder, ''));
      NHS.clearError(city);
      if (!controller.value) return;
      fetch('/api/locations/' + encodeURIComponent(controller.value) + '/cities')
        .then(function (r) { return r.json(); })
        .then(function (body) {
          (body.cities || []).forEach(function (c) { city.appendChild(new Option(c.label, c.value)); });
          city.disabled = false;
        });
    });
  }

  // ---- Conditional referral code ----
  var toggle = NHS.q(form, 'referral-toggle');
  var referral = NHS.q(form, 'referral-field');
  if (toggle && referral) {
    toggle.addEventListener('change', function () {
      referral.hidden = !toggle.checked;
      var input = referral.querySelector('input');
      if (!toggle.checked && input) {
        input.value = '';
        NHS.clearError(input);
      }
    });
  }

  // ---- OTP step ----
  var otpPanel = NHS.q(document, 'otp-panel');
  var otpForm = NHS.q(document, 'otp-form');
  var otpMessage = NHS.q(document, 'otp-message');
  var resend = NHS.q(document, 'otp-resend');
  var successPanel = NHS.q(document, 'success-panel');
  var successText = NHS.q(document, 'success-text');
  var enquiryId = null;
  var timer = null;
  NHS.bindLive(otpForm);

  function startCooldown(seconds) {
    clearInterval(timer);
    var left = Math.max(0, Math.ceil(seconds));
    function tick() {
      if (left <= 0) {
        clearInterval(timer);
        resend.disabled = false;
        NHS.setButtonLabel(resend, 'Resend code');
        return;
      }
      resend.disabled = true;
      NHS.setButtonLabel(resend, 'Resend code in ' + left + 's');
      left -= 1;
    }
    tick();
    timer = setInterval(tick, 1000);
  }

  function sendOtp() {
    return NHS.postJson('/api/otp/send', { enquiryId: enquiryId }).then(function (res) {
      otpMessage.textContent = res.body.ok ? res.body.message : res.body.error || 'Could not send the code.';
      var wait = res.body.ok ? res.body.resendAvailableIn : res.body.retryAfter;
      if (wait) startCooldown(wait);
    });
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!NHS.validateForm(form)) return;
    NHS.setBusy(form, true);
    NHS.postJson('/api/enquiry', NHS.serialize(form))
      .then(function (res) {
        NHS.setBusy(form, false);
        if (!res.body.ok) {
          var shown = NHS.applyServerErrors(form, res.body.errors);
          if (shown[0]) shown[0].focus();
          return;
        }
        enquiryId = res.body.enquiryId;
        form.hidden = true;
        otpPanel.hidden = false;
        NHS.focusPanel(otpPanel);
        return sendOtp();
      })
      .catch(function () {
        NHS.setBusy(form, false);
        NHS.setAlert(form, 'Something went wrong. Please try again.');
      });
  });

  resend.addEventListener('click', function () {
    resend.disabled = true;
    sendOtp();
  });

  otpForm.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!NHS.validateForm(otpForm)) return;
    var otpInput = NHS.findControl(otpForm, 'otp');
    NHS.setBusy(otpForm, true);
    NHS.postJson('/api/otp/verify', { enquiryId: enquiryId, otp: otpInput.value.trim() })
      .then(function (res) {
        NHS.setBusy(otpForm, false);
        if (!res.body.ok) {
          var shown = NHS.applyServerErrors(otpForm, res.body.errors);
          if (shown[0]) shown[0].focus();
          return;
        }
        clearInterval(timer);
        otpPanel.hidden = true;
        successText.textContent = res.body.message;
        successPanel.hidden = false;
        NHS.focusPanel(successPanel);
      })
      .catch(function () {
        NHS.setBusy(otpForm, false);
        NHS.setAlert(otpForm, 'Something went wrong. Please try again.');
      });
  });
})();
