/* Events page: featured carousel, month calendar, category filter. */
(function () {
  'use strict';
  var theme = document.documentElement.getAttribute('data-site-theme') || 'classic';
  function sel(name) { return theme === 'classic' ? '[data-cmp-hook="' + name + '"]' : '.js-' + name; }
  function q(root, name) { return (root || document).querySelector(sel(name)); }
  function qa(root, name) { return Array.prototype.slice.call((root || document).querySelectorAll(sel(name))); }
  function setText(button, text) {
    var inner = button.querySelector('.cmp-button__text');
    (inner || button).textContent = text;
  }
  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- Carousel ----
  var carousel = q(document, 'carousel');
  if (carousel) {
    var slides = qa(carousel, 'slide');
    var dots = qa(carousel, 'carousel-dot');
    var track = q(carousel, 'carousel-track');
    var toggle = q(carousel, 'carousel-toggle');
    var SLIDE_ACTIVE = theme === 'classic' ? 'cmp-carousel__item--active' : 'active';
    var DOT_ACTIVE = theme === 'classic' ? 'cmp-carousel__indicator--active' : 'active';
    var index = 0;
    var playing = !reducedMotion;
    var timer = null;

    var go = function (i, fromUser) {
      index = (i + slides.length) % slides.length;
      slides.forEach(function (s, n) {
        s.hidden = n !== index;
        s.classList.toggle(SLIDE_ACTIVE, n === index);
      });
      dots.forEach(function (d, n) {
        d.classList.toggle(DOT_ACTIVE, n === index);
        if (n === index) d.setAttribute('aria-current', 'true');
        else d.removeAttribute('aria-current');
      });
      if (fromUser) setPlaying(false);
    };
    var setPlaying = function (on) {
      playing = on;
      setText(toggle, on ? 'Pause slide show' : 'Play slide show');
      track.setAttribute('aria-live', on ? 'off' : 'polite');
      clearInterval(timer);
      if (on) {
        timer = setInterval(function () {
          var busy = carousel.matches(':hover') || carousel.contains(document.activeElement);
          if (!busy) go(index + 1, false);
        }, 6000);
      }
    };

    q(carousel, 'carousel-prev').addEventListener('click', function () { go(index - 1, true); });
    q(carousel, 'carousel-next').addEventListener('click', function () { go(index + 1, true); });
    dots.forEach(function (d) {
      d.addEventListener('click', function () { go(Number(d.dataset.index), true); });
    });
    toggle.addEventListener('click', function () { setPlaying(!playing); });
    setPlaying(playing);
  }

  // ---- Calendar ----
  var calendar = q(document, 'calendar');
  if (calendar) {
    var months = qa(calendar, 'calendar-month');
    var label = q(calendar, 'calendar-label');
    var prev = q(calendar, 'calendar-prev');
    var nextBtn = q(calendar, 'calendar-next');
    var month = 0;
    var showMonth = function (i) {
      month = Math.max(0, Math.min(months.length - 1, i));
      months.forEach(function (m, n) { m.hidden = n !== month; });
      label.textContent = months[month].dataset.label;
      prev.disabled = month === 0;
      nextBtn.disabled = month === months.length - 1;
    };
    prev.addEventListener('click', function () { showMonth(month - 1); });
    nextBtn.addEventListener('click', function () { showMonth(month + 1); });
    showMonth(0);
  }

  // ---- Category filter (buttons in classic, a select in modern) ----
  var cards = qa(document, 'event-card');
  var status = q(document, 'filter-status');
  var buttons = qa(document, 'filter-button');
  var select = q(document, 'filter-select');
  function labelFor(category) {
    if (select) {
      var opt = select.querySelector('option[value="' + category + '"]');
      return opt ? opt.textContent : category;
    }
    var b = buttons.filter(function (x) { return x.dataset.category === category; })[0];
    return b ? b.textContent : category;
  }
  function applyFilter(category) {
    var shown = 0;
    cards.forEach(function (c) {
      var visible = category === 'all' || c.dataset.category === category;
      c.hidden = !visible;
      if (visible) shown += 1;
    });
    buttons.forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.category === category)); });
    if (status) {
      status.textContent = category === 'all'
        ? 'Showing all ' + shown + ' events.'
        : 'Showing ' + shown + ' of ' + cards.length + ' events: ' + labelFor(category) + '.';
    }
  }
  buttons.forEach(function (b) {
    b.addEventListener('click', function () { applyFilter(b.dataset.category); });
  });
  if (select) select.addEventListener('change', function () { applyFilter(select.value); });
  if (cards.length) applyFilter('all');
})();
