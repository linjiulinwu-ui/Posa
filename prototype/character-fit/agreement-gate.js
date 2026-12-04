/* 首次启动的使用条款门槛（正式 UI，不是浏览器弹窗）。
 *
 * 硬门槛：未勾选并同意前，整个应用不可用（覆盖层挡住 + 提交接口直接拒）。
 * 不同意**没有**「稍后再说」的出路——全球通用 App 的标准做法，也是抗辩证据的来源。
 */
(() => {
  const root = globalThis;
  let overlay = null;
  let prepare;
  let reviewing = false;
  let returnFocus;
  let inertBackground = [];

  const label = key => {
    const i18n = root.POSA_I18N;
    if (i18n && typeof i18n.t === 'function') return i18n.t(key);
    return key;
  };
  const locale = () => {
    const i18n = root.POSA_I18N;
    if (i18n && typeof i18n.current === 'function') return i18n.current();
    return 'zh-CN';
  };

  const legalPack = () => {
    const legal = root.POSA_LEGAL || {};
    return legal[locale()] || legal.en || legal['zh-CN'] || {};
  };

  function build() {
    if (overlay) return overlay;
    const sheet = document.createElement('div');
    sheet.className = 'agreement-sheet';
    sheet.setAttribute('role', 'document');
    sheet.innerHTML = '<header class="agreement-head">'
      + '<div class="agreement-mark">posa.</div>'
      + '<h2 id="agreement-title" tabindex="-1">' + label('agreementTitle') + '</h2>'
      + '<p class="agreement-sub">' + label('agreementSub') + '</p>'
      + '</header>'
      + '<div class="agreement-tabs" role="tablist">'
      + '<button type="button" role="tab" class="agreement-tab is-active" data-agreement-tab="terms">' + label('agreementTerms') + '</button>'
      + '<button type="button" role="tab" class="agreement-tab" data-agreement-tab="privacy">' + label('agreementPrivacy') + '</button>'
      + '</div>'
      + '<div class="agreement-body" id="agreement-body" tabindex="0"></div>'
      + '<label class="agreement-check">'
      + '<input type="checkbox" id="agreement-check">'
      + '<span id="agreement-check-label">' + label('agreementCheck') + '</span>'
      + '</label>'
      + '<div class="agreement-actions">'
      + '<button type="button" class="primary" id="agreement-agree" disabled>' + label('agreementAgree') + '</button>'
      + '<button type="button" class="primary" id="agreement-close" hidden>' + label('close') + '</button>'
      + '</div>'
      + '<p class="agreement-hint">' + label('agreementHint') + '</p>';

    overlay = document.createElement('div');
    overlay.className = 'agreement-gate';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'agreement-title');
    overlay.append(sheet);
    document.body.append(overlay);

    const body = sheet.querySelector('#agreement-body');
    const check = sheet.querySelector('#agreement-check');
    const agreeButton = sheet.querySelector('#agreement-agree');
    const closeButton = sheet.querySelector('#agreement-close');
    const tabs = [...sheet.querySelectorAll('[data-agreement-tab]')];
    let tab = 'terms';

    const render = () => {
      const pack = legalPack();
      body.innerHTML = pack[tab] || '';
      body.scrollTop = 0;
      for (const button of tabs) {
        const active = button.dataset.agreementTab === tab;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
      }
    };
    for (const button of tabs) {
      button.onclick = () => { tab = button.dataset.agreementTab; render(); };
    }
    check.onchange = () => { agreeButton.disabled = !check.checked; };
    agreeButton.onclick = () => {
      if (!check.checked) return;
      const agreement = root.POSA_AGREEMENT;
      if (agreement && typeof agreement.agree === 'function') agreement.agree();
      close();
      if (typeof root.__POSA_AGREEMENT_ACCEPTED === 'function') root.__POSA_AGREEMENT_ACCEPTED();
    };
    closeButton.onclick = close;
    overlay.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (reviewing) close();
      }
      if (event.key !== 'Tab') return;
      const controls = [...overlay.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex="0"]')]
        .filter(node => node.getClientRects().length);
      const boundary = event.shiftKey ? controls[0] : controls.at(-1);
      if (document.activeElement === boundary || !controls.includes(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
      }
    });
    prepare = () => {
      tab = 'terms';
      check.checked = false;
      agreeButton.disabled = true;
      sheet.querySelector('#agreement-title').textContent = label('agreementTitle');
      sheet.querySelector('.agreement-sub').textContent = label('agreementSub');
      sheet.querySelector('.agreement-hint').textContent = label('agreementHint');
      sheet.querySelector('#agreement-check-label').textContent = label('agreementCheck');
      agreeButton.textContent = label('agreementAgree');
      closeButton.textContent = label('close');
      sheet.querySelector('.agreement-sub').hidden = reviewing;
      sheet.querySelector('.agreement-check').hidden = reviewing;
      sheet.querySelector('.agreement-hint').hidden = reviewing;
      agreeButton.hidden = reviewing;
      closeButton.hidden = !reviewing;
      for (const button of tabs) button.textContent = label(button.dataset.agreementTab === 'terms' ? 'agreementTerms' : 'agreementPrivacy');
      render();
    };
    return overlay;
  }

  function open() {
    const agreement = root.POSA_AGREEMENT;
    if (agreement && typeof agreement.agreed === 'function' && agreement.agreed()) return false;
    return show(false);
  }

  function review() {
    return root.POSA_AGREEMENT?.agreed() ? show(true) : open();
  }

  function show(readOnly) {
    if (overlay && !overlay.hidden) return false;
    returnFocus = document.activeElement;
    reviewing = readOnly;
    build();
    prepare();
    overlay.hidden = false;
    inertBackground = [...document.body.children].filter(node => node !== overlay && !node.inert);
    for (const node of inertBackground) node.inert = true;
    document.documentElement.classList.add('agreement-locked');
    overlay.querySelector('#agreement-title').focus();
    return true;
  }

  function close() {
    if (!overlay) return;
    overlay.hidden = true;
    document.documentElement.classList.remove('agreement-locked');
    for (const node of inertBackground) node.inert = false;
    inertBackground = [];
    returnFocus?.focus();
    returnFocus = null;
  }

  root.POSA_AGREEMENT_GATE = { open, review, close, isOpen: () => Boolean(overlay && !overlay.hidden), closeReview: () => {
    if (!reviewing || !overlay || overlay.hidden) return false;
    close();
    return true;
  } };
  // 首启自动弹出（等 DOM 就绪；模块都在同一个 bundle 里，POSA_LEGAL / POSA_I18N 已就位）。
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => open(), { once: true });
  else open();
})();
