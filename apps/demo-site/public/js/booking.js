/* Booking: 3-step form. Next validates the current step; Back never does. Inline confirmation at the end. */
(function () {
  'use strict';
  var NHS = window.NHS;
  var form = NHS.q(document, 'booking-form');
  if (!form) return;
  NHS.bindLive(form);

  var steps = NHS.qa(form, 'step');
  var stepperItems = NHS.qa(document, 'stepper-item');
  var stepper = NHS.q(document, 'stepper');
  var review = NHS.q(form, 'review');
  var successPanel = NHS.q(document, 'success-panel');
  var successText = NHS.q(document, 'success-text');
  var CURRENT = NHS.theme === 'classic' ? 'cmp-progress-bar__step--current' : 'current';
  var DONE = NHS.theme === 'classic' ? 'cmp-progress-bar__step--complete' : 'done';
  var current = 1;

  function show(n, moveFocus) {
    current = n;
    steps.forEach(function (s) { s.hidden = Number(s.dataset.step) !== n; });
    stepperItems.forEach(function (li) {
      var s = Number(li.dataset.step);
      li.classList.toggle(CURRENT, s === n);
      li.classList.toggle(DONE, s < n);
      if (s === n) li.setAttribute('aria-current', 'step');
      else li.removeAttribute('aria-current');
    });
    NHS.setAlert(form, '');
    if (moveFocus) NHS.focusPanel(steps[n - 1]);
  }

  function selectedText(key) {
    var el = NHS.findControl(form, key);
    if (!el) return '';
    if (el.tagName === 'SELECT') return el.value ? el.options[el.selectedIndex].text : '';
    if (el.type === 'radio') {
      var checked = form.querySelector('input[type="radio"][name="' + el.name + '"]:checked');
      if (!checked) return '';
      var label = checked.closest('label') || form.querySelector('label[for="' + checked.id + '"]');
      return label ? label.textContent.trim() : checked.value;
    }
    return el.value.trim();
  }

  function fillReview() {
    var rows = [
      ['Service', selectedText('service')],
      ['Date', selectedText('visitDate')],
      ['Time slot', selectedText('timeSlot')],
      ['Address', [selectedText('addressLine1'), selectedText('addressLine2'), selectedText('pinCode')].filter(Boolean).join(', ')],
      ['Property type', selectedText('propertyType')]
    ];
    review.innerHTML = '';
    rows.forEach(function (r) {
      var dt = document.createElement('dt');
      dt.textContent = r[0];
      var dd = document.createElement('dd');
      dd.textContent = r[1] || 'Not given';
      review.appendChild(dt);
      review.appendChild(dd);
    });
  }

  function next() {
    if (!NHS.validateForm(form, steps[current - 1])) return;
    if (current === 2) fillReview();
    show(current + 1, true);
  }

  form.addEventListener('click', function (e) {
    if (e.target.closest(NHS.sel('step-next'))) next();
    else if (e.target.closest(NHS.sel('step-back'))) show(current - 1, true);
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (current < steps.length) {
      next();
      return;
    }
    if (!NHS.validateForm(form, steps[current - 1])) return;
    NHS.setBusy(form, true);
    NHS.postJson('/api/booking', NHS.serialize(form))
      .then(function (res) {
        NHS.setBusy(form, false);
        if (!res.body.ok) {
          var shown = NHS.applyServerErrors(form, res.body.errors);
          if (shown[0]) {
            var step = shown[0].closest(NHS.sel('step'));
            if (step) show(Number(step.dataset.step), false);
            NHS.applyServerErrors(form, res.body.errors);
            shown[0].focus();
          }
          return;
        }
        form.hidden = true;
        stepperItems.forEach(function (li) {
          li.classList.remove(CURRENT);
          li.classList.add(DONE);
          li.removeAttribute('aria-current');
        });
        if (stepper) stepper.setAttribute('data-complete', 'true');
        successText.textContent = res.body.message;
        successPanel.hidden = false;
        NHS.focusPanel(successPanel);
      })
      .catch(function () {
        NHS.setBusy(form, false);
        NHS.setAlert(form, 'Something went wrong. Please try again.');
      });
  });

  show(1, false);
})();
