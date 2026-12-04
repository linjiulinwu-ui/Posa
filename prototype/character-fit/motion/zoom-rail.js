// motion/zoom-rail.js — 舞台侧边缩放工具栏
//
// 规则：
//   · 只做相机 dolly（dist = base / scale）：缩相机，不缩几何、不改 fov、不改姿势
//   · 范围按当前角色的包围盒（pose-only 的相机距离以角色身高为基准），0.6×–2.5×
//   · 线性图标 + 白/半透明底 + 柔和圆角 + 阴影；触控区 ≥48×48
//   · 二级界面（收藏面板 / 角色页）打开时让位；软键盘弹出时让位；窄屏自适应
//   · 不遮角色面部：贴舞台右侧，不覆盖底部输入区
(function () {
  var MIN = 0.6, MAX = 2.5, KEY = 'posa.zoom.stage-scale';
  var LMIN = Math.log(MIN), LMAX = Math.log(MAX);
  var rail = null, opts = null, hidden = false, collapsed = false, keyboardOpen = false;

  function clampScale(v) { return Math.min(MAX, Math.max(MIN, v)); }

  function secondaryOpen() {
    var panes = document.querySelectorAll('.sheet');
    for (var i = 0; i < panes.length; i++) if (panes[i].classList.contains('open')) return true;
    return document.body.classList.contains('character-page-open');
  }

  function syncVisibility() {
    if (!rail) return;
    var shouldHide = secondaryOpen() || keyboardOpen;
    if (shouldHide === hidden) return;
    hidden = shouldHide;
    rail.style.display = shouldHide ? 'none' : 'flex';
    rail.setAttribute('aria-hidden', String(shouldHide));
  }

  function apply(scale, persist) {
    if (!opts) return;
    var next = clampScale(scale);
    opts.set(next);
    if (persist) { try { sessionStorage.setItem(KEY, String(next)); } catch (e) {} }
    paint();
  }

  function paint() {
    if (!rail || !opts) return;
    var scale = clampScale(opts.get());
    var readout = rail.querySelector('.zoom-readout');
    if (readout) readout.textContent = scale.toFixed(2) + '\u00d7';
    rail.setAttribute('aria-valuenow', scale.toFixed(2));
    var minus = rail.querySelector('[data-zoom="out"]');
    var plus = rail.querySelector('[data-zoom="in"]');
    if (minus) minus.disabled = scale <= MIN + 1e-6;
    if (plus) plus.disabled = scale >= MAX - 1e-6;
  }

  function icons() {
    return {
      in: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M6 12h12M12 6v12"/></svg>',
      out: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M6 12h12"/></svg>',
      reset: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12a7.5 7.5 0 1 0 2.6-5.7"/><path d="M4.2 4.6v4.2h4.2"/></svg>',
      collapse: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 8.5L10 12l4.5 3.5"/><path d="M6 12h12"/></svg>',
      expand: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 8.5L14 12l-4.5 3.5"/><path d="M6 12h12"/></svg>'
    };
  }

  function mount(o) {
    opts = o;
    if (rail) { paint(); syncVisibility(); return; }
    var style = document.createElement('style');
    style.textContent =
      '#zoom-rail{position:fixed;right:12px;top:calc(64px + env(safe-area-inset-top));z-index:30;' +
      'display:flex;flex-direction:column;gap:8px;align-items:center;user-select:none;-webkit-user-select:none}' +
      '#zoom-rail[aria-hidden="true"]{display:none !important}' +
      // 窄屏时顶部的机位工具条（表情/待机/正/侧/复位）是右对齐的，
      // 与缩放栏同处一条横带，会把「复位」压在缩放栏第一颗按钮下面。
      // 这里让缩放栏下移到工具条之下，保证两排按钮互不遮挡。
      '@media (max-width:760px){#zoom-rail{top:calc(104px + env(safe-area-inset-top))}}' +
      '#zoom-rail .zoom-btn{width:48px;height:48px;display:flex;align-items:center;justify-content:center;' +
      'border:0;border-radius:16px;background:rgba(255,255,255,.92);color:var(--ink);cursor:pointer;' +
      'box-shadow:0 1px 2px rgba(61,82,181,.08),0 6px 16px rgba(61,82,181,.10);padding:0;line-height:0}' +
      '#zoom-rail .zoom-btn:active{background:rgba(255,255,255,.78);box-shadow:0 1px 2px rgba(61,82,181,.10)}' +
      '#zoom-rail .zoom-btn:disabled{opacity:.35;cursor:default}' +
      '#zoom-rail .zoom-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}' +
      '#zoom-rail .zoom-readout{font:11px/1 ui-sans-serif,system-ui;color:var(--ink-2);' +
      'background:rgba(255,255,255,.9);border-radius:10px;padding:4px 8px;box-shadow:0 1px 2px rgba(61,82,181,.08)}' +
      '#zoom-rail.zoom-collapsed .zoom-btn:not(.zoom-toggle),#zoom-rail.zoom-collapsed .zoom-readout{display:none}' +
      '@media (max-height:560px){#zoom-rail{top:calc(56px + env(safe-area-inset-top));gap:6px}' +
      '@media (max-width:760px) and (max-height:560px){#zoom-rail{top:calc(96px + env(safe-area-inset-top))}}' +
      '#zoom-rail .zoom-btn{width:48px;height:48px;border-radius:14px}}';
    document.head.appendChild(style);

    var ic = icons();
    var host = document.createElement('div');
    host.innerHTML =
      '<div id="zoom-rail" class="zoom-rail" role="group" aria-label="\u753b\u9762\u7f29\u653e\u5de5\u5177" ' +
      'aria-valuemin="' + MIN + '" aria-valuemax="' + MAX + '" aria-valuenow="1">' +
      '<button type="button" class="zoom-btn" data-zoom="in" aria-label="\u653e\u5927">'+ic.in+'</button>' +
      '<button type="button" class="zoom-btn" data-zoom="out" aria-label="\u7f29\u5c0f">'+ic.out+'</button>' +
      '<button type="button" class="zoom-btn" data-zoom="reset" aria-label="\u590d\u4f4d\u89c6\u89d2">'+ic.reset+'</button>' +
      '<span class="zoom-readout">1.00\u00d7</span>' +
      '<button type="button" class="zoom-btn zoom-toggle" aria-label="\u6536\u8d77\u5de5\u5177" aria-expanded="true">'+ic.collapse+'</button>' +
      '</div>';
    rail = host.firstElementChild;
    (opts.host || document.body).appendChild(rail);

    rail.addEventListener('click', function (event) {
      var button = event.target.closest('[data-zoom]');
      if (!button) return;
      var action = button.dataset.zoom;
      var current = clampScale(opts.get());
      if (action === 'in') apply(current + 0.15, true);
      else if (action === 'out') apply(current - 0.15, true);
      else if (action === 'reset') apply(1, true);
    });

    var toggle = rail.querySelector('.zoom-toggle');
    toggle.addEventListener('click', function () {
      collapsed = !collapsed;
      rail.classList.toggle('zoom-collapsed', collapsed);
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.setAttribute('aria-label', collapsed ? '\u5c55\u5f00\u5de5\u5177' : '\u6536\u8d77\u5de5\u5177');
      toggle.innerHTML = collapsed ? icons().expand : icons().collapse;
    });

    // 键盘可达：方向键调倍率，Home 复位。焦点在工具栏上时生效。
    rail.addEventListener('keydown', function (event) {
      var step = event.shiftKey ? 0.25 : 0.15;
      var current = clampScale(opts.get());
      if (event.key === 'ArrowUp' || event.key === 'ArrowRight') { apply(current + step, true); event.preventDefault(); }
      else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') { apply(current - step, true); event.preventDefault(); }
      else if (event.key === 'Home') { apply(1, true); event.preventDefault(); }
    });

    // 软键盘弹出时让位：输入框获得焦点后视口高度会明显变矮。
    if (window.visualViewport) {
      var viewport = window.visualViewport;
      var baseline = viewport.height;
      var onViewport = function () {
        keyboardOpen = baseline - viewport.height > 120;
        syncVisibility();
      };
      viewport.addEventListener('resize', onViewport);
      viewport.addEventListener('scroll', onViewport);
    }

    var saved = 1;
    try { saved = parseFloat(sessionStorage.getItem(KEY) || '1'); } catch (e) {}
    apply(Number.isFinite(saved) ? saved : 1, false);
    syncVisibility();
    if (window.MutationObserver) {
      var observer = new MutationObserver(function () { syncVisibility(); });
      observer.observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ['class', 'hidden', 'aria-hidden'] });
    }
  }

  window.POSA_ZOOM_RAIL = {
    VERSION: 2,
    MIN: MIN,
    MAX: MAX,
    mount: mount,
    scale: function () { return opts ? opts.get() : 1; },
    set: function (s) { apply(s, true); },
    sync: function () { paint(); syncVisibility(); },
    visible: function () { return !!rail && !hidden; },
    secondaryOpen: secondaryOpen,
  };
})();
