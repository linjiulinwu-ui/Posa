(() => {
  // 1×1 透明 GIF 占位图（避免 img.src='' 触发整页重下）
  const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  // ---- 多语言：这一页的文案全部走 POSA_I18N，缺词才回退到中文常量 ----
  const FALLBACK = {
    photography: '摄影美姿',
    photographyBack: '返回',
    photographySearch: '搜索姿势名，如「侧身」「坐姿」',
    photographyCategoryLabel: '姿势分类',
    photographyAll: '全部',
    photographyTotal: '共 {n} 个姿势 · {m} 个分类',
    photographyCurrentCategory: '当前分类：{name} · {n} 个姿势',
    photographySwitched: '已切换到「{name}」，共 {n} 个姿势',
    photographyAllStatus: '已回到全部姿势，共 {n} 个',
    photographySearchMatch: '「{q}」匹配 {n} 个姿势',
    photographyFound: '找到 {n} 个姿势',
    photographyNone: '没有匹配的姿势，换个词试试',
    photographyUsePose: '使用摄影美姿：{name}',
    photographyUnit: '{n} 个',
  };
  const label = key => {
    const i18n = window.POSA_I18N;
    if (i18n && typeof i18n.t === 'function') {
      const value = i18n.t(key);
      if (value && value !== key) return value;
    }
    return FALLBACK[key] || key;
  };
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (all, key) => (values[key] != null ? String(values[key]) : all));
  const traditionalName = entry => window.POSA_ZH_TW?.poses[entry.label] || entry.label;
  const displayName = entry => window.POSA_I18N?.current() === 'zh-TW' ? traditionalName(entry) : entry.label;
  // 分类名：数据里是中文，按当前语言换成译名（顺序与数据里的分类顺序一致）。
  const CATEGORY_ORDER = ['松弛街拍', '行走抓拍', '坐姿倚靠', '低位蹲拍', '跪姿写真', '侧卧舒展', '氛围感', '肖像氛围', '运动活力', '舞蹈定格'];
  const categoryName = name => {
    const index = CATEGORY_ORDER.indexOf(name);
    if (index < 0) return name;
    const names = label('photographyCategories').split('|');
    return names.length === CATEGORY_ORDER.length ? names[index] : name;
  };
  // 二级页共用的历史导航协调：关闭页面时调用的 history.back() 是异步的。
  // 如果用户紧接着打开另一个二级页，那次迟到的 popstate 曾被当成「用户按了返回」而把新页关掉。
  // 这里记住「自己发起、尚未到达」的返回：期间新页的 pushState 先排队，迟到的 popstate 不再关页。
  const NAV = window.__POSA_NAV || (window.__POSA_NAV = (() => {
    const nav = { pending: 0, queue: [], own: false, timer: 0, hardTimer: 0 };
    // R1：软兜底只计时，**不清 pending**。否则迟到的 popstate 认不出是自己发起的返回，
    // 会把刚打开的二级页又关掉（这正是 F1）。队列也留给 popstate 到达时再推。
    const flush = () => { for (const st of nav.queue.splice(0)) { try { history.pushState(st, ''); } catch (e) {} } };
    // 硬兜底：返回迟迟没到（理论上 history.back() 一定会产生 popstate），才放弃保护。
    const giveUp = () => { nav.pending = 0; flush(); };
    nav.back = () => {
      nav.pending++;
      clearTimeout(nav.timer); clearTimeout(nav.hardTimer);
      nav.timer = setTimeout(() => { nav.timer = 0; }, 1200);
      nav.hardTimer = setTimeout(() => { nav.hardTimer = 0; if (nav.pending > 0) giveUp(); }, 5000);
      history.back();
    };
    nav.push = (state) => { if (nav.pending > 0) nav.queue.push(state); else { try { history.pushState(state, ''); } catch (e) {} } };
    // 必须最先注册：同一次 popstate 里先判定它是不是自己发起的返回，其他监听器再读 nav.own。
    window.addEventListener('popstate', () => {
      nav.own = nav.pending > 0;
      if (nav.own && --nav.pending === 0) { clearTimeout(nav.timer); clearTimeout(nav.hardTimer); flush(); }
    });
    return nav;
  })());

  function install() {
    const host = window.__POSA_STATIC__;
    const catalogue = window.POSA_PHOTOGRAPHY;
    const appearance = document.getElementById('btn-characters');
    if (!host || !catalogue || !appearance) return;
    const entries = document.createElement('div');
    entries.className = 'gallery-entries';
    appearance.before(entries);
    entries.append(appearance);
    const launch = document.createElement('button');
    launch.type = 'button';
    launch.id = 'btn-photography';
    launch.className = 'menu-row character-entry';
    launch.innerHTML = '<span data-i18n="photography">摄影美姿</span><span class="character-entry-hint" aria-hidden="true">›</span>';
    entries.append(launch);

    const page = document.createElement('section');
    page.className = 'character-page photography-page';
    page.hidden = true;
    page.setAttribute('aria-label', label('photography'));
    // 头部与「角色和外观」页保持同一套结构（返回箭头 + 标题 + 副标题），UI 才统一。
    page.innerHTML =
      '<header class="character-page-head">'
      + '<button type="button" class="character-back" id="photography-back" aria-label="返回主界面">'
      + '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>'
      + '<span data-i18n="photographyBack">返回</span>'
      + '</button>'
      + '<div class="character-page-title">'
      + '<h2 data-i18n="photography">摄影美姿</h2>'
      + '<p class="character-current" id="photography-current"></p>'
      + '</div>'
      + '</header>'
      + '<div class="character-page-body">'
      + '<div class="photography-search">'
      + '<input id="photography-search" type="search" autocomplete="off" placeholder="搜索姿势名，如「侧身」「坐姿」" aria-label="搜索姿势" data-i18n-placeholder="photographySearch">'
      + '</div>'
      + '<div class="photography-categories" role="group" aria-label="姿势分类"></div>'
      + '<div class="photography-sections"></div>'
      + '</div>'
      + '<p class="photography-status" role="status" aria-live="polite"></p>';

    const categoryBar = page.querySelector('.photography-categories');
    const sectionsRoot = page.querySelector('.photography-sections');
    const searchInput = page.querySelector('#photography-search');
    const currentLabel = page.querySelector('#photography-current');
    const status = page.querySelector('.photography-status');
    const body = page.querySelector('.character-page-body');

    // ---- 按 UI 大类分组（保持库里的出现顺序）--------------------------------
    const groups = new Map();
    for (const entry of catalogue) {
      const key = entry.uiCategory || entry.galleryGroup || '其它';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(entry);
    }
    const categoryNames = [...groups.keys()];

    const cards = new Map();
    const sectionByCategory = new Map();
    const cardById = new Map();

    const buildCard = entry => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'photography-card';
      button.dataset.poseId = entry.id;
      button.dataset.uiCategory = entry.uiCategory || entry.galleryGroup || '';
      button.setAttribute('aria-label', fill(label('photographyUsePose'), { name: displayName(entry) }));
      button.setAttribute('aria-pressed', 'false');
      const image = document.createElement('img');
      // 没有缩略图时**必须**给占位图：src='' 会被浏览器解析成当前文档 URL，
      // 于是每张卡片都把整个几十 MB 的页面重新请求一遍（条目越多越致命）。
      image.src = entry.thumbnail || PLACEHOLDER;
      image.alt = displayName(entry);
      image.loading = 'lazy';
      image.decoding = 'async';
      image.width = 240;
      image.height = 320;
      // 注意：这里**不能**叫 label —— 会遮蔽上面的 i18n 取值函数，且同名 const 在声明前就是 TDZ。
      const caption = document.createElement('span');
      caption.textContent = displayName(entry);
      button.append(image, caption);
      button.onclick = () => {
        const result = host.applyPhotography(entry.id);
        if (!result.ok) {
          status.textContent = result.message || result.reply || '这次没有应用成功，请重试。';
          return;
        }
        for (const [id, card] of cards) card.setAttribute('aria-pressed', String(id === entry.id));
        close();
      };
      cards.set(entry.id, button);
      cardById.set(entry.id, { entry, button, caption, image });
      return button;
    };

    for (const name of categoryNames) {
      const list = groups.get(name);
      const section = document.createElement('section');
      section.className = 'photography-section';
      section.dataset.category = name;
      section.setAttribute('aria-label', name);
      const head = document.createElement('div');
      head.className = 'photography-section-head';
      const title = document.createElement('h3');
      title.textContent = categoryName(name);
      const count = document.createElement('span');
      count.className = 'count';
      count.textContent = fill(label('photographyUnit'), { n: list.length });
      head.append(title, count);
      const grid = document.createElement('div');
      grid.className = 'photography-grid';
      for (const entry of list) grid.append(buildCard(entry));
      section.append(head, grid);
      sectionsRoot.append(section);
      sectionByCategory.set(name, { section, grid, count, entries: list });
    }

    // ---- 分类栏：点一下跳到对应分类（不是把页面刷一下就完事）--------------
    const categoryButtons = [];
    const addCategoryButton = (key, text, count) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'photography-category' + (key ? '' : ' is-active');
      button.dataset.category = key;
      // 文本节点单独放一个，切换语言时直接改它，不动后面的计数徽标。
      button.append(document.createTextNode(text));
      if (count != null) {
        const badge = document.createElement('b');
        badge.textContent = String(count);
        button.append(badge);
      }
      categoryButtons.push(button);
      categoryBar.append(button);
      return button;
    };
    addCategoryButton('', label('photographyAll'), catalogue.length);
    for (const name of categoryNames) addCategoryButton(name, categoryName(name), groups.get(name).length);

    let currentCategory = '';

    const setActive = key => {
      currentCategory = key;
      for (const button of categoryButtons) {
        const active = button.dataset.category === key;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    };

    // 定位必须用 scrollIntoView：offsetTop 是相对 offsetParent（这里是 fixed 的 .character-page），
    // 不是相对滚动容器 .character-page-body，自己算 top 会跳错位置。
    // CSS 里给 section 写了 scroll-margin-top，吸顶的分类栏不会盖住标题。
    const scrollToCategory = key => {
      if (!key) { body.scrollTo({ top: 0, behavior: 'auto' }); return; }
      const target = sectionByCategory.get(key);
      if (!target) return;
      target.section.scrollIntoView({ block: 'start', behavior: 'auto' });
    };

    const describeCurrent = () => {
      if (!currentCategory) {
        currentLabel.textContent = fill(label('photographyTotal'), { n: catalogue.length, m: categoryNames.length });
        return;
      }
      const group = sectionByCategory.get(currentCategory);
      currentLabel.textContent = fill(label('photographyCurrentCategory'), {
        name: categoryName(currentCategory),
        n: group ? group.entries.length : 0,
      });
    };

    // 点分类 = 过滤 + 跳转，两件事一起做：
    //   别的分类整段收起（用户只看到这个分类的姿势），
    //   本分类滚到可视区并带标题（不是只改个高亮就完事）。
    const jump = key => {
      setActive(key);
      for (const [name, group] of sectionByCategory) {
        group.section.hidden = Boolean(key) && name !== key;
      }
      scrollToCategory(key);
      describeCurrent();
      const group = sectionByCategory.get(key);
      status.textContent = key
        ? fill(label('photographySwitched'), { name: categoryName(key), n: group ? group.entries.length : 0 })
        : fill(label('photographyAllStatus'), { n: catalogue.length });
    };

    categoryBar.addEventListener('click', event => {
      const button = event.target.closest('.photography-category');
      if (!button) return;
      jump(button.dataset.category || '');
    });

    // ---- 搜索：按名字过滤，命中为 0 的分类整段收起 -------------------------
    const applySearch = query => {
      const needle = query.trim().toLowerCase();
      let visibleTotal = 0;
      for (const [name, group] of sectionByCategory) {
        let visible = 0;
        for (const entry of group.entries) {
          const record = cardById.get(entry.id);
          const hit = !needle
            || String(entry.label).toLowerCase().includes(needle)
            || String(traditionalName(entry)).toLowerCase().includes(needle)
            || String(entry.id).toLowerCase().includes(needle);
          record.button.hidden = !hit;
          if (hit) visible++;
        }
        visibleTotal += visible;
        // 搜索与分类过滤是叠加关系：既没命中、又不是当前分类的分组，整段收起。
        group.section.hidden = visible === 0 || (Boolean(currentCategory) && name !== currentCategory);
        group.count.textContent = fill(label('photographyUnit'), { n: visible });
      }
      if (needle) {
        currentLabel.textContent = fill(label('photographySearchMatch'), { q: query.trim(), n: visibleTotal });
        status.textContent = visibleTotal
          ? fill(label('photographyFound'), { n: visibleTotal })
          : label('photographyNone');
      } else {
        describeCurrent();
        if (currentCategory) status.textContent = fill(label('photographyCurrentCategory'), { name: categoryName(currentCategory), n: sectionByCategory.get(currentCategory) ? sectionByCategory.get(currentCategory).entries.length : 0 });
      }
    };
    searchInput.addEventListener('input', () => applySearch(searchInput.value));

    document.body.append(page);

    function close(fromHistory = false) {
      if (page.hidden) return;
      page.hidden = true;
      document.body.classList.remove('photography-page-open');
      window.POSA_CHARACTER_HOST?.render?.();
      document.getElementById('btn-menu')?.focus();
      if (!fromHistory && history.state?.posa === 'photography') NAV.back();
    }
    function open() {
      if (!page.hidden) return;
      window.POSA_CHARACTER_HOST?.closeSheet('menu');
      page.hidden = false;
      document.body.classList.add('photography-page-open');
      status.textContent = '';
      // 每次进入都回到干净的「全部」视图：上次留下的分类过滤和搜索词不该影响这一次的浏览。
      setActive('');
      searchInput.value = '';
      for (const [, group] of sectionByCategory) {
        group.section.hidden = false;
        for (const entry of group.entries) {
          const record = cardById.get(entry.id);
          if (record) record.button.hidden = false;
        }
        group.count.textContent = fill(label('photographyUnit'), { n: group.entries.length });
      }
      describeCurrent();
      page.querySelector('.character-back').focus();
      NAV.push({ posa: 'photography' });
    }
    // ---- 语言切换：这一页的文案必须跟着变 ----
    // 全局 apply() 只处理 data-i18n 的 textContent，动态文案（计数、状态、分类名）要自己刷。
    const renderTexts = () => {
      page.setAttribute('aria-label', label('photography'));
      const titleNode = page.querySelector('.character-page-title h2');
      if (titleNode) titleNode.textContent = label('photography');
      const backText = page.querySelector('.character-back span');
      if (backText) backText.textContent = label('photographyBack');
      searchInput.placeholder = label('photographySearch');
      searchInput.setAttribute('aria-label', label('photographySearch'));
      categoryBar.setAttribute('aria-label', label('photographyCategoryLabel'));
      for (const [name, group] of sectionByCategory) {
        const head = group.section.querySelector('.photography-section-head h3');
        if (head) head.textContent = categoryName(name);
        group.section.setAttribute('aria-label', categoryName(name));
      }
      for (const button of categoryButtons) {
        const key = button.dataset.category || '';
        const badge = button.querySelector('b');
        if (key === '') {
          button.childNodes[0].nodeValue = label('photographyAll');
        } else {
          button.childNodes[0].nodeValue = categoryName(key);
        }
        if (badge) badge.textContent = String(key === '' ? catalogue.length : groups.get(key).length);
      }
      for (const [, record] of cardById) {
        const name = displayName(record.entry);
        record.caption.textContent = name;
        record.image.alt = name;
        record.button.setAttribute('aria-label', fill(label('photographyUsePose'), { name }));
      }
      if (searchInput.value.trim()) applySearch(searchInput.value);
      else describeCurrent();
    };
    // 订阅 i18n 变化：语言一变就重画这一页的文案（老事件也留着当兜底）。
    if (window.POSA_I18N && typeof window.POSA_I18N.subscribe === 'function') window.POSA_I18N.subscribe(renderTexts);
    window.addEventListener('languagechange', renderTexts);
    window.addEventListener('posa:i18n-changed', renderTexts);

    launch.onclick = open;
    page.querySelector('.character-back').onclick = () => close();
    page.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });
    window.addEventListener('popstate', () => { if (!NAV.own && !page.hidden) close(true); });
    const previousBack = window.POSA_BACK;
    window.POSA_BACK = () => {
      if (!page.hidden) { close(); return true; }
      return previousBack?.() || false;
    };
    window.POSA_PHOTOGRAPHY_GALLERY = {
      open, close,
      count: catalogue.length,
      categories: categoryNames,
      sections: categoryNames.map(name => ({ name, count: groups.get(name).length })),
      select: jump,
      currentCategory: () => currentCategory,
    };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, { once: true });
  else install();
})();
