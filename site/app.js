(function () {
  var root = document.documentElement;

  /* ---- 1. Language Switcher ---- */
  var savedLang = null;
  try { savedLang = localStorage.getItem('rdk-lang'); } catch (e) {}
  var currentLang = savedLang === 'en' ? 'en' : 'ko';

  function setLang(lang) {
    currentLang = lang === 'en' ? 'en' : 'ko';
    root.lang = currentLang;
    document.title = currentLang === 'ko'
      ? 'Readdikulus · 논문, 이제 무섭지 않게'
      : 'Readdikulus · Papers, now less scary';
    document.querySelectorAll('[data-lang]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', String(btn.getAttribute('data-lang') === currentLang));
    });
    try { localStorage.setItem('rdk-lang', currentLang); } catch (e) {}
    syncDemoModeBadge();
    filterFeatures();
  }

  document.querySelectorAll('[data-lang]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      setLang(btn.getAttribute('data-lang'));
    });
  });

  /* ---- 2. Light / Dark Theme Toggle ---- */
  var savedTheme = null;
  try { savedTheme = localStorage.getItem('rdk-site-theme'); } catch (e) {}
  var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  var currentTheme = savedTheme || (prefersDark ? 'dark' : 'light');

  function setTheme(theme) {
    currentTheme = theme === 'dark' ? 'dark' : 'light';
    root.setAttribute('data-theme', currentTheme);
    try { localStorage.setItem('rdk-site-theme', currentTheme); } catch (e) {}
  }

  setTheme(currentTheme);
  var themeToggle = document.getElementById('themeToggle');
  if (themeToggle) {
    themeToggle.addEventListener('click', function () {
      setTheme(currentTheme === 'dark' ? 'light' : 'dark');
    });
  }

  /* ---- 3. Annotated Hero Hotspots ---- */
  var heroPins = Array.prototype.slice.call(document.querySelectorAll('.pin[data-pin]'));
  var heroCards = Array.prototype.slice.call(document.querySelectorAll('.pin-card[data-pin]'));

  function selectHeroPin(idx) {
    heroPins.forEach(function (el) {
      el.classList.toggle('is-active', el.getAttribute('data-pin') === idx);
    });
    heroCards.forEach(function (el) {
      var active = el.getAttribute('data-pin') === idx;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-selected', String(active));
    });
  }

  heroPins.forEach(function (pin) {
    var idx = pin.getAttribute('data-pin');
    pin.addEventListener('click', function () { selectHeroPin(idx); });
    pin.addEventListener('mouseenter', function () { selectHeroPin(idx); });
  });
  heroCards.forEach(function (card) {
    var idx = card.getAttribute('data-pin');
    card.addEventListener('click', function () { selectHeroPin(idx); });
    card.addEventListener('mouseenter', function () { selectHeroPin(idx); });
  });

  /* ---- 4. Interactive Live Micro-Demo ---- */
  var demoWindow = document.getElementById('demoWindow');
  var demoCols = document.getElementById('demoCols');
  var demoEasyBtn = document.getElementById('demoEasyBtn');
  var demoModeBadge = document.getElementById('demoModeBadge');
  var paraFaithful = document.querySelector('.demo-para-faithful');
  var paraEasy = document.querySelector('.demo-para-easy');
  var hoverCard = document.getElementById('demoHoverCard');
  var dhcCite = document.getElementById('dhcCite');
  var dhcFig = document.getElementById('dhcFig');
  var isEasy = false;
  var activePreview = null;
  var pinnedPreview = null;

  function syncDemoModeBadge() {
    if (!demoModeBadge) return;
    demoModeBadge.classList.toggle('is-easy', isEasy);
    if (isEasy) {
      demoModeBadge.innerHTML = '<span class="ko">쉬운 번역 ON</span><span class="en">Easy Mode ON</span>';
    } else {
      demoModeBadge.innerHTML = '<span class="ko">충실한 번역</span><span class="en">Faithful</span>';
    }
  }

  function highlightPair(sentId) {
    document.querySelectorAll('#demoWindow .sent').forEach(function (el) {
      el.classList.toggle('is-pair', Boolean(sentId) && el.getAttribute('data-s') === sentId);
    });
  }

  document.querySelectorAll('#demoWindow .sent').forEach(function (el) {
    var id = el.getAttribute('data-s');
    el.addEventListener('mouseenter', function () { highlightPair(id); });
    el.addEventListener('mouseleave', function () { highlightPair(null); });
    el.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('.inline-ref')) return;
      var already = el.classList.contains('is-pair');
      highlightPair(already ? null : id);
    });
  });

  if (demoEasyBtn) {
    demoEasyBtn.addEventListener('click', function () {
      isEasy = !isEasy;
      demoEasyBtn.setAttribute('aria-pressed', String(isEasy));
      if (demoWindow) demoWindow.classList.toggle('is-easy', isEasy);
      if (paraFaithful) paraFaithful.hidden = isEasy;
      if (paraEasy) paraEasy.hidden = !isEasy;
      if (demoCols && demoCols.getAttribute('data-view') === 'en' && isEasy) {
        setDemoCols('both');
      }
      syncDemoModeBadge();
    });
  }

  function setDemoCols(mode) {
    if (!demoCols) return;
    demoCols.setAttribute('data-view', mode);
    document.querySelectorAll('[data-cols]').forEach(function (b) {
      b.classList.toggle('is-on', b.getAttribute('data-cols') === mode);
    });
  }

  document.querySelectorAll('[data-cols]').forEach(function (b) {
    b.addEventListener('click', function () {
      setDemoCols(b.getAttribute('data-cols'));
    });
  });

  function showHoverPreview(kind, pin) {
    if (!hoverCard || !dhcCite || !dhcFig) return;
    if (pin !== undefined) pinnedPreview = pin ? kind : null;
    activePreview = kind;
    hoverCard.hidden = !kind;
    dhcCite.hidden = kind !== 'cite';
    dhcFig.hidden = kind !== 'fig';
    document.querySelectorAll('.inline-ref').forEach(function (b) {
      b.classList.toggle('is-open', b.getAttribute('data-preview') === kind);
    });
  }

  document.querySelectorAll('.inline-ref').forEach(function (btn) {
    var kind = btn.getAttribute('data-preview');
    btn.addEventListener('mouseenter', function () {
      if (!pinnedPreview) showHoverPreview(kind);
    });
    btn.addEventListener('mouseleave', function () {
      if (!pinnedPreview) showHoverPreview(null);
    });
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (pinnedPreview === kind) {
        showHoverPreview(null, false);
      } else {
        showHoverPreview(kind, true);
      }
    });
  });

  document.querySelectorAll('[data-trigger-preview]').forEach(function (btn) {
    var kind = btn.getAttribute('data-trigger-preview');
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (pinnedPreview === kind) {
        showHoverPreview(null, false);
      } else {
        showHoverPreview(kind, true);
      }
    });
  });

  if (demoCols) {
    demoCols.addEventListener('mouseleave', function () {
      if (!pinnedPreview && activePreview) showHoverPreview(null);
    });
  }
  document.addEventListener('click', function (e) {
    if (!activePreview) return;
    if (hoverCard && !hoverCard.contains(e.target)) {
      showHoverPreview(null, false);
    }
  });

  var copyEqBtn = document.getElementById('demoCopyEq');
  if (copyEqBtn) {
    var latexStr = '\\mathcal{L}_{\\mathrm{RL}} = -\\mathbb{E}_{p \\sim \\pi_\\theta}\\big[R_{\\mathrm{exec}}(p, I) - \\beta \\cdot D_{\\mathrm{KL}}(\\pi_\\theta \\Vert \\pi_{\\mathrm{ref}})\\big]';
    var copyTimer = null;
    copyEqBtn.addEventListener('click', function () {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(latexStr).catch(function () {});
      }
      copyEqBtn.classList.add('is-copied');
      clearTimeout(copyTimer);
      copyTimer = setTimeout(function () {
        copyEqBtn.classList.remove('is-copied');
      }, 1800);
    });
  }

  /* ---- 5. Workspace Tour Tabs ---- */
  var tourTabs = Array.prototype.slice.call(document.querySelectorAll('[data-tour]'));
  var tourPanels = Array.prototype.slice.call(document.querySelectorAll('[data-tour-panel]'));

  function selectTour(id) {
    tourTabs.forEach(function (tab) {
      var active = tab.getAttribute('data-tour') === id;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    tourPanels.forEach(function (panel) {
      var active = panel.getAttribute('data-tour-panel') === id;
      panel.hidden = !active;
      panel.classList.toggle('is-active', active);
    });
  }

  tourTabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      selectTour(tab.getAttribute('data-tour'));
    });
  });

  /* ---- 6. Fullscreen Screenshot Lightbox ---- */
  var lightbox = document.getElementById('lightbox');
  var lightboxImg = document.getElementById('lightboxImg');
  var lightboxCaption = document.getElementById('lightboxCaption');

  function openLightbox(src, koCap, enCap) {
    if (!lightbox || !lightboxImg) return;
    lightboxImg.src = src;
    lightboxImg.alt = currentLang === 'ko' ? koCap : enCap;
    if (lightboxCaption) {
      lightboxCaption.textContent = currentLang === 'ko' ? koCap : enCap;
    }
    lightbox.hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closeLightbox() {
    if (!lightbox) return;
    lightbox.hidden = true;
    document.body.style.overflow = '';
  }

  document.querySelectorAll('[data-lightbox-src]').forEach(function (trigger) {
    trigger.addEventListener('click', function () {
      openLightbox(
        trigger.getAttribute('data-lightbox-src'),
        trigger.getAttribute('data-lightbox-ko') || '',
        trigger.getAttribute('data-lightbox-en') || ''
      );
    });
  });

  document.querySelectorAll('[data-lightbox-close]').forEach(function (el) {
    el.addEventListener('click', closeLightbox);
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (lightbox && !lightbox.hidden) closeLightbox();
      if (activePreview) showHoverPreview(null, false);
    }
  });

  /* ---- 7. Feature List: filter and current group ---- */
  function filterFeatures() {
    var input = document.getElementById('allFilter');
    if (!input) return;
    var hint = input.getAttribute('data-' + currentLang);
    input.placeholder = hint;
    input.setAttribute('aria-label', hint);
    var words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    var found = 0;
    document.querySelectorAll('.all-group').forEach(function (group) {
      var inTitle = group.querySelector('h3').textContent.toLowerCase();
      var left = 0;
      group.querySelectorAll('.all-item').forEach(function (item) {
        // Both languages count, so an English term also finds its Korean entry.
        var text = inTitle + ' ' + item.textContent.toLowerCase();
        var hit = words.every(function (w) { return text.indexOf(w) >= 0; });
        item.hidden = !hit;
        if (hit) left += 1;
      });
      group.hidden = !left;
      var link = document.querySelector('.all-nav a[href="#' + group.id + '"]');
      link.hidden = !left;
      found += left;
    });
    document.getElementById('allNone').hidden = found > 0;
    if (allWords !== input.value) document.getElementById('allBody').scrollTop = 0;
    allWords = input.value;
    markGroup();
  }
  var allFilter = document.getElementById('allFilter');
  if (allFilter) allFilter.addEventListener('input', filterFeatures);

  // The list scrolls inside its own box, so the group links move the box and never the page.
  var allWords = '';
  function groupTop(group) {
    var box = document.getElementById('allBody');
    return group.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
  }
  function markGroup() {
    var box = document.getElementById('allBody');
    var shown = Array.prototype.slice.call(box.querySelectorAll('.all-group:not([hidden])'));
    var now = shown[0];
    shown.forEach(function (g) { if (groupTop(g) <= box.scrollTop + 80) now = g; });
    if (box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 2) now = shown[shown.length - 1];
    document.querySelectorAll('.all-nav a').forEach(function (a) {
      var on = !!now && a.getAttribute('href') === '#' + now.id;
      if (on && !a.classList.contains('is-active')) {
        var row = a.parentNode;
        if (row.scrollWidth > row.clientWidth) row.scrollLeft = a.offsetLeft - row.offsetLeft - 20;
      }
      a.classList.toggle('is-active', on);
    });
  }
  document.querySelectorAll('.all-nav a').forEach(function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      var box = document.getElementById('allBody');
      var calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
      box.scrollTo({ top: groupTop(document.querySelector(a.getAttribute('href'))) - 24, behavior: calm ? 'auto' : 'smooth' });
    });
  });
  document.getElementById('allBody').addEventListener('scroll', markGroup, { passive: true });

  /* ---- 8. Scroll Reveal ---- */
  if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('in');
          io.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -80px 0px' });
    document.querySelectorAll('main > section:not(.hero)').forEach(function (sec) {
      sec.classList.add('reveal');
      io.observe(sec);
    });
  }

  setLang(currentLang);
})();
