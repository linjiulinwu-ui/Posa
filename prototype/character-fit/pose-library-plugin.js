/* 姿势库插件：给 AI 一条**它自己就能调**的姿势库通道。
 *
 * 为什么要有（真机 2026-11-16 的原话）：
 *   「我这边没有可调用的『随机抽取』通道，那个随机按钮是界面上的入口，只能在应用里点，我这边调不动。」
 *   「不能整库遍历……一次只能按关键词返回一小批，没有全量列表 / 翻页 / 逐条取的接口。」
 *   「你说一条编号，或者给个方向，我就按那条实际摆出来。」
 *
 * 所以这里给三件事：
 *   ① 抽签（random）：真·均匀随机 + 不重复最近用过的；
 *   ② 翻页（browse）：按类别/场景/情绪/体位过滤 + 分页，能「遍历」；
 *   ③ 按编号取（get）：用户报个编号就能取到那一条。
 *
 * 数据源：新库 pose-library-v2（entries 已清洗、状态已判定）；
 * 没有新库时退回旧的 POSA_PHOTO_LIBRARY / POSA_STILLS，保证不空。
 */
(() => {
  const root = globalThis;

  function readEntries() {
    const v2 = root.POSA_POSE_LIBRARY && root.POSA_POSE_LIBRARY.entries;
    if (Array.isArray(v2) && v2.length) {
      return { source: 'pose-library-v2', version: (root.POSA_POSE_LIBRARY.schema || 'v2'), entries: v2 };
    }
    const photo = root.POSA_PHOTO_LIBRARY && root.POSA_PHOTO_LIBRARY.entries;
    if (Array.isArray(photo) && photo.length) {
      return { source: 'photo-library', version: root.POSA_PHOTO_LIBRARY.version || 'photo/1', entries: photo };
    }
    const stills = root.POSA_STILLS && root.POSA_STILLS.poses;
    if (Array.isArray(stills) && stills.length) {
      return { source: 'stills', version: 'stills/1', entries: stills };
    }
    return { source: 'none', version: 'none', entries: [] };
  }

  const loaded = readEntries();
  const entries = loaded.entries.map((e, i) => ({
    id: e.id || ('E' + i),
    label: e.label || e.names?.zh || e.id || '未命名',
    category: e.category || e.posture || 'other',
    tags: Array.isArray(e.tags) ? e.tags : (Array.isArray(e.names?.aliases) ? e.names.aliases : []),
    scene: Array.isArray(e.scene) ? e.scene : [],
    mood: Array.isArray(e.mood) ? e.mood : (Array.isArray(e.emotion) ? e.emotion : []),
    posture: e.posture || e.category || '',
    status: e.status || (e.curation?.status === 'quarantined' ? 'quarantined' : 'ready'),
    controls: e.controls || {},
    clip: e.sourceClip || e.clip || '',
    sourceId: e.sourceId || null,
    legacyId: e.legacyId || null,
    applicableRig: e.applicableRig || null,
  }));
  const byId = new Map(entries.map(e => [e.id, e]));
  const recent = [];

  const eligible = () => entries.filter(e => e.status !== 'quarantined');
  const counts = entries.reduce((acc, e) => { acc[e.status] = (acc[e.status] || 0) + 1; return acc; }, {});
  const CATEGORY_CN={advanced:'进阶动作',dance:'舞蹈',low:'低位与地面动作',photo:'摄影摆姿',seated:'坐姿',sport:'运动',
    standing:'站姿',walk:'行走',gesture:'手势',emotion:'情绪表演',prop:'道具动作',other:'其它'};
  const categoryName=(key)=>CATEGORY_CN[key]||key;
  const categoryKey=value=>{
    const category=String(value||'').trim();
    if(/^(?:摄影(?:美姿|摆姿|姿势)?|美姿|人像|portrait|photography)$/i.test(category))return 'photo';
    return Object.keys(CATEGORY_CN).find(key=>CATEGORY_CN[key]===category)||category.toLowerCase();
  };
  const categories = [...new Set(entries.map(e => e.category))].sort();

  function matches(e, filter) {
    if (!filter) return true;
    const category=categoryKey(filter.category);
    if (category && category !== '全部' && e.category !== category) return false;
    if (filter.posture && filter.posture !== '全部' && e.posture !== filter.posture) return false;
    if (filter.scene && filter.scene !== '全部' && !e.scene.includes(filter.scene)) return false;
    if (filter.mood && filter.mood !== '全部' && !e.mood.includes(filter.mood)) return false;
    return true;
  }

  function tokenize(query) {
    return String(query || '')
      .split(/[\s，,。、；;：:！!？?（）()「」【】\-—_/]+/)
      .flatMap(part => {
        // 中文按 1~3 字滑窗切，英文数字按词切
        const out = [];
        const latin = part.match(/[A-Za-z0-9]+/g) || [];
        out.push(...latin.map(w => w.toLowerCase()));
        const han = part.replace(/[A-Za-z0-9]+/g, '');
        for (let n = 3; n >= 1; n--) {
          for (let i = 0; i + n <= han.length; i++) out.push(han.slice(i, i + n));
        }
        return out;
      }).filter(Boolean);
  }

  function score(e, tokens) {
    if (!tokens.length) return 0;
    let s = 0;
    for (const t of tokens) {
      if (e.label && e.label.includes(t)) s += 6;
      else if (e.tags.some(x => x.includes(t))) s += 4;
      else if (e.scene.some(x => x.includes(t))) s += 3;
      else if (e.mood.some(x => x.includes(t))) s += 3;
      else if (e.category.includes(t)) s += 2;
    }
    return s;
  }

  const api = {
    version: loaded.version,
    source: loaded.source,
    ready: entries.length > 0,
    counts: Object.assign({ total: entries.length }, counts),
    categories,
    categoryName,
    entryCount: entries.length,
    eligibleCount: eligible().length,
    applicable(entry, rig) {
      return entry?.status==='ready'&&Boolean(entry.applicableRig)&&
        (entry.applicableRig==='any'||entry.applicableRig===rig);
    },
    stats() {
      return { source: api.source, version: api.version, total: entries.length, eligible: api.eligibleCount, byStatus: api.counts, categories: api.categories };
    },
    /** 抽签：均匀随机，避开最近用过的（除非候选不足）。 */
    random(opts = {}) {
      const all = eligible().filter(e => matches(e, opts)&&(!opts.applicable||opts.applicable(e)));
      // 优先抽**干净条目**（status=ready）：越界条目抽到也摆不成，用户只会觉得"随机不好用"。
      const clean = all.filter(e => e.status === 'ready');
      const pool = clean.length ? clean : all;
      const fresh = pool.filter(e => !recent.includes(e.id));
      const pick = (fresh.length ? fresh : pool);
      if (!pick.length) return { ok: false, reason: '库里没有符合条件的可用条目' };
      const entry = pick[Math.floor(Math.random() * pick.length)];
      recent.push(entry.id);
      while (recent.length > 8) recent.shift();
      return { ok: true, entry, recent: recent.slice() };
    },
    /** 按编号取（用户报编号就能取到）。 */
    get(id) {
      const entry = byId.get(String(id || '').trim());
      if (!entry) return { ok: false, reason: '库里没有这个编号：' + id };
      return { ok: true, entry };
    },
    /** 翻页遍历：过滤 + 分页。 */
    browse(opts = {}) {
      const page = Math.max(1, Number(opts.page) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(opts.pageSize) || 20));
      const filter = { category: opts.category, posture: opts.posture, scene: opts.scene, mood: opts.mood };
      const list = eligible().filter(e => matches(e, filter));
      const start = (page - 1) * pageSize;
      return {
        ok: true, page, pageSize, total: list.length, totalPages: Math.ceil(list.length / pageSize),
        items: list.slice(start, start + pageSize).map(e => ({ id: e.id, label: e.label, category: e.category, categoryName: categoryName(e.category), posture: e.posture, scene: e.scene, mood: e.mood, tags: e.tags.slice(0, 8) })),
        categories: api.categories.map(c => ({ key: c, name: categoryName(c) })),
      };
    },
    /** 检索（比旧口径召回高得多）：字段加权打分。 */
    search(query, opts = {}) {
      const limit = Math.min(50, Math.max(1, Number(opts.limit) || 12));
      const tokens = tokenize(query);
      const pool = eligible().filter(e => matches(e, { category: opts.category }));
      const ranked = pool.map(e => ({ e, s: score(e, tokens) })).filter(x => x.s > 0)
        .sort((a, b) => b.s - a.s || (a.e.id < b.e.id ? -1 : 1));
      return {
        ok: true, query: String(query || ''), total: ranked.length,
        items: ranked.slice(0, limit).map(x => ({ id: x.e.id, label: x.e.label, category: x.e.category, score: x.s, tags: x.e.tags.slice(0, 8) })),
      };
    },
    /** 给 Agent 用的紧凑视图（只要它决定姿势要的信息）。 */
    brief(entry) {
      return { id: entry.id, label: entry.label, category: entry.category, categoryName: categoryName(entry.category), posture: entry.posture, scene: entry.scene, mood: entry.mood, tags: entry.tags.slice(0, 10), clip: entry.clip || undefined };
    },
  };

  root.POSA_POSE_LIBRARY_PLUGIN = api;
})();
