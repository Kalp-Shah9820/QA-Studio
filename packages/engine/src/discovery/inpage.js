/*
 * QA Studio discovery: in-page helper, installed with Playwright MCP's browser_evaluate.
 * Plain browser JavaScript (not transpiled). Read-only apart from two things:
 *   - elements it reports get a `data-qa-ref="qN"` attribute, so later MCP calls can target them;
 *   - fetch / XHR are wrapped to count requests in flight (used to wait for the page to settle).
 * Everything returned is plain JSON. Nothing here knows about a particular site.
 */
(function () {
  'use strict';
  if (window.__qa && window.__qa.version === 1) return;

  var REF = 'data-qa-ref';
  var S = window.__qaState || (window.__qaState = { n: 0, inflight: 0, lastChange: Date.now() });

  if (!S.hooked) {
    S.hooked = true;
    var touch = function () { S.lastChange = Date.now(); };
    if (typeof window.fetch === 'function') {
      var origFetch = window.fetch;
      window.fetch = function () {
        S.inflight += 1;
        touch();
        return origFetch.apply(this, arguments).finally(function () { S.inflight -= 1; touch(); });
      };
    }
    var origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function () {
      S.inflight += 1;
      touch();
      this.addEventListener('loadend', function () { S.inflight -= 1; touch(); });
      return origSend.apply(this, arguments);
    };
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        // Our own ref attributes are not page changes.
        if (r.type === 'attributes' && r.attributeName === REF) continue;
        touch();
        return;
      }
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  }

  // ---------- basics ----------

  function norm(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }
  function arr(list) {
    return Array.prototype.slice.call(list || []);
  }
  function ref(el) {
    if (!el) return null;
    var r = el.getAttribute(REF);
    if (!r) {
      S.n += 1;
      r = 'q' + S.n;
      el.setAttribute(REF, r);
    }
    return r;
  }
  function byRef(r) {
    return r ? document.querySelector('[' + REF + '="' + r + '"]') : null;
  }
  function attrEsc(v) {
    return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }
  function hiddenAncestor(el) {
    return !!(el && el.closest('[hidden]'));
  }
  function visible(el) {
    if (!el || !el.isConnected) return false;
    if (hiddenAncestor(el)) return false;
    if (typeof el.checkVisibility === 'function') return el.checkVisibility({ visibilityProperty: true });
    return el.getClientRects().length > 0;
  }
  /** Text as a screen reader would read it: skips aria-hidden, [hidden], scripts and form controls. */
  function textOf(root) {
    var out = [];
    (function walk(n, isRoot) {
      if (n.nodeType === 3) {
        out.push(n.nodeValue);
        return;
      }
      if (n.nodeType !== 1) return;
      var tag = n.tagName;
      if (/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|SELECT|TEXTAREA|OPTION|INPUT|SVG|VIDEO|AUDIO)$/i.test(tag)) return;
      if (!isRoot && (n.getAttribute('aria-hidden') === 'true' || n.hidden)) return;
      if (tag === 'IMG') {
        if (n.getAttribute('alt')) out.push(' ' + n.getAttribute('alt') + ' ');
        return;
      }
      for (var c = n.firstChild; c; c = c.nextSibling) walk(c, false);
      if (/^(P|DIV|LI|BR|H[1-6]|TD|TH|DT|DD|TR|LEGEND|LABEL|SECTION|ARTICLE)$/.test(tag)) out.push(' ');
    })(root, true);
    return norm(out.join(''));
  }
  function idsText(ids) {
    return norm(
      String(ids)
        .split(/\s+/)
        .map(function (id) {
          var e = id && document.getElementById(id);
          return e ? textOf(e) : '';
        })
        .join(' '),
    );
  }
  function isControl(el) {
    return /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
  }
  function labelText(el) {
    if (!el.labels || !el.labels.length) return '';
    return norm(arr(el.labels).map(textOf).join(' '));
  }
  function legendOf(fieldset) {
    var lg = fieldset && fieldset.querySelector(':scope > legend');
    return lg ? textOf(lg) : '';
  }

  function accName(el) {
    var lb = el.getAttribute('aria-labelledby');
    if (lb) {
      var t = idsText(lb);
      if (t) return t;
    }
    var al = el.getAttribute('aria-label');
    if (al && norm(al)) return norm(al);
    var tag = el.tagName;
    if (isControl(el)) {
      var type = (el.getAttribute('type') || '').toLowerCase();
      if (type === 'submit' || type === 'button' || type === 'reset') return norm(el.value);
      return labelText(el) || norm(el.getAttribute('title')) || norm(el.getAttribute('placeholder'));
    }
    if (tag === 'FIELDSET') return legendOf(el);
    if (tag === 'IMG') return norm(el.getAttribute('alt'));
    if (tag === 'TABLE') {
      var cap = el.querySelector(':scope > caption');
      return cap ? textOf(cap) : '';
    }
    if (/^(SECTION|FORM|NAV|MAIN|HEADER|FOOTER|ASIDE|DIV|UL|OL|ARTICLE)$/.test(tag)) return norm(el.getAttribute('title'));
    // Only some roles take their name from their content (status, alert, list... do not).
    var r = roleOf(el);
    if (r && NAME_FROM_CONTENT.indexOf(r) === -1) return norm(el.getAttribute('title'));
    return textOf(el) || norm(el.getAttribute('title'));
  }

  var NAME_FROM_CONTENT = [
    'button', 'link', 'heading', 'checkbox', 'radio', 'option', 'tab', 'menuitem', 'menuitemcheckbox',
    'menuitemradio', 'switch', 'tooltip', 'treeitem', 'cell', 'gridcell', 'columnheader', 'rowheader', 'row',
  ];

  var INPUT_ROLES = {
    text: 'textbox', email: 'textbox', tel: 'textbox', url: 'textbox', '': 'textbox',
    search: 'searchbox', number: 'spinbutton', checkbox: 'checkbox', radio: 'radio', range: 'slider',
    submit: 'button', button: 'button', reset: 'button', image: 'button',
  };

  function roleOf(el) {
    var explicit = el.getAttribute('role');
    if (explicit) return explicit.split(/\s+/)[0];
    var tag = el.tagName;
    if (tag === 'INPUT') {
      var t = (el.getAttribute('type') || 'text').toLowerCase();
      return Object.prototype.hasOwnProperty.call(INPUT_ROLES, t) ? INPUT_ROLES[t] : null;
    }
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'SELECT') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
    if (tag === 'BUTTON') return 'button';
    if (tag === 'A' || tag === 'AREA') return el.hasAttribute('href') ? 'link' : null;
    if (tag === 'FIELDSET') return 'group';
    if (tag === 'FORM') return el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') ? 'form' : null;
    if (tag === 'SECTION') return el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') ? 'region' : null;
    if (/^H[1-6]$/.test(tag)) return 'heading';
    if (tag === 'NAV') return 'navigation';
    if (tag === 'MAIN') return 'main';
    if (tag === 'ASIDE') return 'complementary';
    if (tag === 'HEADER') return el.closest('article, aside, main, nav, section') ? null : 'banner';
    if (tag === 'FOOTER') return el.closest('article, aside, main, nav, section') ? null : 'contentinfo';
    if (tag === 'IMG') return el.getAttribute('alt') === '' ? 'presentation' : 'img';
    if (tag === 'UL' || tag === 'OL') return 'list';
    if (tag === 'LI') return 'listitem';
    if (tag === 'TABLE') return 'table';
    if (tag === 'DIALOG') return 'dialog';
    return null;
  }

  var ROLE_SCAN =
    'input,select,textarea,button,a[href],area[href],fieldset,form,section,[role],h1,h2,h3,h4,h5,h6,nav,main,header,footer,aside,img,ul,ol,li,table,dialog';

  /** How many elements getByRole(role, { name, exact: true }) would match (hidden ones included). */
  function countRole(role, name, root) {
    var n = 0;
    arr((root || document).querySelectorAll(ROLE_SCAN)).forEach(function (el) {
      if (el.closest('[aria-hidden="true"]')) return;
      if (roleOf(el) === role && accName(el) === name) n += 1;
    });
    return n;
  }
  function countLabel(text, root) {
    var n = 0;
    arr((root || document).querySelectorAll('input,select,textarea,button,[aria-label],[aria-labelledby]')).forEach(function (el) {
      var t = isControl(el) ? labelText(el) : '';
      var al = norm(el.getAttribute('aria-label'));
      var lb = el.getAttribute('aria-labelledby');
      if (t === text || al === text || (lb && idsText(lb) === text)) n += 1;
    });
    return n;
  }
  function countCss(sel, root) {
    try {
      return (root || document).querySelectorAll(sel).length;
    } catch (e) {
      return -1;
    }
  }

  var SKIP_DATA = /^data-(qa-ref|.*(message|msg).*|index|state|muted|month|label)$/;

  /**
   * Raw locator candidates for an element; the engine ranks and filters them.
   * opts.scope: count matches inside this element only (locators chained from a parent locator).
   */
  function candidates(el, opts) {
    opts = opts || {};
    var root = opts.scope || null;
    var out = [];
    var tag = el.tagName.toLowerCase();
    var role = opts.role || roleOf(el);
    var name = opts.name != null ? opts.name : accName(el);
    if (role && name) out.push({ strategy: 'role', role: role, name: name, count: countRole(role, name, root) });
    if (isControl(el)) {
      var lt = labelText(el) || norm(el.getAttribute('aria-label'));
      if (lt) out.push({ strategy: 'label', name: lt, count: countLabel(lt, root) });
      if (el.name) {
        var sel = tag + '[name="' + attrEsc(el.name) + '"]';
        if (el.type === 'radio') sel += '[value="' + attrEsc(el.value) + '"]';
        out.push({ strategy: 'name', selector: sel, count: countCss(sel, root) });
      }
    }
    var data = arr(el.attributes).filter(function (a) {
      return a.name.indexOf('data-') === 0 && !SKIP_DATA.test(a.name) && norm(a.value);
    });
    data.forEach(function (a) {
      var s = '[' + a.name + '="' + attrEsc(a.value) + '"]';
      out.push({ strategy: 'data', selector: s, attribute: a.name, value: a.value, count: countCss(s, root) });
      var ts = tag + s;
      out.push({ strategy: 'data', selector: ts, attribute: a.name, value: a.value, count: countCss(ts, root) });
    });
    // Two data attributes together (e.g. a hook plus a step number).
    for (var i = 0; i < data.length; i++) {
      for (var j = i + 1; j < data.length; j++) {
        var a1 = data[i];
        var a2 = data[j];
        var pair = '[' + a1.name + '="' + attrEsc(a1.value) + '"][' + a2.name + '="' + attrEsc(a2.value) + '"]';
        out.push({ strategy: 'data', selector: pair, attribute: a1.name + ' ' + a2.name, value: a1.value + ' ' + a2.value, count: countCss(pair, root) });
      }
    }
    if (el.id) {
      var idSel = '#' + CSS.escape(el.id);
      out.push({ strategy: 'css', selector: idSel, id: el.id, count: countCss(idSel, root) });
    }
    arr(el.classList).forEach(function (c) {
      var cs = tag + '.' + CSS.escape(c);
      out.push({ strategy: 'css', selector: cs, className: c, count: countCss(cs, root) });
    });
    return out;
  }

  // ---------- forms ----------

  function controlsIn(root) {
    return arr(root.querySelectorAll('input, select, textarea')).filter(function (el) {
      var t = (el.getAttribute('type') || '').toLowerCase();
      return !/^(hidden|submit|button|reset|image)$/.test(t);
    });
  }
  function keyOf(el) {
    return el.getAttribute('name') || el.id || ref(el);
  }
  /** Outermost ancestor (below `stop`) that holds this field's controls and no other field's. */
  function wrapperOf(el, stop, all) {
    var key = keyOf(el);
    var w = null;
    var p = el.parentElement;
    while (p && p !== stop && p !== document.body) {
      var other = all.some(function (c) {
        return keyOf(c) !== key && p.contains(c);
      });
      if (other) break;
      w = p;
      p = p.parentElement;
    }
    return w;
  }

  function stepContainers(form) {
    var all = controlsIn(form);
    var found = arr(form.querySelectorAll('[data-step], fieldset, div, section, li')).filter(function (el) {
      if (!el.hasAttribute('data-step') && !arr(el.classList).some(function (c) { return /(^|[-_])step$/i.test(c); })) return false;
      return all.some(function (c) { return el.contains(c); });
    });
    var outer = found.filter(function (el) {
      return !found.some(function (o) { return o !== el && o.contains(el); });
    });
    return outer.length >= 2 ? outer : [];
  }

  function describedBy(el) {
    var ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    return ids.map(function (id) {
      var e = document.getElementById(id);
      return { id: id, text: e ? textOf(e) : '', visible: e ? visible(e) : false, found: !!e };
    });
  }

  function messageAttrs(el) {
    var out = {};
    arr(el.attributes).forEach(function (a) {
      if (/^data-.*(message|msg)/.test(a.name) && norm(a.value)) out[a.name] = a.value;
    });
    return out;
  }
  function controlsAttr(el) {
    var names = ['aria-controls'];
    arr(el.attributes).forEach(function (a) {
      if (/^data-.*controls?$/.test(a.name)) names.push(a.name);
    });
    for (var i = 0; i < names.length; i++) {
      var v = el.getAttribute(names[i]);
      if (v) {
        var target = document.getElementById(v.split(/\s+/)[0]);
        return { attribute: names[i], value: v, targetRef: target ? ref(target) : null };
      }
    }
    return null;
  }
  function selectOptions(el) {
    return arr(el.options).map(function (o) {
      return { value: o.value, label: norm(o.textContent), disabled: o.disabled };
    });
  }
  function num(v) {
    if (v === null || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  function fieldInfo(form, group, all, steps) {
    var el = group[0];
    var tag = el.tagName.toLowerCase();
    var type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : tag;
    var isRadio = type === 'radio';
    var fieldset = isRadio ? el.closest('fieldset') : null;
    var host = isRadio && fieldset ? fieldset : el;
    var wrapper = isRadio && fieldset ? fieldset : wrapperOf(el, form, all);
    var label = isRadio ? legendOf(fieldset) || accName(el) : accName(el);
    var info = {
      ref: ref(host),
      controlRef: ref(el),
      wrapperRef: wrapper ? ref(wrapper) : null,
      key: keyOf(el),
      name: el.getAttribute('name'),
      id: host.id || null,
      tag: tag,
      type: type,
      role: isRadio ? (fieldset ? 'group' : 'radio') : roleOf(el),
      label: label,
      labelText: isRadio ? legendOf(fieldset) : labelText(el),
      required: group.some(function (c) { return c.required || c.getAttribute('aria-required') === 'true'; }),
      pattern: el.getAttribute('pattern'),
      minLength: num(el.getAttribute('minlength')),
      maxLength: num(el.getAttribute('maxlength')),
      min: el.getAttribute('min'),
      max: el.getAttribute('max'),
      step: el.getAttribute('step'),
      inputMode: el.getAttribute('inputmode'),
      autocomplete: el.getAttribute('autocomplete'),
      placeholder: el.getAttribute('placeholder'),
      options: null,
      visible: visible(host),
      enabled: !group.every(function (c) { return c.disabled; }),
      describedBy: describedBy(el),
      messageAttributes: messageAttrs(el),
      controls: controlsAttr(el),
      wrapperClasses: wrapper ? arr(wrapper.classList) : [],
      controlClasses: arr(el.classList),
      stepIndex: steps.length ? steps.findIndex(function (s) { return s.contains(el); }) : null,
      value: isRadio ? null : el.value,
      checked: type === 'checkbox' ? el.checked : null,
      candidates: isRadio && fieldset ? candidates(fieldset, { role: 'group', name: legendOf(fieldset) }) : candidates(el),
    };
    if (tag === 'select') info.options = selectOptions(el);
    if (isRadio) {
      info.options = group.map(function (r) {
        return { value: r.value, label: accName(r), ref: ref(r), candidates: candidates(r) };
      });
      info.value = (group.filter(function (r) { return r.checked; })[0] || {}).value || '';
    }
    return info;
  }

  function fieldGroups(form) {
    var all = controlsIn(form);
    var groups = [];
    var byName = {};
    all.forEach(function (el) {
      var isRadio = (el.getAttribute('type') || '').toLowerCase() === 'radio';
      var k = el.getAttribute('name');
      if (isRadio && k) {
        if (!byName[k]) {
          byName[k] = [];
          groups.push(byName[k]);
        }
        byName[k].push(el);
      } else {
        groups.push([el]);
      }
    });
    return { all: all, groups: groups };
  }

  function buttonInfo(b, steps) {
    var stepIndex = steps.length ? steps.findIndex(function (s) { return s.contains(b); }) : null;
    return {
      ref: ref(b),
      tag: b.tagName.toLowerCase(),
      type: (b.getAttribute('type') || (b.tagName === 'BUTTON' ? 'submit' : 'button')).toLowerCase(),
      name: accName(b),
      disabled: !!b.disabled,
      visible: visible(b),
      stepIndex: stepIndex,
      candidates: candidates(b),
      stepCandidates: stepIndex !== null && stepIndex >= 0 ? candidates(b, { scope: steps[stepIndex] }) : null,
    };
  }

  function liveRegions(root) {
    return arr(root.querySelectorAll('[role="alert"], [role="status"], [aria-live]'))
      .filter(function (el) { return el.getAttribute('aria-live') !== 'off'; })
      .map(function (el) {
        return {
          ref: ref(el),
          role: el.getAttribute('role'),
          ariaLive: el.getAttribute('aria-live'),
          text: textOf(el),
          visible: visible(el),
          candidates: candidates(el),
        };
      });
  }

  function formInfo(form) {
    var steps = stepContainers(form);
    var fg = fieldGroups(form);
    return {
      ref: ref(form),
      id: form.id || null,
      name: accName(form),
      visible: visible(form),
      candidates: candidates(form),
      steps: steps.map(function (s, i) {
        var title = s.querySelector('legend, h1, h2, h3, h4');
        return {
          index: i,
          ref: ref(s),
          title: title ? textOf(title) : '',
          visible: visible(s),
          attributes: { 'data-step': s.getAttribute('data-step') },
          candidates: candidates(s),
        };
      }),
      fields: fg.groups.map(function (g) { return fieldInfo(form, g, fg.all, steps); }),
      buttons: arr(form.querySelectorAll('button, input[type="submit"], input[type="button"], input[type="reset"]')).map(function (b) {
        return buttonInfo(b, steps);
      }),
      liveRegions: liveRegions(form),
    };
  }

  function forms() {
    return arr(document.querySelectorAll('form')).map(formInfo);
  }

  function formByRef(r) {
    var f = byRef(r);
    return f && f.tagName === 'FORM' ? f : null;
  }

  /** Current state of every field of a form: visibility, values, error state. */
  function formState(formRef) {
    var form = formByRef(formRef);
    if (!form) return null;
    var steps = stepContainers(form);
    var fg = fieldGroups(form);
    return {
      url: location.href,
      visible: visible(form),
      steps: steps.map(function (s, i) { return { index: i, ref: ref(s), visible: visible(s) }; }),
      fields: fg.groups.map(function (g) {
        var el = g[0];
        var isRadio = (el.getAttribute('type') || '').toLowerCase() === 'radio';
        var fieldset = isRadio ? el.closest('fieldset') : null;
        var host = fieldset || el;
        var wrapper = isRadio && fieldset ? fieldset : wrapperOf(el, form, fg.all);
        var errorTexts = wrapper
          ? arr(wrapper.querySelectorAll('*'))
              .filter(function (e) {
                return arr(e.classList).some(function (c) { return /error|invalid/i.test(c); }) && visible(e) && textOf(e);
              })
              .map(function (e) { return { ref: ref(e), text: textOf(e), classes: arr(e.classList) }; })
          : [];
        return {
          key: keyOf(el),
          ref: ref(host),
          visible: visible(host),
          enabled: !g.every(function (c) { return c.disabled; }),
          value: isRadio ? ((g.filter(function (r) { return r.checked; })[0] || {}).value || '') : el.value,
          checked: el.type === 'checkbox' ? el.checked : null,
          invalid: g.some(function (c) { return c.getAttribute('aria-invalid') === 'true'; }),
          describedBy: describedBy(el),
          wrapperClasses: wrapper ? arr(wrapper.classList) : [],
          controlClasses: arr(el.classList),
          errorTexts: errorTexts,
          options: el.tagName === 'SELECT' ? selectOptions(el) : null,
        };
      }),
      liveRegions: liveRegions(form),
      buttons: arr(form.querySelectorAll('button, input[type="submit"]')).map(function (b) {
        return { ref: ref(b), name: accName(b), disabled: !!b.disabled, visible: visible(b) };
      }),
    };
  }

  // ---------- waiting and outcomes ----------

  function quietFor() {
    return Date.now() - S.lastChange;
  }
  function sleep(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  /** Resolve when no request is in flight and the DOM has been quiet for `quietMs` (or after maxMs). */
  async function waitIdle(maxMs, quietMs) {
    var start = Date.now();
    while (Date.now() - start < maxMs) {
      if (S.inflight === 0 && quietFor() >= quietMs) return { idle: true, ms: Date.now() - start };
      await sleep(50);
    }
    return { idle: false, ms: Date.now() - start, inflight: S.inflight };
  }

  /** Outermost hidden elements outside forms and page chrome: candidates for "panels" that may appear. */
  function hiddenRegions() {
    var scope = document.querySelector('main') || document.body;
    var list = arr(scope.querySelectorAll('*')).filter(function (el) {
      if (/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|OPTION|TRACK|SOURCE|BR)$/.test(el.tagName)) return false;
      if (el.closest('form')) return false;
      if (el.closest('[aria-roledescription="carousel"], [aria-roledescription="slide"]')) return false;
      return el.hidden || getComputedStyle(el).display === 'none';
    });
    return list
      .filter(function (el) {
        return !list.some(function (o) { return o !== el && o.contains(el); });
      })
      .map(ref);
  }

  function regionInfo(el) {
    var heading = el.querySelector('h1, h2, h3, h4, h5, h6, legend');
    var paragraphs = arr(el.querySelectorAll('p, [role="status"], [role="alert"], dd, li'))
      .filter(function (p) { return !p.closest('form') && visible(p) && textOf(p); })
      .map(function (p) { return { ref: ref(p), text: textOf(p), candidates: candidates(p) }; });
    var inner = arr(el.querySelectorAll('form'));
    return {
      ref: ref(el),
      visible: visible(el),
      heading: heading ? { ref: ref(heading), text: textOf(heading), level: /^H(\d)$/.test(heading.tagName) ? Number(heading.tagName[1]) : null, candidates: candidates(heading) } : null,
      text: textOf(el).slice(0, 1500),
      paragraphs: paragraphs,
      forms: inner.map(ref),
      inputs: controlsIn(el).map(function (c) {
        return { ref: ref(c), name: c.getAttribute('name'), accName: accName(c), autocomplete: c.getAttribute('autocomplete'), inputMode: c.getAttribute('inputmode'), type: c.type };
      }),
      buttons: arr(el.querySelectorAll('button, input[type="submit"]')).map(function (b) {
        return { ref: ref(b), name: accName(b), type: (b.getAttribute('type') || 'submit').toLowerCase(), disabled: !!b.disabled, visible: visible(b), candidates: candidates(b) };
      }),
      candidates: candidates(el),
    };
  }

  function outcome(beforeUrl, regionRefs) {
    var shown = (regionRefs || [])
      .map(byRef)
      .filter(function (el) { return el && visible(el); })
      .map(regionInfo);
    var invalid = arr(document.querySelectorAll('[aria-invalid="true"]')).filter(visible).map(function (el) {
      return ref(el);
    });
    var alerts = arr(document.querySelectorAll('[role="alert"]'))
      .filter(function (el) { return visible(el) && textOf(el); })
      .map(function (el) { return { ref: ref(el), text: textOf(el) }; });
    var h1 = document.querySelector('h1');
    return {
      url: location.href,
      title: document.title,
      h1: h1 ? textOf(h1) : null,
      urlChanged: location.href !== beforeUrl,
      shown: shown,
      invalidRefs: invalid,
      alerts: alerts,
      inflight: S.inflight,
      quietMs: quietFor(),
    };
  }

  /** Wait for the result of a submit: URL change, a revealed panel, or errors, once the page is idle. */
  async function waitOutcome(beforeUrl, regionRefs, maxMs, quietMs) {
    var start = Date.now();
    var o;
    for (;;) {
      o = outcome(beforeUrl, regionRefs);
      var idle = o.inflight === 0 && o.quietMs >= quietMs;
      if (o.urlChanged) break;
      if (idle && (o.shown.length || o.invalidRefs.length || o.alerts.length)) break;
      if (Date.now() - start >= maxMs) break;
      await sleep(100);
    }
    o.ms = Date.now() - start;
    return o;
  }

  // ---------- page inventory ----------

  function landmarkOf(el) {
    var lm = el.closest('header, nav, main, footer, aside, [role="banner"], [role="navigation"], [role="main"], [role="contentinfo"], [role="complementary"]');
    return lm ? roleOf(lm) || lm.tagName.toLowerCase() : null;
  }

  function pageInfo() {
    var meta = function (sel) {
      var m = document.querySelector(sel);
      return m ? m.getAttribute('content') : null;
    };
    var og = {};
    arr(document.querySelectorAll('meta[property^="og:"], meta[name^="twitter:"]')).forEach(function (m) {
      og[m.getAttribute('property') || m.getAttribute('name')] = m.getAttribute('content');
    });
    var canonical = document.querySelector('link[rel="canonical"]');
    var icon = document.querySelector('link[rel~="icon"]');
    var nav = performance.getEntriesByType('navigation')[0];
    return {
      url: location.href,
      title: document.title,
      lang: document.documentElement.getAttribute('lang'),
      meta: {
        description: meta('meta[name="description"]'),
        viewport: meta('meta[name="viewport"]'),
        robots: meta('meta[name="robots"]'),
        charset: document.characterSet,
        canonical: canonical ? canonical.href : null,
        favicon: icon ? icon.href : null,
        social: og,
      },
      headings: arr(document.querySelectorAll('h1, h2, h3, h4, h5, h6')).map(function (h) {
        return { level: Number(h.tagName[1]), text: textOf(h), visible: visible(h), landmark: landmarkOf(h), ref: ref(h) };
      }),
      landmarks: arr(document.querySelectorAll('header, nav, main, footer, aside, section[aria-label], section[aria-labelledby], form[aria-label], [role="banner"], [role="navigation"], [role="main"], [role="contentinfo"], [role="complementary"], [role="region"], [role="search"]'))
        .map(function (el) { return { role: roleOf(el), name: accName(el) || null, ref: ref(el) }; })
        .filter(function (l) { return l.role; }),
      skipLink: (function () {
        var a = document.querySelector('a[href^="#"]');
        if (!a) return null;
        var id = a.getAttribute('href').slice(1);
        return { text: textOf(a), href: a.getAttribute('href'), targetFound: !!(id && document.getElementById(id)), first: a === document.querySelector('a[href]') };
      })(),
      links: arr(document.querySelectorAll('a[href], area[href]')).map(function (a) {
        var raw = a.getAttribute('href');
        var hashTarget = raw && raw.charAt(0) === '#' && raw.length > 1 ? document.getElementById(decodeURIComponent(raw.slice(1))) : null;
        return {
          text: accName(a),
          href: raw,
          url: a.href,
          rel: a.getAttribute('rel'),
          target: a.getAttribute('target'),
          landmark: landmarkOf(a),
          visible: visible(a),
          hashTargetFound: raw && raw.charAt(0) === '#' && raw.length > 1 ? !!hashTarget : null,
        };
      }),
      images: arr(document.querySelectorAll('img')).map(function (img) {
        return {
          src: img.currentSrc || img.src,
          alt: img.getAttribute('alt'),
          role: img.getAttribute('role'),
          width: img.getAttribute('width'),
          height: img.getAttribute('height'),
          loading: img.getAttribute('loading'),
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          visible: visible(img),
          landmark: landmarkOf(img),
          ref: ref(img),
        };
      }),
      media: arr(document.querySelectorAll('video, audio')).map(function (m) {
        return {
          ref: ref(m),
          tag: m.tagName.toLowerCase(),
          src: m.currentSrc || m.getAttribute('src'),
          sources: arr(m.querySelectorAll('source')).map(function (s) { return { src: s.src, type: s.getAttribute('type') }; }),
          poster: m.getAttribute('poster') ? m.poster : null,
          attributes: {
            muted: m.hasAttribute('muted'),
            loop: m.hasAttribute('loop'),
            autoplay: m.hasAttribute('autoplay'),
            playsinline: m.hasAttribute('playsinline'),
            controls: m.hasAttribute('controls'),
            preload: m.getAttribute('preload'),
          },
          state: { paused: m.paused, muted: m.muted, readyState: m.readyState, duration: isFinite(m.duration) ? Math.round(m.duration * 100) / 100 : null, currentTime: Math.round(m.currentTime * 100) / 100 },
          tracks: arr(m.querySelectorAll('track')).map(function (t, i) {
            var tt = m.textTracks && m.textTracks[i];
            return { kind: t.getAttribute('kind'), src: t.src, srclang: t.getAttribute('srclang'), label: t.getAttribute('label'), default: t.hasAttribute('default'), mode: tt ? tt.mode : null };
          }),
          candidates: candidates(m),
        };
      }),
      performance: nav
        ? {
            domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd),
            loadMs: Math.round(nav.loadEventEnd),
            transferKb: Math.round((nav.transferSize || 0) / 102.4) / 10,
            resources: performance.getEntriesByType('resource').length,
          }
        : null,
      documentHeight: document.documentElement.scrollHeight,
    };
  }

  // ---------- components ----------

  var INTERACTIVE = 'button, select, input, textarea, video, audio, a[href], [tabindex="0"], table';

  function bemBlock(el) {
    return arr(el.classList).some(function (c) { return /^cmp-[a-z0-9-]+$/.test(c) && !/--/.test(c); });
  }
  function hookAttr(el) {
    var h = null;
    arr(el.attributes).forEach(function (a) {
      if (!h && /^data-.*hook$/.test(a.name)) h = a.value;
    });
    if (h) return h;
    var js = arr(el.classList).filter(function (c) { return /^js-/.test(c); })[0];
    return js ? js.slice(3) : null;
  }
  function contentBearing(el) {
    if (el.querySelector(INTERACTIVE) || el.matches('[tabindex="0"]')) return true;
    return el.querySelectorAll('li').length >= 2 || !!el.querySelector('img, video');
  }

  /** Component roots in <main>: labelled regions, blocks, CMS components, standalone controls. */
  function componentRoots() {
    var main = document.querySelector('main') || document.body;
    var strong = [];
    var weak = [];
    arr(main.querySelectorAll('*')).forEach(function (el) {
      if (el.closest('form')) return;
      var rd = el.getAttribute('aria-roledescription');
      var role = el.getAttribute('role');
      var labelled = el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby');
      var isStrong =
        (rd && rd !== 'slide') ||
        (role === 'region' && labelled) ||
        (el.tagName === 'SECTION' && labelled) ||
        el.hasAttribute('data-block-name') ||
        el.classList.contains('block') ||
        (bemBlock(el) && hookAttr(el));
      if (isStrong && visible(el) && !el.querySelector('form') && contentBearing(el)) strong.push(el);
      else if (role === 'group' && labelled && el.querySelector('button, input, select') && !el.closest('[aria-roledescription]')) weak.push(el);
    });
    // Standalone labelled controls outside forms (e.g. a filter <select>): root = parent holding the label.
    arr(main.querySelectorAll('select, input, textarea')).forEach(function (c) {
      if (c.closest('form') || c.type === 'hidden' || !visible(c)) return;
      var lab = c.labels && c.labels[0];
      var root = lab && c.parentElement && c.parentElement.contains(lab) ? c.parentElement : c;
      weak.push(root);
    });
    var roots = strong.filter(function (el) {
      return !strong.some(function (o) { return o !== el && o.contains(el); });
    });
    weak.forEach(function (w) {
      if (roots.some(function (r) { return r.contains(w) || w.contains(r); })) return;
      // Promote a weak root to its parent while the parent is a component block with nothing else in it.
      var cur = w;
      var p = cur.parentElement;
      while (p && p !== main && bemBlock(p) && !p.querySelector('h1, h2, h3') && !roots.some(function (r) { return p.contains(r); })) {
        cur = p;
        p = p.parentElement;
      }
      if (roots.indexOf(cur) === -1) roots.push(cur);
    });
    roots.sort(function (a, b) {
      return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });
    return roots;
  }

  function componentInfo(el) {
    var heading = el.querySelector('h1, h2, h3, h4, h5, h6');
    var sectionHeading = null;
    var sec = el.parentElement && el.parentElement.closest('section, .section, div');
    if (sec) {
      var hs = arr(sec.querySelectorAll('h2, h3')).filter(function (h) { return !el.contains(h); });
      if (hs[0]) sectionHeading = textOf(hs[0]);
    }
    var data = {};
    arr(el.attributes).forEach(function (a) {
      if (a.name.indexOf('data-') === 0 && a.name !== REF) data[a.name] = a.value;
    });
    return {
      ref: ref(el),
      tag: el.tagName.toLowerCase(),
      role: roleOf(el),
      roleDescription: el.getAttribute('aria-roledescription'),
      name: accName(el) || null,
      hook: hookAttr(el),
      classes: arr(el.classList),
      data: data,
      heading: heading ? textOf(heading) : null,
      sectionHeading: sectionHeading,
      visible: visible(el),
      tabIndex: el.getAttribute('tabindex'),
      describedBy: el.getAttribute('aria-describedby') ? idsText(el.getAttribute('aria-describedby')) : null,
      candidates: candidates(el),
      controls: arr(el.querySelectorAll('button, select, input, a[href], [role="button"], [role="tab"]'))
        .map(function (c) {
          return {
            ref: ref(c),
            tag: c.tagName.toLowerCase(),
            role: roleOf(c),
            name: accName(c),
            type: c.getAttribute('type'),
            visible: visible(c),
            disabled: !!c.disabled,
            href: c.getAttribute('href'),
            hook: hookAttr(c),
            aria: {
              pressed: c.getAttribute('aria-pressed'),
              current: c.getAttribute('aria-current'),
              expanded: c.getAttribute('aria-expanded'),
              controls: c.getAttribute('aria-controls'),
              label: c.getAttribute('aria-label'),
            },
            options: c.tagName === 'SELECT' ? selectOptions(c) : null,
            candidates: candidates(c),
          };
        }),
      liveRegions: liveRegions(el),
      counts: {
        slides: el.querySelectorAll('[aria-roledescription="slide"]').length,
        visibleSlides: arr(el.querySelectorAll('[aria-roledescription="slide"]')).filter(visible).length,
        listItems: el.querySelectorAll('li').length,
        tables: el.querySelectorAll('table').length,
        visibleTables: arr(el.querySelectorAll('table')).filter(visible).length,
        images: el.querySelectorAll('img').length,
        videos: el.querySelectorAll('video').length,
        links: el.querySelectorAll('a[href]').length,
      },
      slides: arr(el.querySelectorAll('[aria-roledescription="slide"]')).map(function (s) {
        return { name: accName(s) || s.getAttribute('aria-label'), visible: visible(s) };
      }),
      tables: arr(el.querySelectorAll('table')).map(function (t) {
        return { caption: accName(t), visible: visible(t), columns: arr(t.querySelectorAll('thead th')).map(function (th) { return th.getAttribute('abbr') || textOf(th); }) };
      }),
    };
  }

  function components() {
    return componentRoots().map(componentInfo);
  }

  // ---------- small helpers for the engine ----------

  function valueOf(r) {
    var el = byRef(r);
    if (!el) return null;
    return { value: el.value, length: (el.value || '').length, checked: el.checked === undefined ? null : el.checked, disabled: !!el.disabled };
  }
  function exists(r) {
    var el = byRef(r);
    return { exists: !!el, visible: el ? visible(el) : false, enabled: el ? !el.disabled : false };
  }
  function regionByRef(r) {
    var el = byRef(r);
    return el ? regionInfo(el) : null;
  }
  function tagSelector(sel) {
    var el = document.querySelector(sel);
    return el ? ref(el) : null;
  }

  var api = {
    version: 1,
    forms: forms,
    formState: formState,
    waitIdle: waitIdle,
    hiddenRegions: hiddenRegions,
    outcome: outcome,
    waitOutcome: waitOutcome,
    pageInfo: pageInfo,
    components: components,
    regionInfo: regionByRef,
    valueOf: valueOf,
    exists: exists,
    tagSelector: tagSelector,
  };
  window.__qa = {
    version: 1,
    run: function (method, args) {
      if (!Object.prototype.hasOwnProperty.call(api, method) || typeof api[method] !== 'function') {
        throw new Error('Unknown __qa method: ' + method);
      }
      return api[method].apply(null, args || []);
    },
  };
})();
