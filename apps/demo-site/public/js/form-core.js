/*
 * Nimbus demo site: shared form behaviour for both themes.
 * Reads native constraint attributes (required, pattern, minlength, maxlength, min, max) and the
 * theme's message attributes, shows errors with aria-invalid + aria-describedby, posts JSON.
 */
(function () {
  'use strict';

  var theme = document.documentElement.getAttribute('data-site-theme') || 'classic';
  var T = theme === 'classic'
    ? { wrapper: '.cmp-form-field', invalid: 'cmp-form-field--error' }
    : { wrapper: '.field-wrapper', invalid: 'field-invalid' };

  function sel(name) {
    return theme === 'classic' ? '[data-cmp-hook="' + name + '"]' : '.js-' + name;
  }
  function q(root, name) {
    return (root || document).querySelector(sel(name));
  }
  function qa(root, name) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel(name)));
  }

  function messages(el) {
    var d = el.dataset;
    return {
      required: d.cmpRequiredMessage || d.requiredMsg || 'This field is required.',
      invalid: d.cmpConstraintMessage || d.invalidMsg || d.cmpRequiredMessage || d.requiredMsg || 'Please enter a valid value.'
    };
  }

  function isActive(el) {
    return !!el.name && el.type !== 'hidden' && !el.disabled && !el.closest('[hidden]');
  }

  function radioGroup(el) {
    var form = el.form || document;
    return Array.prototype.slice.call(form.querySelectorAll('input[type="radio"]')).filter(function (r) {
      return r.name === el.name;
    });
  }

  function errorId(el) {
    var host = el.type === 'radio' ? el.closest('fieldset') : el;
    return host ? host.id + '-error' : '';
  }

  /** Returns the error message for a control, or '' when it is valid. */
  function check(el) {
    var m = messages(el);
    if (el.type === 'radio') {
      var anyChecked = radioGroup(el).some(function (r) { return r.checked; });
      return el.required && !anyChecked ? m.required : '';
    }
    if (el.type === 'checkbox') {
      return el.required && !el.checked ? m.required : '';
    }
    if (el.validity && el.validity.badInput) return m.invalid;
    var value = (el.value || '').trim();
    if (!value) return el.required ? m.required : '';
    var pattern = el.getAttribute('pattern');
    if (pattern && !new RegExp('^(?:' + pattern + ')$', 'u').test(value)) return m.invalid;
    var minLength = el.getAttribute('minlength');
    var maxLength = el.getAttribute('maxlength');
    if (minLength && value.length < Number(minLength)) return m.invalid;
    if (maxLength && value.length > Number(maxLength)) return m.invalid;
    var min = el.getAttribute('min');
    var max = el.getAttribute('max');
    if (el.type === 'number') {
      var n = Number(value);
      if (!isFinite(n)) return m.invalid;
      if (min !== null && n < Number(min)) return m.invalid;
      if (max !== null && n > Number(max)) return m.invalid;
    }
    if (el.type === 'date') {
      if (min !== null && value < min) return m.invalid;
      if (max !== null && value > max) return m.invalid;
    }
    return '';
  }

  function addToken(el, attr, token) {
    var list = (el.getAttribute(attr) || '').split(/\s+/).filter(Boolean);
    if (list.indexOf(token) === -1) list.push(token);
    el.setAttribute(attr, list.join(' '));
  }
  function removeToken(el, attr, token) {
    var list = (el.getAttribute(attr) || '').split(/\s+/).filter(function (t) { return t && t !== token; });
    if (list.length) el.setAttribute(attr, list.join(' '));
    else el.removeAttribute(attr);
  }

  function targets(el) {
    return el.type === 'radio' ? radioGroup(el) : [el];
  }

  function showError(el, message) {
    var id = errorId(el);
    var errorEl = document.getElementById(id);
    targets(el).forEach(function (c) {
      c.setAttribute('aria-invalid', 'true');
      addToken(c, 'aria-describedby', id);
    });
    if (errorEl) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    }
    var wrapper = el.closest(T.wrapper);
    if (wrapper) wrapper.classList.add(T.invalid);
  }

  function clearError(el) {
    var id = errorId(el);
    var errorEl = document.getElementById(id);
    targets(el).forEach(function (c) {
      c.removeAttribute('aria-invalid');
      removeToken(c, 'aria-describedby', id);
    });
    if (errorEl) {
      errorEl.textContent = '';
      errorEl.hidden = true;
    }
    var wrapper = el.closest(T.wrapper);
    if (wrapper) wrapper.classList.remove(T.invalid);
  }

  /** One control per field (first radio of each group), in DOM order. */
  function fieldControls(root) {
    var seen = {};
    return Array.prototype.slice.call(root.querySelectorAll('input, select, textarea')).filter(function (el) {
      if (!el.name || el.type === 'hidden') return false;
      if (seen[el.name]) return false;
      seen[el.name] = true;
      return true;
    });
  }

  function validateField(el) {
    if (!isActive(el)) {
      clearError(el);
      return true;
    }
    var message = check(el);
    if (message) showError(el, message);
    else clearError(el);
    return !message;
  }

  function setAlert(form, text) {
    var alertEl = q(form, 'form-alert');
    if (!alertEl) return;
    alertEl.textContent = text || '';
    alertEl.hidden = !text;
  }

  function errorSummary(count) {
    return count === 1 ? 'Please correct the highlighted field.' : 'Please correct the ' + count + ' highlighted fields.';
  }

  /** Validate every active field inside `root` (default: the whole form). Focuses the first invalid one. */
  function validateForm(form, root) {
    var invalid = fieldControls(root || form).filter(function (el) { return !validateField(el); });
    setAlert(form, invalid.length ? errorSummary(invalid.length) : '');
    if (invalid.length) invalid[0].focus();
    return invalid.length === 0;
  }

  function serialize(form) {
    var data = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || el.disabled) return;
      if (el.type === 'checkbox') data[el.name] = el.checked;
      else if (el.type === 'radio') { if (el.checked) data[el.name] = el.value; }
      else data[el.name] = el.value;
    });
    return data;
  }

  function findControl(form, key) {
    return form.querySelector('[name="' + key + '"], [name="./' + key + '"]');
  }

  /** Show errors returned by the server ({ key: message }). Returns the controls that got an error. */
  function applyServerErrors(form, errors) {
    var shown = [];
    Object.keys(errors || {}).forEach(function (key) {
      var el = findControl(form, key);
      if (el) {
        showError(el, errors[key]);
        shown.push(el);
      }
    });
    setAlert(form, shown.length ? errorSummary(shown.length) : 'Something went wrong. Please try again.');
    return shown;
  }

  function postJson(url, data) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(data)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        return { status: res.status, body: body };
      });
    });
  }

  function setBusy(form, busy) {
    Array.prototype.forEach.call(form.querySelectorAll('button[type="submit"]'), function (b) {
      b.disabled = busy;
      if (busy) b.setAttribute('aria-busy', 'true');
      else b.removeAttribute('aria-busy');
    });
  }

  function setButtonLabel(button, text) {
    var inner = button.querySelector('.cmp-button__text');
    (inner || button).textContent = text;
  }

  function focusPanel(panel) {
    var target = panel.querySelector('[tabindex="-1"]') || panel.querySelector('input, select, textarea, button');
    if (target) target.focus();
  }

  /** Re-check a field when it changes after showing an error, or when the user leaves a filled field. */
  function bindLive(form) {
    form.addEventListener('focusout', function (e) {
      var el = e.target;
      if (!el.name || el.type === 'radio' || el.type === 'checkbox') return;
      if ((el.value || '').trim() || el.getAttribute('aria-invalid') === 'true') validateField(el);
    });
    form.addEventListener('change', function (e) {
      var el = e.target;
      if (el.name && (el.type === 'radio' || el.type === 'checkbox' || el.tagName === 'SELECT')) validateField(el);
    });
    form.addEventListener('input', function (e) {
      var el = e.target;
      if (el.getAttribute && el.getAttribute('aria-invalid') === 'true' && !check(el)) clearError(el);
    });
  }

  window.NHS = {
    theme: theme,
    sel: sel,
    q: q,
    qa: qa,
    validateField: validateField,
    validateForm: validateForm,
    showError: showError,
    clearError: clearError,
    serialize: serialize,
    applyServerErrors: applyServerErrors,
    findControl: findControl,
    postJson: postJson,
    setAlert: setAlert,
    setBusy: setBusy,
    setButtonLabel: setButtonLabel,
    focusPanel: focusPanel,
    bindLive: bindLive
  };
})();
