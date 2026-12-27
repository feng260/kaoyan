/* 日拱官网交互脚本：无依赖、可离线、可降级 */
(function () {
  'use strict';

  var API_BASE = 'https://api.sunpush.top';
  var FALLBACK_VERSION = '1.0.0-beta14';
  var root = document.documentElement;
  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function $(sel, ctx) {
    return (ctx || document).querySelector(sel);
  }

  function $all(sel, ctx) {
    return Array.prototype.slice.call((ctx || document).querySelectorAll(sel));
  }

  /* ---------- 顶栏：滚动状态 / 阅读进度 / 导航高亮 / 回到顶部 ---------- */
  var header = $('.site-head');
  var toTop = $('#toTop');
  var ring = $('.to-top .ring');
  var RING_LEN = 132;
  var navLinks = $all('.nav a[href^="#"]');
  var spySections = [];

  navLinks.forEach(function (a) {
    var id = a.getAttribute('href').slice(1);
    var el = document.getElementById(id);
    if (el) spySections.push({ id: id, el: el, link: a });
  });

  var ticking = false;

  function updateOnScroll() {
    ticking = false;
    var y = window.pageYOffset || root.scrollTop || 0;
    var doc = document.documentElement;
    var max = Math.max(1, doc.scrollHeight - window.innerHeight);
    var progress = Math.min(1, Math.max(0, y / max));

    if (header) {
      header.classList.toggle('scrolled', y > 8);
      header.style.setProperty('--progress', progress.toFixed(4));
    }

    /* 菜单展开后页面一滚动就收起，避免浮层跟着卡片乱飘 */
    if (nav && nav.classList.contains('open') && y > 90) closeNav();

    if (toTop) toTop.classList.toggle('is-show', y > 680);
    if (ring) ring.style.setProperty('--ring', (RING_LEN * (1 - progress)).toFixed(1));

    if (spySections.length) {
      var current = '';
      var line = y + 150;
      spySections.forEach(function (s) {
        if (s.el.offsetTop <= line) current = s.id;
      });
      if (window.innerHeight + y >= doc.scrollHeight - 4) {
        current = spySections[spySections.length - 1].id;
      }
      spySections.forEach(function (s) {
        s.link.classList.toggle('is-active', s.id === current);
      });
    }
  }

  function requestScrollUpdate() {
    if (ticking) return;
    ticking = true;
    if (window.requestAnimationFrame) {
      window.requestAnimationFrame(updateOnScroll);
    } else {
      setTimeout(updateOnScroll, 30);
    }
  }

  window.addEventListener('scroll', requestScrollUpdate, { passive: true });
  window.addEventListener('resize', requestScrollUpdate);
  updateOnScroll();

  /* ---------- 移动端菜单 ---------- */
  var toggle = $('#navToggle');
  var nav = $('#nav');

  function closeNav() {
    if (!nav || !toggle) return;
    nav.classList.remove('open');
    if (header) header.classList.remove('menu-open');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', '打开导航菜单');
  }

  if (toggle && nav) {
    toggle.addEventListener('click', function () {
      var open = nav.classList.toggle('open');
      if (header) header.classList.toggle('menu-open', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      toggle.setAttribute('aria-label', open ? '关闭导航菜单' : '打开导航菜单');
    });
    nav.addEventListener('click', function (e) {
      if (e.target.closest('a')) closeNav();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeNav();
    });
    document.addEventListener('click', function (e) {
      if (!nav.classList.contains('open')) return;
      if (nav.contains(e.target) || toggle.contains(e.target)) return;
      closeNav();
    });
    window.addEventListener('resize', function () {
      if (nav.classList.contains('open') && window.innerWidth > 900) closeNav();
    });
  }

  /* ---------- 滚动显现：逐个进入时淡入上移 ---------- */
  var revealEls = $all('[data-reveal]');

  if (revealEls.length && 'IntersectionObserver' in window && !reduceMotion) {
    root.classList.add('reveal-ready');
    revealEls.forEach(function (el) {
      var delay = el.getAttribute('data-reveal');
      if (delay) el.style.setProperty('--rd', delay + 'ms');
    });

    var revealIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-in');
        revealIO.unobserve(entry.target);
      });
    }, { threshold: 0.08, rootMargin: '0px 0px -6% 0px' });

    revealEls.forEach(function (el) { revealIO.observe(el); });
  }

  /* ---------- 便利贴：把今天的三个任务点掉 ---------- */
  var note = $('.sticky-note');

  if (note) {
    var noteItems = $all('.sticky-item', note);
    var noteCount = $('.sticky-count', note);

    var syncNote = function () {
      var done = noteItems.filter(function (btn) {
        return btn.getAttribute('aria-pressed') === 'true';
      }).length;
      if (noteCount) noteCount.textContent = done + '/' + noteItems.length;
      note.classList.toggle('is-done', done === noteItems.length);
    };

    noteItems.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var pressed = btn.getAttribute('aria-pressed') === 'true';
        btn.setAttribute('aria-pressed', pressed ? 'false' : 'true');
        syncNote();
      });
    });

    syncNote();
  }

  /* ---------- 学霸模式：标准 / 严格切换 ---------- */
  var modeWrap = $('.mode-switch');

  if (modeWrap) {
    var modeBtns = $all('.mode-btn', modeWrap);
    var modeLine = $('.mode-line');
    var rules = $all('.rules [data-rule]');

    var setMode = function (mode, silent) {
      modeBtns.forEach(function (btn) {
        var on = btn.getAttribute('data-mode') === mode;
        btn.classList.toggle('is-on', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      rules.forEach(function (row) {
        row.classList.toggle('is-on', row.getAttribute('data-rule') === mode);
      });
      if (!modeLine) return;

      var text = modeLine.getAttribute(mode === 'strict' ? 'data-strict' : 'data-std');
      if (silent || reduceMotion) {
        modeLine.textContent = text;
        return;
      }
      modeLine.classList.add('is-swap');
      setTimeout(function () {
        modeLine.textContent = text;
        modeLine.classList.remove('is-swap');
      }, 180);
    };

    modeBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        setMode(btn.getAttribute('data-mode'));
      });
    });

    setMode('std', true);
  }

  /* ---------- 小票：进入视口时逐条“打印”，可重播 ---------- */
  var slip = $('.slip');

  if (slip) {
    var slipItems = $all('li', slip);
    var replayBtn = $('.slip-replay', slip);
    var slipTimers = [];
    var slipPlayed = false;

    var playSlip = function () {
      slipTimers.forEach(clearTimeout);
      slipTimers = [];

      if (reduceMotion) {
        slipItems.forEach(function (li) { li.classList.add('is-on'); });
        return;
      }

      slipItems.forEach(function (li) { li.classList.remove('is-on'); });
      slipItems.forEach(function (li, i) {
        slipTimers.push(setTimeout(function () {
          li.classList.add('is-on');
        }, 240 + i * 480));
      });
    };

    if (replayBtn) {
      replayBtn.addEventListener('click', playSlip);
    }

    if ('IntersectionObserver' in window && !reduceMotion) {
      root.classList.add('motion-ready');
      var slipIO = new IntersectionObserver(function (entries, observer) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting || slipPlayed) return;
          slipPlayed = true;
          playSlip();
          observer.unobserve(entry.target);
        });
      }, { threshold: 0.35 });
      slipIO.observe(slip);
    } else {
      slipItems.forEach(function (li) { li.classList.add('is-on'); });
    }
  }

  /* ---------- 常见问题：一次只展开一项 ---------- */
  var faqItems = $all('.faq-item');

  faqItems.forEach(function (item) {
    item.addEventListener('toggle', function () {
      if (!item.open) return;
      faqItems.forEach(function (other) {
        if (other !== item && other.open) other.open = false;
      });
    });
  });

  /* ---------- 下载地址：从发布接口读取最新版本，失败时保留静态兜底 ---------- */
  function formatSize(bytes) {
    if (!bytes || !isFinite(bytes)) return '';
    var mb = bytes / (1024 * 1024);
    return mb >= 1 ? '约 ' + mb.toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }

  function applyRelease(latest) {
    if (!latest || !latest.downloadUrl) return;
    var url = API_BASE + latest.downloadUrl;
    $all('.js-download').forEach(function (a) {
      a.setAttribute('href', url);
    });
    var version = latest.versionName || FALLBACK_VERSION;
    $all('[data-dl-version]').forEach(function (el) {
      el.textContent = 'v' + version;
    });
    var size = formatSize(latest.fileSize);
    if (size) {
      $all('[data-dl-size]').forEach(function (el) {
        el.textContent = 'APK ' + size;
      });
    }
    $all('.foot-col li > span').forEach(function (el) {
      if (el.textContent.indexOf('当前版本') === 0) el.textContent = '当前版本 ' + version;
    });
    var ld = document.querySelector('script[type="application/ld+json"]');
    if (ld) {
      try {
        var data = JSON.parse(ld.textContent);
        if (data && data.softwareVersion) {
          data.softwareVersion = version;
          ld.textContent = JSON.stringify(data);
        }
      } catch (e) { /* 忽略：结构化数据更新失败不影响页面 */ }
    }
  }

  if (window.fetch) {
    fetch(API_BASE + '/api/v1/app/latest', { method: 'GET', cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (data && data.latest) applyRelease(data.latest);
      })
      .catch(function () {
        /* 接口不可达或跨域受限：保持 HTML 里的静态兜底链接 */
      });
  }
})();
