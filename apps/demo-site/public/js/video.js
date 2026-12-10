/* Video banner: play/pause, mute, captions, keyboard shortcuts (K or Space, M, C). */
(function () {
  'use strict';
  var theme = document.documentElement.getAttribute('data-site-theme') || 'classic';
  function sel(name) { return theme === 'classic' ? '[data-cmp-hook="' + name + '"]' : '.js-' + name; }
  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  Array.prototype.forEach.call(document.querySelectorAll(sel('video-banner')), function (root) {
    var video = root.querySelector(sel('video'));
    var playBtn = root.querySelector(sel('video-play'));
    var muteBtn = root.querySelector(sel('video-mute'));
    var ccBtn = root.querySelector(sel('video-captions'));
    var status = root.querySelector(sel('video-status'));
    if (!video) return;

    // Classic buttons show text; modern buttons are icons named by aria-label.
    function setLabel(button, text) {
      if (button.hasAttribute('aria-label')) button.setAttribute('aria-label', text);
      else button.textContent = text;
    }
    function track() {
      return video.textTracks && video.textTracks[0];
    }
    var interacted = false;
    root.addEventListener('pointerdown', function () { interacted = true; }, true);
    root.addEventListener('keydown', function () { interacted = true; }, true);
    function announce(text) {
      if (status && interacted) status.textContent = text;
    }
    function sync() {
      setLabel(playBtn, video.paused ? 'Play video' : 'Pause video');
      setLabel(muteBtn, video.muted ? 'Unmute' : 'Mute');
      var t = track();
      ccBtn.setAttribute('aria-pressed', String(!!t && t.mode === 'showing'));
      root.setAttribute('data-state', video.paused ? 'paused' : 'playing');
      root.setAttribute('data-muted', String(video.muted));
    }

    function togglePlay() {
      if (video.paused) {
        var p = video.play();
        if (p && p.catch) p.catch(function () { /* autoplay can be refused; state stays paused */ });
      } else {
        video.pause();
      }
    }
    function toggleMute() {
      video.muted = !video.muted;
      announce(video.muted ? 'Sound off' : 'Sound on');
    }
    function toggleCaptions() {
      var t = track();
      if (!t) return;
      t.mode = t.mode === 'showing' ? 'hidden' : 'showing';
      announce(t.mode === 'showing' ? 'Captions on' : 'Captions off');
      sync();
    }

    playBtn.addEventListener('click', togglePlay);
    muteBtn.addEventListener('click', toggleMute);
    ccBtn.addEventListener('click', toggleCaptions);
    video.addEventListener('play', function () { sync(); announce('Video playing'); });
    video.addEventListener('pause', function () { sync(); announce('Video paused'); });
    video.addEventListener('volumechange', sync);

    root.addEventListener('keydown', function (e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      var onControl = e.target.closest('button, a');
      var key = e.key.toLowerCase();
      if ((key === ' ' || key === 'enter') && onControl) return; // let buttons and links work normally
      if (key === ' ' || key === 'k') { e.preventDefault(); togglePlay(); }
      else if (key === 'm') { e.preventDefault(); toggleMute(); }
      else if (key === 'c') { e.preventDefault(); toggleCaptions(); }
    });

    var t = track();
    if (t) t.mode = 'hidden';
    sync();
    if (!reducedMotion) {
      var p = video.play();
      if (p && p.catch) p.catch(function () { sync(); });
    }
  });
})();
