// Posa 摄影美姿检索（产品运行入口版 · 语义重写）
//
// 设计要点（2026-11-14 独立复核后重写 · 2026-11-15「检索语义 + 候选诚实性」专项修复）：
//   1. **词分三类**：场景/景别词、姿态词、风格情绪词。只有场景词与风格词
//      从「动作匹配」里剔除 —— 旧版把「托腮」「比耶」「比心」也写进场景正则，
//      结果这些**动作词**被当成场景词排除，动作匹配形同虚设。
//   2. **匹配分档 + 逆文档频率（IDF）**：完全等于名字/别名 > 名字被查询词包含 >
//      查询词被名字包含 > 二字切词蹭到 > 只在标签里出现；再乘以该名字的 IDF，
//      所以「自然」（只有一条姿势叫它）能压过「站姿」（好几个姿势都带）。
//      旧版把所有命中词一视同仁，「重心偏移」靠 2-gram 就能赢过「手插袋」。
//   3. **场景/情绪是软维度**：不匹配不再直接淘汰条目（那会把「轻扶腰」这类
//      动作匹配条目全部误杀），改成扣分 + 如实写进 needsAdjustment。
//   4. **动作匹配是硬维度**：查询里有动作词时必须真的命中动作才算数；
//      一个动作词都没命中（纯场景/纯风格请求）才退到「场景兜底」并如实标注。
//   5. **否定要算数，但否定否定的是「库里哪一个候选」**：
//      只有**能落到库里动作名**的否定短语才排除候选（「不要比心」排除比心类）；
//      「不要太僵」「别遮住眼睛」不是动作名 → 不排除任何候选。
//   6. **保留 / 别动是约束，不是关键词**：「左手和腿别动」「这个姿势保留」
//      解析成 keep 约束（报告给 Agent：哪些部位别动），既不当禁止项，
//      也不当动作词（旧版把「别动」切成禁止项「动」，是纯噪声）。
//   7. **手数与左右手是查询意图的约束，不是普通词**：
//      库里条目**自己声明**了单手/双手才算满足；没声明的条目不能被当成满足
//      （写进 needsAdjustment）。「左手…别动」里的左手是保留项，不是「用左手」——
//      左右手只看动作句，保留句与否定句不参与。
//   8. **检索器不判定身体能力**：库里没有 ≠ 身体做不到。
//      空结果只说「库里没有参考」或「这不是静态姿势请求」，能力问题交给执行器。
//      「猫」「狗」「飞机」这类词只在**请求本身要求变成那种东西**时才判
//      「不是静态姿势」，顺带出现的（坐飞机前的自拍）不许判。
//   9. **候选诚实性**：候选需要改动才能符合要求时，relevance 里必须写清
//      「不满足 X，需在应用后局部调整」，并且**不得**标成完全满足
//      （relevance.meetsAllRequirements=false + relevance.caveats）。
//      satisfied 里只放**真的成立**的事：「场景兜底」「已排除禁止项」这类
//      说明一律搬到 caveats / unknowns，不许混进 satisfied 冒充「符合」。
//
// 与 out/posa-photo/tools/retrieval-core.mjs 同源，但：
//   · 走 **摄影美姿库**（photo-pose-library.json / photo-pose-index.json）；
//   · 结果带「为什么相关 / 满足什么 / 还要调什么 / 当前身体适不适配 / 什么还不确定」；
//   · 旧的 posaPoseCandidates 保留为**兜底**（摄影库没命中时才用）。
//
// 装载：build.mjs 会把 photo-pose-library.json / photo-pose-index.json 内联成
//   window.POSA_PHOTO_LIBRARY / window.POSA_PHOTO_INDEX。
(function (root) {
  'use strict';
  const G = root || (typeof globalThis !== 'undefined' ? globalThis : {});

  // ---------------- 词表（用户口语 → 结构化维度） ----------------
  // **场景词**只放真正的场景/景别/情境词；动作词（托腮、比耶、比心…）不许进这里。
  const SCENE_WORDS = {
    cafe: /咖啡|咖啡店|咖啡馆|咖啡厅|窗边|橱窗|店内|店里|桌边|桌旁|餐桌边/,
    selfie: /自拍|对着镜子|照镜子|对镜|镜前|镜子|手机上|拍照|半身|胸像|大头|人像照|出片/,
    seated: /椅子|凳|台阶|地上|座位|沙发/,
    'travel-street': /街拍|旅行|旅游|出门|路上|海边|街头|户外/,
    elegant: /优雅|淑女|古典|芭蕾|舞蹈|礼服|正式|气质|高级感|修长|舞姿/,
    emotion: /情绪|表情|心情/,
    'stand-natural': /自然站|站姿|站法|站好别动|别傻站|随意站/,
  };
  // **情绪/风格词**：这些是修饰，不是动作 —— 不参与动作匹配，单独走情绪维度。
  const EMOTION_WORDS = {
    calm: /安静|平静|自然|放松|不慌|别太僵|自然点|大方|不傻站|舒服|惬意/,
    playful: /俏皮|可爱|活泼|调皮|轻松|好玩|酷|甜妹|少女|猫系|狗狗系|盐系|森系|小清新/,
    confident: /自信|气场|强势|从容|笃定|挺|御姐/,
    shy: /害羞|腼腆|不好意思|扭捏|尴尬/,
    relaxed: /放松|慵懒|懒|随意/,
    happy: /开心|快乐|高兴|欢快|明媚|欢呼/,
    curious: /好奇|疑惑|疑问|想不通/,
    angry: /生气|愤怒|恼火|不爽/,
    elegant: /优雅|复古|文艺|古典|高级感/,
  };
  // **身体部位词**：用户说「手搭在膝盖上」「一只手搭腰上」时，
  // 部位词决定「手要放到哪」—— 库里有对应部位目标的条目才该排前面。
  const BODY_PART_WORDS = {
    cheek: /脸颊|腮|脸蛋|脸侧|脸旁/,
    chin: /下巴|下颏/,
    forehead: /额头|额前|眉骨/,
    ear: /耳朵|耳侧|耳边/,
    waist: /腰|腰上|腰侧|胯上/,
    shoulder: /肩膀|肩头|肩上/,
    knee: /膝盖|膝上/,
    head: /头顶|脑门/,
    'upper-chest': /胸口|胸前|胸膛/,
    wrist: /手腕|手背/,
  };
  // **姿态词**：站 / 坐 / 跪 / 躺 / 蹲
  const POSTURE_WORDS = {
    stand: /站|站着|站直|站好|站立|站姿|站立位/,
    sit: /坐|坐着|坐下|盘起来|盘腿|抱膝坐|落座/,
    kneel: /跪|单膝/,
    lie: /躺|卧|平躺/,
    crouch: /蹲|蹲下|屈膝/,
  };
  const PROP_WORDS = {
    cup: /杯子|咖啡杯|拿杯|端杯|喝/,
    phone: /手机|打电话|拿手机/,
    table: /桌子|桌面|桌边|茶几/,
    chair: /椅子|凳子/,
    rail: /栏杆|扶手|围栏/,
    hat: /帽子|帽檐|鸭舌帽/,
    bag: /包|背包|挎包|肩带/,
    wall: /墙|靠着墙/,
    stairs: /台阶|阶梯/,
    pillow: /枕头|靠枕/,
    book: /书|读书/,
    umbrella: /伞|雨伞/,
  };
  const INTENT = {
    again: /^(?:再来(?:一个|一种)?|下(?:一)?个|换一个|换个姿势|挑一个|不重复.*再.*|另一个|其他)(?:吧|啊|呢)?[！!。？?]*$/,
    switchHand: /(?:换|改|换一?只).{0,4}(?:手|胳膊|手臂)|(?:手|胳膊|手臂).{0,3}(?:换一?只|换边|换另一只)/,
    keepLegs: /(?:腿|脚|膝盖).{0,4}(?:别动|不要动|不动|保持|别改|不许动)|(?:别动|不要动|保持原样).{0,4}(?:腿|脚|膝盖)/,
    localEdit: /(?:把|让|手).{0,6}(?:放|摆|靠|搁|扶).{0,4}(?:脸|脸旁|耳边|头上|肩上|腰|膝盖)/,
    // 手的高度/位置微调（「手放低一点」「胳膊抬高一点」）也算局部编辑。
    handAdjust: /(?:手|胳膊|手臂).{0,3}(?:放低|放高|抬高|压低|降低|举高|举低|抬高一点|放低一点)/,
    photoShot: /(?:拍|照|来一?张|出图|摄影|写真|留念|自拍)/,
  };
  // **拍摄装置**：对镜自拍这类请求要「持手机 + 对镜取景」。
  // 摄影库里没有镜子/手机 → 这类请求只能给「模拟持机」的姿态，并如实说明。
  const SETUP_WORDS = {
    mirror: /对镜|对着镜子|照镜子|镜前|镜子/,
  };
  // 举着手机的手应该在哪：脸旁 / 脸前。
  const CAMERA_HAND_TARGETS = ['beside_face', 'head_or_face'];
  // 「别遮住眼睛」这类**可见性否定**：手在这些部位就会挡住。
  const BLOCKING_TARGETS = {
    eyes: ['forehead', 'head_or_face'],
    face: ['cheek', 'jaw', 'chin', 'forehead', 'head_or_face'],
    mouth: ['jaw', 'chin'],
  };
  // 部位词 → 约束 id（保留 / 否定用同一套）。
  const PART_SPANS = [
    { id: 'left-hand', re: /左手/ },
    { id: 'right-hand', re: /右手/ },
    { id: 'hands', re: /手|胳膊|手臂/ },
    { id: 'legs', re: /腿|脚|膝盖|膝/ },
    { id: 'head', re: /头|脑袋|脖子/ },
    { id: 'eyes', re: /眼|眼睛/ },
    { id: 'face', re: /脸|面部|腮/ },
    { id: 'mouth', re: /嘴|嘴唇/ },
    { id: 'waist', re: /腰/ },
    { id: 'body', re: /身体|整体|其余|其他部位|别的部位/ },
  ];
  const PART_CN = {
    'left-hand': '左手', 'right-hand': '右手', hands: '手', legs: '腿',
    head: '头', eyes: '眼睛', face: '脸', mouth: '嘴', waist: '腰', body: '整体',
  };
  // 「保留 / 别动」标记 —— 这些是**约束**，不是被禁止的动作。
  // （刻意不含裸「保持」：用户说「保持微笑」不是在要求整体别动。）
  const KEEP_MARKERS = ['保持原样', '保持不动', '不要动', '不许动', '不要改', '不要变', '不要调整',
    '别动', '别改', '别变', '别调整', '别乱动', '保留'];
  // 「别…动」「不要…动」这类**分离写法**也是保留要求（「手别跟着一起动」）。
  const KEEP_SPAN_RE = /(?:别|不要|不许|不想|不能)[^，,。；;！!？?]{0,8}?(?:动|移动|挪动|变)/;
  // 否定词：否定的是「哪一个候选」取决于它能不能落到库里的动作名上。
  // 否定词可能不在句首（「我想不要比心」「能不能别挥手」）→ 句中也要认。
  const NEGATION_ANY_RE = /不要做|不用做|不要|不想要|不需要|不想|不用|不是|不像|别/;
  // 被否定的短语到这里为止（「不要比耶改成托腮」→ 否定的是「比耶」）。
  const NEG_PHRASE_STOP_RE = /[而但改换要想就那这请帮或]/;
  // 否定词本身不算动作（「不要」「别」是语法，不是姿势）。
  const NEGATION_MARKERS = ['不要', '不想', '不用', '不需要', '不想要', '不是', '别', '不要做', '不用做'];

  // 从正则里反查出字面量，用来把「场景词 / 风格词」从动作匹配里剔除。
  const literalsOf = (map) => {
    const out = new Set();
    for (const re of Object.values(map)) {
      for (const m of re.source.matchAll(/[一-龥]{2,}/g)) out.add(m[0]);
    }
    return out;
  };
  const SCENE_LITERALS = literalsOf(SCENE_WORDS);
  const STYLE_LITERALS = literalsOf(EMOTION_WORDS);
  // 「不是静态姿势请求」的判定：要求变成另一种形态，或要求一种撑不住的状态。
  // 检索器只说「这不是静态姿势能表达的请求」，**不说「身体做不到」** ——
  // 身体能力是执行器的事，检索器无权替它下结论。
  // App 里没有对应实现的姿势类型（倒立/爬行这类）—— 与「变成另一种形态」分开说，
  // 但**都不能**拿通用站姿冒充。
  const NOT_A_POSE_RE = /变成|变为一|化成|长出|变成.*(?:形状|样子)|漂浮|浮空|腾空|太空|宇宙|外星|海底|水下|游泳|潜水|骑自行车|骑马|开车|摩托|直升机|飞机|婴儿|小孩|多人|两个人一起|三个人/;
  const NOT_IMPLEMENTED_POSE_RE = /倒立|倒挂|倒立走|爬行|匍匐|悬挂|吊在|挂在|劈叉|一字马/;
  // 查询里已经带着**拍摄语境**（自拍/拍照/姿势…）时，不许因为出现了
  // 「飞机」「漂浮」「小孩」这类词就把整条请求判成「不是静态姿势」——
  // 「坐飞机前的自拍」「在舞台上唱歌拍照」都是正经的拍摄请求。
  // 词本身不是判决：判的是**这条请求要什么**。
  const PHOTO_CONTEXT_RE = /自拍|拍照|照镜子|对镜|镜前|姿势|美姿|写真|摆拍|人像|半身|全身|出片|站|坐|跪|躺|走|跑|跳|pose/i;

  // ---------------- 索引 ----------------
  let INDEX = null;
  function ensureIndex() {
    if (INDEX) return INDEX;
    const lib = G.POSA_PHOTO_LIBRARY && G.POSA_PHOTO_LIBRARY.entries;
    const fams = G.POSA_PHOTO_INDEX && G.POSA_PHOTO_INDEX.families;
    if (!lib || !fams) return null;
    const tokens = Object.create(null);
    const entriesById = new Map();
    // 名字（label + 别名）的文档频率：用来做 IDF。
    // 「自然」只有一条姿势叫它 → 区分度高；「站姿」好几个姿势都带 → 区分度低。
    const nameDf = Object.create(null);
    const nameSet = new Set();
    const tagDf = Object.create(null);
    for (const e of lib) {
      entriesById.set(e.id, e);
      const names = [e.label].concat((e.names && e.names.aliases) || []);
      for (const n of new Set(names)) {
        if (!n) continue;
        nameSet.add(n);
        nameDf[n] = (nameDf[n] || 0) + 1;
      }
      for (const t of e.tags || []) tagDf[t] = (tagDf[t] || 0) + 1;
      const toks = new Set([e.label, e.posture]);
      for (const a of (e.names && e.names.aliases) || []) toks.add(a);
      for (const t of e.tags || []) toks.add(t);
      for (const s of e.scene || []) toks.add(s);
      for (const m of e.emotion || []) toks.add(m);
      const t2 = new Set(toks);
      for (const t of toks) {
        // 纯中文：切 2-gram。混合字母（如「V字手势」）：切掉字母后的中文部分再切，
        // 否则查询词里的「V」被丢掉后，「字手势」就命中不了这条姿势。
        const cjk = t.replace(/[^一-龥]/g, '');
        if (cjk.length >= 2) for (let i = 0; i + 1 < cjk.length; i++) t2.add(cjk.slice(i, i + 2));
      }
      for (const t of t2) {
        if (!t) continue;
        (tokens[t] || (tokens[t] = [])).push(e.id);
      }
    }
    const familiesById = new Map();
    for (const f of fams) familiesById.set(f.familyId, f);
    const N = Math.max(1, lib.length);
    const idf = (df) => Math.log((N + 1) / (df + 1)) / Math.log(N + 1);
    INDEX = { tokens, entriesById, familiesById, nameDf, nameSet, tagDf, size: lib.length, idf };
    return INDEX;
  }

  // ---------------- 约束解析的小工具 ----------------
  // 库里有没有这个名字（含别名）？有 → 这个否定短语排除的是**真实存在的候选**。
  // 没有 → 它不是「禁止某个动作」，而是别的意思（别遮住眼睛 / 别太僵 / 别动）。
  function resolveLibraryPhrase(phrase, index) {
    if (!phrase || phrase.length < 2 || !index) return null;
    if (index.nameSet.has(phrase)) return { phrase, kind: 'exact' };
    for (const n of index.nameSet) if (n.indexOf(phrase) === 0) return { phrase, kind: 'prefix' };
    return null;
  }
  // 句子里提到哪些部位（保留项 / 否定项都要用）。
  function detectParts(text) {
    if (!text) return [];
    const hit = [];
    for (const p of PART_SPANS) if (p.re.test(text)) hit.push(p.id);
    // 「左手」已经比「手」精确；「整体」已经比任何局部精确。
    if (hit.indexOf('left-hand') >= 0 || hit.indexOf('right-hand') >= 0) {
      const i = hit.indexOf('hands');
      if (i >= 0) hit.splice(i, 1);
    }
    if (hit.indexOf('body') >= 0) return ['body'];
    return hit;
  }
  const partsCn = (parts) => (parts || []).map((p) => PART_CN[p] || p).join('和');
  // 句子里第一个「保留/别动」标记的位置（取最长的那个标记，避免「不要动」被「别动」截断）。
  function keepMarkerIndex(clause) {
    let best = -1, bestLen = 0;
    for (const m of KEEP_MARKERS) {
      const i = clause.indexOf(m);
      if (i >= 0 && m.length > bestLen) { best = i; bestLen = m.length; }
    }
    return best;
  }
  // 用户是不是**点名**了这条姿势：
  //   · 归一化后的名字出现在查询里（用户照着名字说的），或
  //   · 某个完整词与名字 substantial 重叠（≥3 字且互相覆盖 ≥40%）。
  // 旧库条目（摄影用途没确认过）只有在这种情况下才允许出现 ——
  // 但「用户用一句话描述了这条姿势」也算点名：否则「单臂上举」这种
  // 自然说法永远命中不了「单臂上举·古典伸展」这条。
  function namedByUser(entry, q) {
    const names = [entry.label].concat((entry.names && entry.names.aliases) || []);
    const qText = normName(q.text);
    const qWords = q.words.map(normName).filter((w) => w.length >= 2);
    for (const n of names) {
      const nn = normName(n);
      if (!nn) continue;
      if (nn.length >= 2 && qText.indexOf(nn) >= 0) return true;
      for (const w of qWords) {
        if (nn === w) return true;
        if (w.length >= 3 && nn.length >= 3
          && Math.min(w.length, nn.length) / Math.max(w.length, nn.length) >= 0.4) return true;
      }
    }
    return false;
  }
  // 条目**自己声明**的手数：只看标签/别名里有没有写「双手 / 单手 / 单臂」。
  // 不用 handTargets 猜 —— 那里有 'free'/'down_at_side' 这种「手在身侧」，
  // 猜出来的手数不可靠（「手插袋」两只手都在腰侧，其实是单手动作）。
  const BOTH_HANDS_RE = /双手|两只手|两手|双剪刀手|两边都|双臂|两臂/;
  const SINGLE_HAND_RE = /单手|一只手|单臂/;
  function entryHandCount(entry) {
    const names = [entry.label].concat((entry.names && entry.names.aliases) || []);
    for (const n of names) if (n && BOTH_HANDS_RE.test(n)) return { count: 'both', declared: true };
    for (const n of names) if (n && SINGLE_HAND_RE.test(n)) return { count: 'single', declared: true };
    return { count: null, declared: false };
  }
  // 条目里**在做动作的那只手**是哪边（'free'/'down_at_side' 的手不算）。
  function activeHandSides(entry) {
    const ht = (entry.body && entry.body.handTargets) || [];
    const out = [];
    for (const h of ht) {
      if (!h.side || !h.target) continue;
      if (h.target === 'free' || h.target === 'down_at_side') continue;
      if (out.indexOf(h.side) < 0) out.push(h.side);
    }
    return out;
  }

  // ---------------- 查询解析 ----------------
  function parseQuery(text, history) {
    const raw = String(text || '');
    const t = raw.toLowerCase();
    const q = {
      text: raw, scene: [], emotion: [], posture: [], props: [],
      words: [], grams: [], actionTokens: [], intent: 'photo', matchedClauses: [],
      forbidden: [], keep: [], avoid: [], hands: null, side: null, setup: null,
    };
    for (const id of Object.keys(SCENE_WORDS)) if (SCENE_WORDS[id].test(t)) { q.scene.push(id); q.matchedClauses.push('场景:' + id); }
    for (const id of Object.keys(EMOTION_WORDS)) if (EMOTION_WORDS[id].test(t)) { q.emotion.push(id); q.matchedClauses.push('情绪:' + id); }
    for (const id of Object.keys(POSTURE_WORDS)) if (POSTURE_WORDS[id].test(t)) { q.posture.push(id); q.matchedClauses.push('姿态:' + id); }
    for (const id of Object.keys(PROP_WORDS)) if (PROP_WORDS[id].test(t)) { q.props.push(id); q.matchedClauses.push('道具:' + id); }
    // 拍摄装置：「对镜自拍」要的是持机取景，不是某个动作。
    const setupPhrases = [];
    for (const id of Object.keys(SETUP_WORDS)) {
      const m = raw.match(SETUP_WORDS[id]);
      if (!m) continue;
      q.setup = q.setup || {};
      q.setup[id] = true;
      setupPhrases.push(m[0]);
      q.matchedClauses.push('拍摄装置:' + id);
    }

    // ---- 分句：每句是「保留要求 / 否定 / 动作」三类之一 ----
    // 旧版用一条正则去抓否定词后面的几个字，结果「别动」被切成禁止项「动」，
    // 「左手和腿别动」里的「左手」又被当成了「用左手」。这里按句子的**语义**
    // 分类：否定只对能落到库里动作名的短语生效；「别动/保留」是约束；
    // 左右手与手数只看动作句。
    const index = ensureIndex();
    const clauses = raw.split(/[，,。；;！!？?、\n]+/).map((s) => s.trim()).filter(Boolean);
    const actionClauses = [];
    for (const clause of clauses) {
      const keepAt = keepMarkerIndex(clause);
      const keepSpan = keepAt < 0 ? clause.match(KEEP_SPAN_RE) : null;
      if (keepAt >= 0 || keepSpan) {
        const subject = keepAt >= 0 ? clause.slice(0, keepAt).trim() : clause;
        const marker = keepAt >= 0 ? clause.slice(keepAt) : (keepSpan ? keepSpan[0] : '');
        let parts = detectParts(subject);
        if (!parts.length) parts = detectParts(clause.slice(keepAt >= 0 ? keepAt + marker.length : 0));
        q.keep.push({ phrase: (subject ? subject : '') + marker, parts: parts.length ? parts : ['body'] });
        q.matchedClauses.push('保留:' + (subject || partsCn(parts) || '整体'));
        continue;
      }
      if (NEGATION_ANY_RE.test(clause)) {
        // 否定词可能不在句首（「我想不要比心」「能不能别挥手」）→ 句中也认。
        const at = clause.search(NEGATION_ANY_RE);
        const before = clause.slice(0, at).trim();
        let phrase = clause.slice(at + clause.slice(at).match(NEGATION_ANY_RE)[0].length).trim();
        const stop = phrase.search(NEG_PHRASE_STOP_RE);
        if (stop > 0) phrase = phrase.slice(0, stop).trim();
        if (before) actionClauses.push(before);
        if (!phrase) continue;
        const resolved = resolveLibraryPhrase(phrase, index);
        if (resolved) {
          q.forbidden.push(phrase);
          q.matchedClauses.push('禁止:' + phrase);
        } else {
          const parts = detectParts(phrase);
          if (parts.length) {
            q.avoid.push({ phrase, parts });
            q.matchedClauses.push('避免:' + phrase);
          } else {
            q.matchedClauses.push('否定(不是库内动作，不排除任何候选):' + phrase);
          }
        }
        continue;
      }
      actionClauses.push(clause);
      // 「换另一只手」是**切换意图**，不是「要一个单手动作」—— 不参与手数/左右判定。
      if (INTENT.switchHand.test(clause)) { q.matchedClauses.push('意图:换手'); continue; }
      if (/双手|两只手|两手|双臂|两臂/.test(clause)) { q.hands = 'both'; q.matchedClauses.push('手数:双手'); }
      else if (/单手|一只手|单臂/.test(clause)) { q.hands = 'single'; q.matchedClauses.push('手数:单手'); }
      const l = clause.indexOf('左手'), r = clause.indexOf('右手');
      if (l >= 0 && r < 0) { q.side = 'left'; q.matchedClauses.push('左右手:左手'); }
      else if (r >= 0 && l < 0) { q.side = 'right'; q.matchedClauses.push('左右手:右手'); }
      else if (l >= 0 && r >= 0) q.matchedClauses.push('左右手:左右都提到（不作为单侧约束）');
    }

    if (INTENT.again.test(raw.trim())) q.intent = 'again';
    else if (INTENT.switchHand.test(raw)) q.intent = 'switch-hand';
    else if (INTENT.keepLegs.test(raw) || INTENT.localEdit.test(raw) || INTENT.handAdjust.test(raw)) q.intent = 'local-edit';
    else if (INTENT.photoShot.test(raw)) q.intent = 'photo-shot';

    if (q.intent === 'again') {
      const prior = (history || []).filter((h) => h && h.parsed).slice(-1)[0];
      if (prior && prior.parsed) {
        const p = prior.parsed;
        q.scene = Array.from(new Set(q.scene.length ? q.scene : p.scene));
        q.emotion = Array.from(new Set(q.emotion.length ? q.emotion : p.emotion));
        q.posture = Array.from(new Set(q.posture.length ? q.posture : p.posture));
        q.inheritedFrom = prior.text;
        q.matchedClauses.push('继承上一轮:' + String(prior.text || '').slice(0, 20));
      } else {
        q.scene = q.scene.length ? q.scene : ['stand-natural'];
        q.matchedClauses.push('无历史可继承 → 回到自然站姿');
      }
    }

    // 词元只从**动作句**里取：否定句（「不要比心」）与保留句（「左手别动」）
    // 里的字不是动作词，拿去匹配只会制造噪声命中。
    const actionText = actionClauses.join(' ');
    // 词元：完整词 + 中文 2-gram。**完整词与 2-gram 分开记**，
    // 因为「手插袋」（完整词命中）比「重心」（2-gram 蹭到）可信得多。
    // 中英文数字连写（`V字手势`、`30度`）要**整体**保留：
    // 旧正则把 `V` 丢掉，查询词变成「字手势」，命不中「V字手势」这条别名。
    // **名字里的分隔符（·）不能当词边界**：库里叫「单臂上举·古典伸展」，
    // 切开就永远对不上名字，只能靠「伸展」这种切词蹭命中 → 第一名被抢走。
    const words = actionText.match(/[一-龥A-Za-z0-9·・]{2,}/g) || [];
    for (const w of words) {
      q.words.push(w);
      // 切词只在「中文 + 分隔符」的词上做，分隔符本身不算字。
      if (/^[一-龥·・]+$/.test(w)) {
        const cjk = w.replace(/[·・]/g, '');
        for (let i = 0; i + 1 < cjk.length; i++) q.grams.push(cjk.slice(i, i + 2));
      }
      // 常见后缀：把「自然一点」「自然一些」都归到「自然」。
      // 注意**不能**再加单字后缀「点」：那会把「重心偏一点」切成「重心偏一」这种废词，
      // 而废词照样能命中名字（『重心偏一边』包含『重心偏一』），把不该赢的条目顶上来。
      for (const suf of ['一点', '一些']) if (w.endsWith(suf) && w.length > suf.length) q.words.push(w.slice(0, w.length - suf.length));
    }
    q.words = Array.from(new Set(q.words.filter((w) => NEGATION_MARKERS.indexOf(w) < 0)));
    // 功能词切出来的 2-gram（「的姿势」「一下」「一点」）只会制造噪声命中：
    // 「庆祝的姿势」里的「的姿势」会让「双手举高欢呼」蹭到「招手」这种查询。
    const GRAM_STOP = ['的', '一下', '一点', '一些', '一个', '一种', '什么', '可以', '帮我', '给我', '我想', '那种', '这个', '姿势', '动作', '姿态', '样子', '感觉', '那种'];
    q.grams = Array.from(new Set(q.grams.filter((g) => NEGATION_MARKERS.indexOf(g) < 0 && g.indexOf('的') < 0 && GRAM_STOP.indexOf(g) < 0)));
    // 拍摄装置的字（「对镜」「镜子」）不是动作词 —— 它们是取景关系。
    if (setupPhrases.length) {
      const isSetup = (tok) => setupPhrases.some((p) => p.indexOf(tok) >= 0);
      q.words = q.words.filter((w) => !isSetup(w));
      q.grams = q.grams.filter((g) => !isSetup(g));
    }
    // 动作词元 = 全部词元 − 场景词 − 风格词。
    const excluded = (token) => SCENE_LITERALS.has(token) || STYLE_LITERALS.has(token);
    q.actionTokens = q.words.filter((w) => !excluded(w));
    for (const g of q.grams) if (!excluded(g) && q.actionTokens.indexOf(g) < 0) q.actionTokens.push(g);
    return q;
  }

  // ---------------- 匹配权重 ----------------
  // 名字（label + aliases）与标签分开看：**标签命中只是很弱的证据**。
  // 每个词元取**最好的一次匹配**（不叠加），再乘以该名字的 IDF。
  //
  // 名字比较用**归一化**后的形式：库里的名字带分隔符（「单臂上举·古典伸展」），
  // 用户嘴里说的是「单臂上举的古典伸展」—— 不归一化就永远对不上，
  // 只能靠「伸展」这种切词蹭命中，结果被别的姿势抢走第一名。
  const normName = (s) => String(s || '').replace(/[·・的\s\-_/、,，.。]/g, '');
  // 名字的字在查询词里**按顺序出现**（中间可以夹别的字）：
  // 用户说「花瓣手托脸」，库里叫「花瓣托脸」—— 差一个字也是点名。
  function isSubsequence(needle, hay) {
    let i = 0;
    for (let j = 0; j < hay.length && i < needle.length; j++) if (hay[j] === needle[i]) i++;
    return i === needle.length;
  }
  // 场景词/风格词出现在**更长的词**里（「很自然」「伸出一条腿放松」）→
  // 它是**维度词**不是动作词：维度由 scene/emotion 过滤器负责。
  // 拿维度词当动作命中，会让「安静站姿」抢掉「轻扶腰」的第一名。
  function isDimensionOnly(name, token) {
    const nn = normName(name), tt = normName(token);
    if (!nn || !tt || nn === tt) return false;
    if (!SCENE_LITERALS.has(name) && !STYLE_LITERALS.has(name)) return false;
    // 必须**真的出现在这个词里**才算维度命中
    // （否则「芭蕾低位弧形手位」里的「芭蕾」会把它自己的正经匹配挡掉）。
    if (tt.indexOf(nn) < 0) return false;
    return tt.length > nn.length;
  }
  // 一个词元 × 一条名字的候选匹配（带权重）。
  // 一个词元只取**最好的一次**名字命中 —— 同一个词元不该给同一条姿势记两笔。
  function matchCandidates(entry, token, isWord, index) {
    const names = [entry.label].concat((entry.names && entry.names.aliases) || []);
    const out = [];
    const tt = normName(token);
    if (!tt) return out;
    const tokenChars = new Set(tt.split(''));
    for (const n of names) {
      if (!n) continue;
      const df = index.nameDf[n] || 1;
      const nn = normName(n);
      if (!nn) continue;
      const nameChars = Array.from(new Set(nn.split('')));
      const covered = nameChars.filter((c) => tokenChars.has(c));
      const base = { matchedName: n, df, nameLen: nn.length, nameCharCount: nameChars.length, tokLen: tt.length, covered, exact: false, level: '', dir: '', base: 0, weight: 0 };
      const push = (level, dir, b, cov) => {
        out.push({ ...base, level, dir, base: b, weight: b * index.idf(df) * (0.45 + 0.55 * cov) });
      };
      if (isDimensionOnly(n, token)) { push('dimension', 'dimension', 0.05, 1); continue; }
      if (nn === tt) { push(isWord ? 'name' : 'fragment', 'exact', isWord ? 1.0 : 0.30, 1); out[out.length - 1].exact = true; continue; }
      if (tt.indexOf(nn) >= 0) {
        // 名字被查询词包含：**名字占查询词的比例越高，越接近「点名这条姿势」**
        const cov = Math.min(1, nn.length / tt.length);
        push(isWord ? 'name' : 'fragment', 'name-in-query', isWord ? 0.80 : 0.20, cov);
        continue;
      }
      if (nn.indexOf(tt) >= 0) { push(isWord ? 'name' : 'fragment', 'query-in-name', isWord ? 0.55 : 0.12, 1); continue; }
      if (isWord && nn.length >= 3 && isSubsequence(nn, tt)) {
        push('name', 'name-subseq', 0.80, Math.min(1, nn.length / tt.length));
        continue;
      }
      // 名字和查询**开头就是同一段**（「倚墙单腿微屈」vs 库里的「倚墙单腿屈膝」）：
      // 差的是结尾那一两个字，也是点名。中间差的不算（那可能是另一个动作）。
      if (isWord && nn.length >= 3 && tt.length >= 3 && Math.abs(nn.length - tt.length) <= 3) {
        let pre = 0;
        while (pre < nn.length && pre < tt.length && nn[pre] === tt[pre]) pre++;
        if (pre >= 3) push('name', 'name-prefix', 0.80, Math.min(1, pre / tt.length));
      }
    }
    if (!out.length) {
      const tagDf = index.tagDf[token];
      if (tagDf) out.push({ level: 'tag', dir: 'tag', matchedName: '', df: tagDf, nameLen: 0, nameCharCount: 0, tokLen: tt.length, covered: [], exact: false, base: 0.08, weight: 0.08 * index.idf(tagDf) });
    }
    return out;
  }

  // 条目「手要放到哪些身体部位」：来自 handTargets 与语义配方的 contact 目标。
  function entryTargetParts(entry) {
    const out = new Set();
    for (const h of (entry.body && entry.body.handTargets) || []) if (h.target) out.add(h.target);
    const r = entry.body && entry.body.recipe;
    if (r && r.intent && r.intent.goals) for (const g of r.intent.goals) if (g.target && g.target.part) out.add(g.target.part);
    return out;
  }

  // 共用别名（同一个说法挂在好几条姿势上，如「背对着镜头」）时，
  // 用**条目自己的名字**对查询的覆盖度做区分：名字更贴合的那条赢
  // （「背对着镜头」→ 背身回眸，不是撩发回眸）。
  function labelCoverage(entry, q) {
    const labelChars = new Set(normName(entry.label).split(''));
    if (!labelChars.size) return 0;
    const qChars = new Set(q.words.map(normName).join('').split(''));
    if (!qChars.size) return 0;
    let hit = 0;
    for (const c of labelChars) if (qChars.has(c)) hit++;
    return hit / labelChars.size;
  }
  function score(entry, q, ctx, index) {
    const reasons = [], satisfied = [], needsAdjustment = [], unknowns = [];
    const names = [entry.label].concat((entry.names && entry.names.aliases) || []);

    // ---- 否定项：只对**能落到库里动作名**的短语生效 ----
    // 「不要比心」→ 排除「比心」那几条（库里真的叫这个名字的）；
    // 「不要太僵」「别遮住眼睛」「别动」→ 不是库内动作名，**不排除任何候选**。
    // 否定否定的是「哪一个候选」，由库里实际的名字决定，不由字面猜。
    for (const f of q.forbidden) {
      const hit = names.find((n) => n.indexOf(f) >= 0);
      if (hit) {
        return { total: 0, rejected: true, unmet: ['用户明确不要:' + f], reasons, satisfied, needsAdjustment, unknowns, forbidden: true };
      }
    }
    // ---- 摄影用途未确认的旧库条目：只能在**明确命中它自己名字**时出现 ----
    const photoVerified = entry.photoVerified !== false;

    // ---- 手数（单手/双手）：库里条目**自己声明**了才算数 ----
    // 查询要单手/双手时，条目没声明手数 → 它只匹配到「手势那一半」，
    // 不能当成满足了手数要求（写进待调整）。它排在声明了手数的那款后面，
    // 但**只限于同一个手势的其它款式之间**（见 retrieve() 里的款式竞争分析）。
    const handInfo = entryHandCount(entry);
    const handConstrained = !!q.hands;
    const handUnsatisfied = handConstrained && handInfo.count !== q.hands;
    let postureBonus = 0, posturePenalty = 0;

    // ---- 语义匹配：逐词元按匹配类型加权 ----
    let semanticWeight = 0;
    // **一个名字算一次**（同一个名字被多个切词命中只算一条证据）：
    // 「另一」「一只」「只手」三个切词命中的是同一条别名「一只手扶着另一只手臂」
    // —— 那是**一条**弱证据，不是三条。
    const groups = new Map();
    const hitTokens = [];
    let exactNameHit = false;
    let matchLevel = '';   // 最强的一次命中来自哪一层：name / fragment / dimension / tag
    let variant = null;    // 命中的是「加了限定词的另一个版本」（双手比耶 vs 比耶、手指比心 vs 比心）
    const wordHitTokens = [];
    const LEVEL_RANK = { name: 3, fragment: 2, dimension: 1, tag: 0 };
    const matchToken = (token, isWord) => {
      // **不查倒排索引**：查询词可能比任何名字都长（「咖啡店坐着和人对谈」），
      // 这时要靠「名字被查询词包含」这一层匹配 —— 索引里没有这个长词就直接跳过，
      // 会把「对谈」这类精确别名整条丢掉（实测该查询第一名被无关姿势占了）。
      const cands = matchCandidates(entry, token, isWord, index);
      if (!cands.length) return;
      // 一个词元只取**最好的那次**名字命中：同一个词元不该给两条名字各记一笔
      // （「倚靠」既等于别名「倚靠」又是「倚靠·自然立姿」的一部分 → 只能算一次）。
      const best = cands.reduce((a, b) => (b.weight > a.weight ? b : a));
      const key = best.matchedName || ('tag:' + token);
      let g = groups.get(key);
      if (!g) { g = { covered: new Set(), cands: [], level: '' }; groups.set(key, g); }
      for (const c of best.covered) g.covered.add(c);
      g.cands.push(best);
      if (!g.level || LEVEL_RANK[best.level] > LEVEL_RANK[g.level]) g.level = best.level;
      hitTokens.push(token + (isWord ? '(词)' : '(切词)'));
      if (isWord) wordHitTokens.push(token);
      if (!matchLevel || LEVEL_RANK[best.level] > LEVEL_RANK[matchLevel]) matchLevel = best.level;
      // 「用户点了这条姿势的名字」= 名字**完全等于**某个查询词元（词或切词都算）。
      if (best.exact) exactNameHit = true;
      // 用户点的是「比耶」，这条只有「双手比耶」这种**加了限定词的版本** →
      // 它们是不同款式，不许当同义词混过去。
      if (isWord && best.dir === 'query-in-name' && !variant) {
        const at = best.matchedName.indexOf(token);
        const prefix = at > 0 ? best.matchedName.slice(0, at) : '';
        if (prefix) variant = { token, name: best.matchedName, prefix };
      }
    };
    // **完整词先算，切词只补完整词没覆盖到的部分**：
    // 「单臂上举·古典伸展」命中了名字本身，切词「伸展」是同一个词的一部分，
    // 再加一次分 → 别的姿势（「伸展上半身」）靠切词攒分抢走第一名。
    for (const token of q.actionTokens) if (q.words.indexOf(token) >= 0) matchToken(token, true);
    for (const token of q.actionTokens) {
      if (q.words.indexOf(token) >= 0) continue;
      if (wordHitTokens.some((w) => w.indexOf(token) >= 0 || token.indexOf(w) >= 0)) continue;
      matchToken(token, false);
    }
    for (const g of groups.values()) {
      // 同一个名字只算一次（多个切词命中同一条别名 = 一条证据，不是多条）。
      const best = g.cands.reduce((a, b) => (b.weight > a.weight ? b : a));
      semanticWeight += best.weight;
    }
    // **身体部位目标**：用户说「手搭在膝盖上」，手要去的部位是膝盖 ——
    // 库里目标部位就是膝盖的条目才该排前面（否则「手搭额头」的遮阳会插到前面）。
    const targets = entryTargetParts(entry);
    for (const [part, re] of Object.entries(BODY_PART_WORDS)) {
      if (!re.test(q.text)) continue;
      if (targets.has(part)) {
        semanticWeight += 0.15;
        satisfied.push('手部目标符合:' + part);
        reasons.push({ k: 'body-part', v: 1, why: '你说手要到「' + part + '」，这条姿势的目标部位就是 ' + part });
      }
    }
    // 命中强度**不硬截断在 1**：截断会让「桌边托腮看窗外」和「托腮」并列第一，
    // 谁在前就变成入库顺序说了算。1.5 的上限仍保留上限语义，但强弱可分。
    // **共用别名**（同一个说法挂在好几条姿势上，如「背对着镜头」）时，
    // 用条目自己的名字对查询的覆盖度做区分：名字更贴合的那条赢
    // （「背对着镜头」→ 背身回眸，不是撩发回眸）。
    const labelFactor = exactNameHit ? (0.9 + 0.2 * labelCoverage(entry, q)) : 1;
    const semanticScore = Math.min(1.5, semanticWeight) * labelFactor;
    const s1 = Math.min(1, semanticScore);   // 「有没有命中」用
    const authored = entry.kind === 'composed-recipe' || entry.kind === 'composed-semantic';

    if (!photoVerified && !exactNameHit && !namedByUser(entry, q)) {
      // 旧库条目（摄影用途没确认过）：只有用户点名了它（或用一句话描述了它）才允许出现，
      // 不许因为「没有更好的匹配」就顶上来冒充。
      return { total: 0, rejected: true, unmet: ['摄影用途未确认'], reasons, satisfied, needsAdjustment, unknowns, unverifiedPurpose: true };
    }
    reasons.push({
      k: 'semantic', v: +s1.toFixed(2),
      why: hitTokens.length
        ? '命中词:' + hitTokens.slice(0, 6).join('、') + (exactNameHit
          ? '（与名字/别名基本一致）'
          : matchLevel === 'fragment'
            ? '（只命中了片段词，不是你点名的那个动作）'
            : matchLevel === 'tag' ? '（只在标签里出现，证据很弱）' : '（仅部分命中）')
        : (authored ? '没有直接动作词命中（本条是摄影专门设计的配方）' : '无直接词命中'),
    });

    // ---- 款式区分：命中的是「加了限定词的另一个版本」 ----
    // 「比耶」与「双手比耶」、「比心」与「手指比心」是不同款式，不许当同义词混过去。
    if (variant) {
      needsAdjustment.push({
        item: '款式', current: '这条是「' + variant.name + '」这一款（你点的是「' + variant.token + '」）',
        target: variant.token, how: '确认你要的是哪一款，或在应用后改成你点名的那一款',
      });
      posturePenalty += 0.05;
    } else if (matchLevel === 'fragment' && q.words.length) {
      // 只靠 2-gram 蹭到的：并没有直接命中你点名的动作。
      needsAdjustment.push({ item: '动作', current: '只命中了片段词，没有直接命中你点名的动作', target: '你点名的动作', how: '确认这条是不是你要的那款动作' });
      posturePenalty += 0.05;
    }
    // ---- 结构化维度：场景与情绪是**软维度** ----
    const sceneWant = q.scene.filter((s) => s !== 'emotion');
    const emoWant = q.emotion;
    let filterScore = 1;
    if (sceneWant.length) {
      const hit = sceneWant.filter((s) => (entry.scene || []).indexOf(s) >= 0);
      if (hit.length) satisfied.push('场景符合:' + hit.join('、'));
      else {
        filterScore -= 0.35;
        needsAdjustment.push({ item: '场景', current: '这条姿势的场景是 ' + (entry.scene || []).join('、') + '，与你要的 ' + sceneWant.join('、') + ' 不一致', target: sceneWant.join('、'), how: '按你要的场景挑一条更贴近的，或者明确说明这条只是近似' });
      }
    }
    if (emoWant.length) {
      const hit = emoWant.filter((e) => (entry.emotion || []).indexOf(e) >= 0);
      if (hit.length) satisfied.push('情绪符合:' + hit.join('、'));
      else {
        filterScore -= 0.25;
        needsAdjustment.push({ item: '情绪', current: '这条姿势的情绪是 ' + (entry.emotion || []).join('、') + '，与你要的 ' + emoWant.join('、') + ' 不一致', target: emoWant.join('、'), how: '按你要的情绪挑，或在执行后用局部调整改' });
      }
    }
    filterScore = Math.max(0, filterScore);
    reasons.push({ k: 'filters', v: +filterScore.toFixed(2), why: filterScore >= 1 ? '结构化要求全部满足' : '有结构化维度不一致（已记入待调整）' });

    // ---- 姿态：软需求，**不匹配时不能说「姿态符合」** ----
    // 「坐姿托腮」里的「坐姿」是**限定词**：坐着的托腮该赢过站着的托腮，
    // 所以姿态不符要真的扣分（不是软软地提一句）。
    if (q.posture.length) {
      if (q.posture.indexOf(entry.posture) >= 0) { satisfied.push('姿态符合:' + entry.posture); postureBonus = 0.12; }
      else {
        posturePenalty = 0.40;
        needsAdjustment.push({ item: '姿态', current: '这条是「' + entry.posture + '」，你要的是「' + q.posture.join('/') + '」', target: q.posture.join('/'), how: '换一条对应姿态的条目，或在执行后改髋膝角度' });
      }
    }
    // ---- 手数 / 左右 ----
    // 手数是**查询意图的约束**，不是普通词：库里条目自己声明了单手/双手才算满足；
    // 没声明的条目不能被当成满足（写进待调整），声明成另一种手数的是**明确违规**，
    // 直接排除并记账（不静默过滤）。
    if (q.hands) {
      const wantCn = q.hands === 'both' ? '双手' : '单手';
      if (handInfo.count === q.hands) {
        satisfied.push('手数符合:' + wantCn + (handInfo.declared ? '' : '（由手部目标推断，条目本身没写手数）'));
        if (handInfo.declared) postureBonus += 0.12;   // 明确声明的排前面
      } else if (handInfo.count) {
        return {
          total: 0, rejected: true,
          unmet: ['手数不符:你要' + wantCn + '，这条是' + (handInfo.count === 'both' ? '双手' : '单手') + '动作'],
          reasons, satisfied, needsAdjustment, unknowns, handMismatch: true,
        };
      } else {
        // 没声明手数 → 不能当成满足（写进待调整）。
        // 排序上的差别由 retrieve() 的「款式竞争」处理：只在**同一个手势的其它款式**
        // 之间用单/双手做区分，不因为条目没写手数就把无关动作排到后面。
        needsAdjustment.push({ item: '手数', current: '这条没有声明是单手还是双手', target: wantCn, how: '应用后确认只用' + (q.hands === 'both' ? '两只手' : '一只手') + '完成动作' });
        unknowns.push('库里这条没有声明手数，不能确认符合你的' + wantCn + '要求');
      }
    }
    if (q.side) {
      const wantCn = q.side === 'left' ? '左手' : '右手';
      const sides = activeHandSides(entry);
      if (sides.length) {
        if (sides.indexOf(q.side) >= 0) satisfied.push('方向符合:' + wantCn);
        else {
          posturePenalty += 0.08;
          needsAdjustment.push({ item: '左右手', current: '这条的动作手在' + sides.map((s) => (s === 'left' ? '左手' : '右手')).join('、'), target: wantCn, how: '应用后把这只手换到指定的一侧' });
        }
      } else {
        posturePenalty += 0.04;
        needsAdjustment.push({ item: '左右手', current: '这条没有标明用哪只手', target: wantCn, how: '应用后确认用' + wantCn + '完成动作' });
      }
    }
    // ---- 拍摄装置（对镜自拍）：库里没有手机/镜子 → 只能模拟持机 ----
    if (q.setup && q.setup.mirror) {
      const near = ((entry.body && entry.body.handTargets) || []).filter((h) => CAMERA_HAND_TARGETS.indexOf(h.target) >= 0);
      if (near.length === 1) {
        satisfied.push('有一只手举在脸旁，可以用来模拟持手机');
        postureBonus += 0.20;
        needsAdjustment.push({ item: '持机/取景', current: '场景里没有手机也没有镜子，这条只是模拟持机', target: '一只手举在脸旁模拟持手机、手机朝向对着镜子', how: '应用后把持机手调整到位，并如实说明这是模拟姿态' });
      } else if (near.length >= 2) {
        posturePenalty += 0.05;
        needsAdjustment.push({ item: '持机手', current: '两只手都在脸旁，没有手空出来举手机', target: '一只手举在脸旁（模拟持机）', how: '应用后把一只手改成持机姿态' });
      } else {
        posturePenalty += 0.15;
        needsAdjustment.push({ item: '持机手', current: '这条没有举在脸旁的手', target: '一只手举在脸旁模拟持手机', how: '应用后局部调整出持机姿态' });
      }
      unknowns.push('场景里既没有手机也没有镜子 → 这只是**模拟持机姿态**，手机朝向与对镜取景关系无法验证');
    }
    // ---- 可见性否定（「别遮住眼睛」）：手挡在那个部位就是违规 ----
    for (const av of (q.avoid || [])) {
      const blocking = [];
      for (const part of av.parts) for (const tgt of (BLOCKING_TARGETS[part] || [])) if (blocking.indexOf(tgt) < 0) blocking.push(tgt);
      if (!blocking.length) continue;
      const ht = (entry.body && entry.body.handTargets) || [];
      if (ht.some((h) => blocking.indexOf(h.target) >= 0)) {
        posturePenalty += 0.15;
        needsAdjustment.push({ item: '遮挡:' + partsCn(av.parts), current: '这条的手会挡到' + partsCn(av.parts), target: '手不要挡到' + partsCn(av.parts), how: '应用后把手放低或移开' });
      }
    }
    // ---- 道具：软需求。**不能说「场景已具备该道具」** ----
    let propBonus = 0, propPenalty = 0;
    if (q.props.length) {
      const have = (entry.props && entry.props.required) || [];
      const missing = q.props.filter((p) => have.indexOf(p) < 0);
      if (missing.length) {
        needsAdjustment.push({ item: '道具:' + missing.join('、'), current: '场景里没有这个道具', target: '用模拟持物姿态表达', how: '摆出模拟持物姿态，并在回复里说明道具不存在、接触未验证' });
        unknowns.push('需要道具[' + missing.join('、') + ']，场景里不存在 → 只能模拟，接触无法验证');
        propPenalty = 0.15;
      } else {
        // 这里只能说「这条姿势的配方本来就需要这个道具」——
        // **不能**说成「场景已具备该道具」（场景里本来就没有）。
        satisfied.push('这条姿势的配方本来就需要道具「' + q.props.join('、') + '」');
        unknowns.push('道具「' + q.props.join('、') + '」在场景里不存在，这条姿态只是模拟持物，不能声称真的碰到了');
        propBonus = 0.20;
      }
    }
    // ---- 身体适配 ----
    const currentRig = ctx.currentRig || 'makehuman';
    const rigOk = !entry.adaptation || !entry.adaptation.rigs || entry.adaptation.rigs.indexOf(currentRig) >= 0;
    // 只有 **rig 整身应用**的条目不能被拆开微调；
    // semantic-intent 走求解器、authored-controls 是手写精确角，都能微调。
    const recipeKind = (entry.body && entry.body.recipe && entry.body.recipe.kind) || '';
    const rigWholeBody = recipeKind === 'verified-rig';
    const s3 = (rigOk ? 0.5 : 0) + (rigWholeBody ? 0.15 : 0.3) + 0.2;
    reasons.push({ k: 'adapt', v: +s3.toFixed(2), why: rigOk ? '当前角色(' + currentRig + ')在适配名单内' : '当前角色(' + currentRig + ')不在适配名单内，需骨骼迁移' });
    if (!rigOk) unknowns.push('该姿势未在当前角色上验证过，适配状态未验证');
    if (rigWholeBody) needsAdjustment.push({ item: '精确角度', current: '这条只能整体应用（rig 路径），库里的 controls 是近似索引', target: '应用后用 inspect_pose 读回真实角度', how: '整体应用该条目，不要把近似角当真实角度报给用户' });

    // ---- 质量 ----
    const tilt = (entry.body && entry.body.torsoTilt) || 0;
    const clean = Math.max(0, 1 - Math.abs(tilt) / 25);
    const seenFam = ctx.seenFamilies && ctx.seenFamilies.has(entry.familyId);
    const fresh = seenFam ? 0.15 : 1;
    const propFree = ((entry.props && entry.props.required) || []).length === 0 ? 1 : 0.7;
    const s4 = 0.5 * clean + 0.3 * fresh + 0.2 * propFree;
    reasons.push({ k: 'quality', v: +s4.toFixed(2), why: (Math.abs(tilt) ? '躯干倾斜 ' + tilt + '°' : '躯干端正') + '；' + (((entry.props && entry.props.required) || []).length ? '道具为模拟动作' : '无需道具') + (seenFam ? '；该家族本会话已出现过' : '') });

    const ht = (entry.body && entry.body.handTargets) || [];
    if (ht.some((h) => h.target === 'head_or_face')) needsAdjustment.push({ item: '手部位置', current: '手在头/脸附近（姿态已含）', target: '按需要微调高度与角度', how: '在 edit 模式里用 head / joint / direction_offset goal 做小幅调整' });
    if (entry.body && entry.body.support && entry.body.support.verified === false) unknowns.push(entry.body.support.note || '支撑关系未验证');
    for (const lim of (entry.adaptation && entry.adaptation.knownLimits) || []) unknowns.push(lim);

    // ---- 总分 ----
    // 语义 0.30 + 结构 0.25 + 适配 0.25 + 质量 0.20，
    // 另加：动作匹配额外加分、摄影原创配方加权、旧库未确认条目扣分。
    const actionBonus = 0.35 * semanticScore;
    // 摄影用途未确认的旧库条目：用户**点名了它**的时候不再罚分
    // （「咖啡店坐着和人对谈」点名的就是「坐姿交谈·屈膝」），
    // 但不确定性照实写进 unknowns。
    const provenance = authored ? 0.12 : (photoVerified || exactNameHit ? 0 : -0.10);
    const fallbackPenalty = s1 <= 0 ? 0.12 : 0;
    const total = 0.30 * semanticScore + 0.25 * filterScore + 0.25 * s3 + 0.20 * s4
      + actionBonus + provenance - fallbackPenalty + propBonus - propPenalty
      + postureBonus - posturePenalty;
    return { total: +total.toFixed(4), rejected: false, reasons, satisfied, needsAdjustment, unknowns, semantic: s1, semanticScore, matchLevel, handInfo, handUnsatisfied };
  }

  // ---------------- 检索主入口 ----------------
  function retrieve(text, ctx, history, limit) {
    const index = ensureIndex();
    if (!index) return null;
    const q = parseQuery(text, history);
    const context = ctx || {};

    // 不是静态姿势请求：直接如实说明，**不拿通用站姿冒充**，
    // 也不在这里下「身体做不到」的结论（那是执行器/运行时的判断）。
    if (NOT_IMPLEMENTED_POSE_RE.test(String(text || ''))) {
      return {
        query: q, results: [], empty: true,
        reasonKind: 'pose-not-implemented',
        emptyReason: '这条请求要的姿势（倒立/爬行/劈叉这类）App 里没有对应实现，摄影库里也没有条目。'
          + '如实说明「App 目前做不了这个动作」—— 这是功能未实现，不是「人的身体做不到」。',
        fallbackUsed: false, rejectedCount: 0, totalCandidates: 0,
      };
    }
    // 「猫」「狗」「飞机」「漂浮」这类词**本身不是判决**：
    // 只有当整条请求要的就是「变成那种东西 / 待在那种介质里」时才判不是静态姿势；
    // 顺带出现（坐飞机前的自拍、在舞台上唱歌）不许判。
    if (NOT_A_POSE_RE.test(String(text || '')) && !PHOTO_CONTEXT_RE.test(String(text || ''))) {
      return {
        query: q, results: [], empty: true,
        reasonKind: 'not-a-pose-request',
        emptyReason: '这个请求要求的形态不是静态人体姿势能表达的（例如变成另一种形态、漂浮在空中、换到别的介质里），摄影库里没有对应条目。'
          + '这**不是**「身体做不到」的结论，只是静态姿势库里没有这种参考 —— 如果只是想拍出类似的感觉，可以用身体控制器组合一个近似姿态，并如实说明这只是近似。',
        fallbackUsed: false, rejectedCount: 0, totalCandidates: 0,
      };
    }

    const runPass = (requireAction) => {
      const out = [], rejected = [];
      for (const entry of index.entriesById.values()) {
        if (entry.bucket === 'archived') continue;
        if (context.seenIds && context.seenIds.has(entry.id)) continue;
        if (context.requireCompatible && entry.adaptation?.rigs && !entry.adaptation.rigs.includes(context.currentRig||'makehuman')) continue;
        const s = score(entry, q, context, index);
        if (s.rejected) { rejected.push({ id: entry.id, unmet: s.unmet }); continue; }
        // **标签命中 / 只命中场景·风格词，都不算命中动作**：
        // 标签是库里的粗分类（「低位」几百条都有），场景/风格词是**维度**不是动作
        // （「很自然」「自然的站姿」）。拿它们当动作命中，会把一堆无关姿势塞进
        // 结果里，还抢掉真正的第一名。
        if (requireAction && (s.semantic <= 0 || s.matchLevel === 'tag' || s.matchLevel === 'dimension')) {
          rejected.push({
            id: entry.id,
            unmet: [s.semantic <= 0 ? '没有命中任何动作词'
              : s.matchLevel === 'tag' ? '只命中了标签，没有命中动作名' : '只命中了场景/风格词，没有命中动作名'],
          });
          continue;
        }
        if (q.intent === 'again' && context.seenFamilies && context.seenFamilies.has(entry.familyId)) continue;
        out.push({ entry, score: s });
      }
      out.sort((a, b) => b.score.total - a.score.total);
      return { out, rejected };
    };

    // 第一遍：必须真的命中动作。
    let pass = runPass(true);
    let fallback = false;
    // 第二遍：**泛用请求**（「来个pose」「摆个好看的」「对镜自拍」）退到场景兜底，
    // 并如实标注。但「手心朝上」这种**点名了身体部位/朝向**的动作请求，
    // 库里没有就必须返回空，不许拿托腮/比心这种无关姿势硬凑。
    const hasDimension = q.scene.length > 0 || q.emotion.length > 0 || q.forbidden.length > 0 || !!q.setup;
    const namesBodyPart = Object.values(BODY_PART_WORDS).some((re) => re.test(q.text))
      || /朝上|朝下|掌心|手心|手背|向上|向下|向前|往后|往外|贴紧|竖起|平举/.test(q.text);
    // 注意：条件里**不能**要求 q.actionTokens 非空 —— 「对镜自拍」「猫系少女的站姿」
    // 这类请求本来就没有动作词，正是要走场景兜底才有候选。
    if (!pass.out.length && (hasDimension || !namesBodyPart)) {
      const second = runPass(false);
      if (second.out.length) { pass = second; fallback = true; }
    }

    // ---- 手数约束的适用范围：只在「同一个手势的其它款式」之间做区分 ----
    // 「单手撩发」里，「撩发」有单手/未声明两个款式 → 用手数区分它们；
    // 但「插兜」只有一个款式时，不许因为它没写手数就把别的动作顶上来。
    if (q.hands) {
      const gestureTokens = q.actionTokens.filter((t) => index.nameSet.has(t));
      const namesOf = (o) => [o.entry.label].concat((o.entry.names && o.entry.names.aliases) || []);
      // 同一个手势的两种写法：「撩发」与「撩头发」、「比心」与「比个大心」——
      // 字面不一样，但字序相同，算同一个手势的不同款式。
      const sameGesture = (name, token) => {
        if (name.indexOf(token) >= 0) return true;
        if (token.length !== 2) return false;
        const i1 = name.indexOf(token[0]);
        if (i1 < 0) return false;
        return name.indexOf(token[1], i1 + 1) >= 0;
      };
      for (const token of gestureTokens) {
        const comp = pass.out.filter((o) => namesOf(o).some((n) => sameGesture(n, token)));
        if (comp.length < 2) continue;
        const declared = comp.filter((o) => o.score.handInfo && o.score.handInfo.count === q.hands);
        if (!declared.length) continue;
        // 声明了手数的那款才是这个手势的正解 → 没声明手数的款式不能拿更强的动作命中。
        let cap = 0;
        for (const o of declared) cap = Math.max(cap, o.score.semanticScore || 0);
        for (const o of comp) {
          if (o.score.handInfo && o.score.handInfo.count === q.hands) continue;
          const s = o.score.semanticScore || 0;
          if (s <= cap) continue;
          o.score.total = +(o.score.total - 0.65 * (s - cap)).toFixed(4);
          o.score.semantic = Math.min(1, cap);
          o.score.matchLevel = o.score.matchLevel || 'fragment';
        }
      }
      pass.out.sort((a, b) => b.score.total - a.score.total);
    }

    const seenFam = new Set(), picked = [];
    for (const o of pass.out) {
      if (seenFam.has(o.entry.familyId)) continue;
      seenFam.add(o.entry.familyId);
      picked.push(o);
      if (picked.length >= (limit || 12)) break;
    }

    const results = picked.map((o) => {
      const e = o.entry;
      const fam = index.familiesById.get(e.familyId);
      const variants = ((fam && fam.members) || [e.id]).slice(0, 8).map((vid) => {
        const ve = index.entriesById.get(vid);
        if (!ve) return null;
        const mv = (e.variants || []).filter((v) => v.id === vid)[0];
        return { id: ve.id, label: ve.label, mirrored: mv ? !!mv.mirrored : false, note: ve.id === e.id ? '主条目' : '同家族变体' };
      }).filter(Boolean);
      const satisfied = o.score.satisfied.slice();
      // ---- 候选诚实性：需要改动才能符合要求的，必须写清「不满足什么」，
      // 并且**不得**标成完全满足。satisfied 里只留**真的成立**的事。
      const caveats = [];
      for (const n of o.score.needsAdjustment) {
        caveats.push('不满足「' + n.item + '」：' + n.current + '（要改成：' + n.target + '）');
      }
      // 场景兜底不是「精确命中」→ 也不能算完全满足。
      if (fallback) caveats.push('按场景匹配：查询里没有明确的动作词，这条不是精确命中');
      if (q.keep.length) caveats.push('保留要求：' + q.keep.map((k) => partsCn(k.parts) + '保持原样').join('；') + ' —— 应用时只改其余部分');
      // 「已排除禁止项」只在**真的排除掉了东西**时才写。
      const excludedByNegation = Array.from(new Set(pass.rejected.reduce((acc, r) => acc.concat(
        (r.unmet || [])
          .filter((u) => String(u).indexOf('用户明确不要:') === 0)
          .map((u) => String(u).slice('用户明确不要:'.length))
      ), [])));
      if (excludedByNegation.length) satisfied.push('已按你的要求排除：' + excludedByNegation.join('、'));
      const caveatText = caveats.length
        ? '该候选不满足以下要求，需在应用后局部调整，不能当成完全满足：' + caveats.join('；')
        : '';
      return {
        id: e.id,
        label: e.label,
        name: { zh: (e.names && e.names.zh) || e.label, aliases: (e.names && e.names.aliases) || [] },
        familyId: e.familyId,
        kind: e.kind,
        scene: e.scene, emotion: e.emotion, posture: e.posture,
        recipeKind: e.body && e.body.recipe && e.body.recipe.kind,
        recipe: e.body && e.body.recipe,
        controlsPrecision: e.body && e.body.controlsPrecision,
        props: { required: (e.props && e.props.required) || [], contactPolicy: (e.props && e.props.contactPolicy) || '' },
        cameraSuggestion: e.cameraSuggestion || null,
        cameraAppliedByDefault: false,
        variants,
        relevance: {
          total: o.score.total,
          matchType: (o.score.matchLevel === 'name' || o.score.matchLevel === 'fragment')
            ? (o.score.semantic >= 0.95 ? 'exact' : 'partial')
            : 'scene-fallback',
          matchLevel: o.score.matchLevel || '',
          forbidden: q.forbidden.slice(),
          reasons: o.score.reasons,
          satisfied,
          needsAdjustment: o.score.needsAdjustment,
          caveats,
          caveat: caveatText,
          meetsAllRequirements: o.score.needsAdjustment.length === 0 && !fallback,
          hands: {
            count: (o.score.handInfo && o.score.handInfo.count) || null,
            declared: !!(o.score.handInfo && o.score.handInfo.declared),
            wanted: q.hands,
          },
          constraints: {
            keep: (q.keep || []).map((k) => ({ phrase: k.phrase, parts: k.parts })),
            avoid: (q.avoid || []).map((a) => ({ phrase: a.phrase, parts: a.parts })),
          },
          unknowns: o.score.unknowns,
          bodyFit: {
            status: (!e.adaptation || !e.adaptation.rigs || e.adaptation.rigs.indexOf((ctx && ctx.currentRig) || 'makehuman') >= 0) ? 'compatible' : 'needs-translation',
            rig: (ctx && ctx.currentRig) || 'makehuman',
            verifiedOn: (e.adaptation && e.adaptation.verifiedOn) || [],
          },
        },
      };
    });

    let emptyReason = null, reasonKind = null;
    if (!results.length) {
      reasonKind = 'no-library-match';
      emptyReason = '摄影库里没有匹配「' + String(q.text || '').slice(0, 30) + '」的条目'
        + (pass.rejected.length ? '（' + pass.rejected.length + ' 条因条件不符被排除）' : '')
        + '。库里没有参考 ≠ 身体做不到：可以改用现有身体控制器组合一个近似姿态（例如标定动作 palms_up / wave_left），也可以如实说明库里没有。';
    }

    return {
      query: q,
      results,
      empty: results.length === 0,
      emptyReason,
      reasonKind,
      fallbackUsed: fallback,
      rejectedCount: pass.rejected.length,
      totalCandidates: pass.out.length,
    };
  }

  G.POSA_PHOTO_RETRIEVAL = {
    ensureIndex, parseQuery, retrieve,
    SCENE_WORDS, EMOTION_WORDS, POSTURE_WORDS, PROP_WORDS, INTENT,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
