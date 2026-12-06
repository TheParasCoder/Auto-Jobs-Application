// Job Application Assistant website: small progressive enhancements only. Everything works without it.
/* global document, window, IntersectionObserver */
(function () {
  'use strict';

  var root = document.documentElement;
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  root.classList.add('js');

  // "Add to Chrome": the ZIP download starts (the server sends it as an attachment, so this page stays),
  // then the install guide opens so the next step is right there.
  document.querySelectorAll('[data-next]').forEach(function (link) {
    link.addEventListener('click', function (event) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      var next = link.getAttribute('data-next');
      window.setTimeout(function () {
        if (window.location.pathname === next.split('#')[0]) {
          window.location.hash = next.split('#')[1] || '';
          showDownloadNotice();
        } else {
          window.location.assign(next);
        }
      }, 900);
    });
  });

  function showDownloadNotice() {
    var notice = document.getElementById('downloaded');
    if (!notice) return;
    notice.hidden = false;
    notice.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  }

  if (window.location.hash === '#downloaded') showDownloadNotice();

  // Copy buttons (chrome://extensions cannot be opened from a web page, so it has to be pasted).
  document.querySelectorAll('[data-copy]').forEach(function (button) {
    if (!navigator.clipboard) return;
    button.hidden = false;
    var label = button.textContent;
    button.addEventListener('click', function () {
      navigator.clipboard.writeText(button.getAttribute('data-copy')).then(
        function () {
          button.textContent = 'Copied';
          window.setTimeout(function () {
            button.textContent = label;
          }, 1800);
        },
        function () {
          button.textContent = 'Select and copy';
        },
      );
    });
  });

  // Gentle reveal while scrolling.
  var items = document.querySelectorAll('.reveal');
  if (reduceMotion || !('IntersectionObserver' in window)) {
    items.forEach(function (el) {
      el.classList.add('is-in');
    });
    return;
  }
  var observer = new IntersectionObserver(
    function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          observer.unobserve(entry.target);
        }
      });
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.08 },
  );
  items.forEach(function (el) {
    observer.observe(el);
  });
})();
