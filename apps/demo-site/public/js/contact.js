/* Contact Us: validate, post, redirect to /thank-you on success. */
(function () {
  'use strict';
  var NHS = window.NHS;
  var form = NHS.q(document, 'contact-form');
  if (!form) return;
  NHS.bindLive(form);

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!NHS.validateForm(form)) return;
    NHS.setBusy(form, true);
    NHS.postJson('/api/contact', NHS.serialize(form))
      .then(function (res) {
        if (res.body.ok) {
          window.location.assign(res.body.redirect || '/thank-you');
          return;
        }
        NHS.setBusy(form, false);
        var shown = NHS.applyServerErrors(form, res.body.errors);
        if (shown[0]) shown[0].focus();
      })
      .catch(function () {
        NHS.setBusy(form, false);
        NHS.setAlert(form, 'Something went wrong. Please try again.');
      });
  });
})();
