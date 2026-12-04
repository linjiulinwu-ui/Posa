/* Explicit physical requirements in user text. This module neither chooses nor executes a pose. */
(function (root) {
  const digits = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const numberPattern = '[\\d.零〇一二两三四五六七八九十百千点半]+';
  const metricPattern = '(?:毫米|厘米|公分|米|mm|cm|m)';
  const sceneTargets = [
    { id: 'window-frame', label: '窗框', pattern: /(?:摸|搭|扶|撑|按|抓|握|碰|贴|靠)[^，。；]{0,14}(?:窗框|窗台|窗沿)/ },
    { id: 'seat', label: '座面', pattern: /(?:坐到|坐在|坐上|坐进)[^，。；]{0,14}(?:椅面|座面|椅子|凳子|沙发|长椅)/ },
    { id: 'armrest', label: '扶手', pattern: /(?:摸|搭|扶住|扶着|抓|握|碰|贴|靠)[^，。；]{0,14}扶手/ },
    { id: 'table', label: '桌面', pattern: /(?:摸|搭|扶|撑|按|碰|贴|靠)[^，。；]{0,10}(?:桌面|桌沿|桌上)/ },
    { id: 'wall', label: '墙面', pattern: /(?:摸|搭|扶|撑|按|碰|贴|靠)[^，。；]{0,10}(?:墙面|墙壁|墙上)/ },
    { id: 'rail', label: '栏杆', pattern: /(?:摸|搭|扶|撑|按|抓|握|碰|贴|靠)[^，。；]{0,10}(?:栏杆|围栏)/ },
  ];

  function chineseNumber(text) {
    if (text === '半') return 0.5;
    if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);
    const parts = text.split('点');
    if (parts.length > 2 || !parts[0]) return NaN;
    let whole = 0;
    let place = null;
    for (const char of parts[0]) {
      if (Object.hasOwn(digits, char)) {
        if (place !== null) return NaN;
        place = digits[char];
      } else {
        const multiplier = { 十: 10, 百: 100, 千: 1000 }[char];
        if (!multiplier) return NaN;
        whole += (place ?? 1) * multiplier;
        place = null;
      }
    }
    if (parts.length === 1) return whole + (place ?? 0);
    if (!parts[1]) return NaN;
    if ([...parts[1]].some(char => !Object.hasOwn(digits, char))) return NaN;
    return whole + (place ?? 0) + Number('0.' + [...parts[1]].map(char => digits[char]).join(''));
  }

  function centimeters(amount, unit) {
    return chineseNumber(amount) * ({ 毫米: 0.1, mm: 0.1, 米: 100, m: 100 }[unit.toLowerCase()] ?? 1);
  }

  function getPolicy(text) {
    if (/只有[^。！？]{0,16}(?:完整|全部|都能)[^。！？]{0,12}(?:才|再)(?:执行|动|做)|(?:不能|无法)(?:全部|完整)[^。！？]{0,10}(?:就|则)(?:不要|别|只)/.test(text)) return 'all-or-nothing';
    if (/(?:做不到|不能|无法)[^。！？]{0,16}(?:先问|问我)|先问我[^。！？]{0,14}(?:放开|放宽|取消)/.test(text)) return 'clarify';
    if (/允许[^。！？]{0,14}(?:近似|部分完成)|可以[^。！？]{0,12}(?:近似|退一步)/.test(text)) return 'allow-safe-partial';
    if (/遇到冲突[^。！？]{0,14}(?:告诉我|说清|解释)/.test(text)) return 'explain';
    return 'normal';
  }

  function commandsOf(text) {
    return text.split(/[。！？!?；;，,\n]/).map(clause => clause.trim()).filter(Boolean)
      .map(clause => clause.replace(/^(?:同时|并且|但|然后|还要|接下来|以后|一直)\s*/, ''))
      .filter(clause => !/^(?:如果|假如|只有|允许|可以(?:做|近似)|做不到|不能|无法|我想测|请问|是否|能否|能不能|能不能够|为什么|怎么|怎样|如何|先告诉|先问我|先不要|先别|不要(?:把|让|坐|碰|碰到|碰触|摸|搭|扶|按|抓|握|贴|靠|转)|别(?:把|让|坐|碰|摸|搭|扶|按|抓|握|贴|靠|转))/.test(clause));
  }

  function locksFor(commands) {
    const locks = new Map();
    const add = (part, side, mode, tolerance) => {
      locks.set([part, side, mode].join('/'), { part, ...(side ? { side } : {}), mode, tolerance });
    };
    // 部位词表：手/腕 → hand；脚/足/踝/腿/膝 → foot。
    // **腿必须在这里**：缺了它「腿别动。」整条子句解析成零个 lock，
    // 用户的锁定意图在**第一轮**就丢了（2026-11-14 的 500 题实测：#5「腿别动。」locks=[]）。
    // part 必须留在执行器合法词表内（motion/intent.js LOCK_PARTS 里没有 leg），
    // 所以腿沿用 foot，与离线通道 mock-agent.js 的既有口径一致。
    // 侧别组改成**可选**：原来必须有「左/右/双/两」，于是「腿别动」「手别动」都不匹配。
    const limb = /^(?:请\s*)?(?:让|把)?(左|右|双|两(?:只)?)?(?:边|侧)?(手腕|手|腕|脚踝|脚掌|脚|足|大腿|小腿|膝盖|腿|膝)(?:都)?(?:的?位置)?(?:要)?(?:保持(?:原位|原样|不变|不动|现在的位置|现在这样)?|留在原地|留在原位|停在原地|停在原位|固定(?:在现在的位置)?|不许动|别动|不要动|不要滑|别滑|一毫米都不许改|位置不变)$/;
    for (const clause of commands) {
      if (/^脚掌(?:不要|别|不能)滑$/.test(clause)) add('foot', 'both', 'world-position', 0.004);
      const match = limb.exec(clause);
      if (match) {
        const [, label, name] = match;
        const side = label === '左' ? 'left' : label === '右' ? 'right' : 'both';
        add(/手|腕/.test(name) ? 'hand' : 'foot', side, 'world-position', /一毫米/.test(clause) ? 0.0006 : 0.004);
      }
      const head = /^(?:请\s*)?(?:(?:保持|固定)(?:头|脸|面部)(?:部)?(?:现在|当前|原来)?的?(?:朝向|方向|角度)|(?:头|脸)(?:部)?(?:的)?(?:朝向|方向|角度)(?:保持不变|不变|别变))$/;
      const chest = /^(?:请\s*)?(?:(?:保持|固定)(?:胸口|上身|躯干)(?:现在|当前|原来)?的?(?:朝向|方向|角度)|(?:胸口|上身|躯干)(?:保持原姿势|完全不动|别动|保持不动|不要动))$/;
      if (head.test(clause)) add('head', null, 'character-orientation', 0.01);
      if (chest.test(clause)) add('chest', null, 'character-orientation', 0.01);
    }
    return [...locks.values()];
  }

  // ---- 解除锁定 ------------------------------------------------------------
  // 锁一旦建立就会跨轮继承，所以必须给用户一个**撤销出口**：
  // 「腿可以动了」「手放开」「腿不用锁了」→ 该部位的锁立即作废。
  // 没有这个出口，锁会永久生效，越用越僵。
  // 注意：不能包含光秃秃的「可以动」——「手臂可以动」是**授权**（允许动），不是**撤销锁定**。
  // 把授权当撤销会让刚建立的锁立刻失效，等于锁根本没生效。
  const RELEASE_VERBS='(?:可以动了|可以动一动|能动了|随便动|随意动|放开|松开|不用(?:再)?(?:锁|保持|固定)|不锁了|解锁)';
  const PART_TOKENS={
    foot:'(?:大腿|小腿|膝盖|腿|膝|脚踝|脚|足|踝)',
    hand:'(?:手腕|手|手臂|胳膊|臂)',
    chest:'(?:胸口|上身|躯干|胸)',
    head:'(?:头|脸|面部|脑袋)',
  };
  function releasesFor(commands){
    const out=[];
    for(const [part,token] of Object.entries(PART_TOKENS)){
      const target='(左|右|双|两)?'+token;
      const after=new RegExp(target+'[^。；;]{0,8}?'+RELEASE_VERBS);
      const before=new RegExp(RELEASE_VERBS+'(?:一下|了|把|让|原先的|那个)?'+target);
      for(const clause of commands){
        const match=after.exec(clause)||before.exec(clause);
        if(match)out.push({part,side:match[1]==='左'?'left':match[1]==='右'?'right':'both'});
      }
    }
    return out;
  }

  function positionEditsFor(commands) {
    const hand = /^(?:(?:请|帮我|再|先)\s*)*(?:把|让)?(左|右|双|两(?:只)?)(?:边|侧)?(?:手腕|手掌|手臂|手)(?:再|先|稍微|轻轻|慢慢)?(?:抬|举|放(?:到|至|在|下|低|高|回)|垂下|移|挪|伸|搭(?:到|在|上)|扶(?:到|住|着|在)|叉腰)/;
    const foot = /^(?:(?:请|帮我|再|先)\s*)*(?:把|让)?(左|右|双|两(?:只)?)(?:边|侧)?(?:脚踝|脚掌|脚|足|腿)(?:再|先|稍微|轻轻|慢慢)?(?:(?:向|往)[前后左右上下内外](?:边|面|侧)?)?(?:抬|举|放(?:到|至|在|下|回)|移|挪|迈|跨|踏)/;
    return commands.flatMap(command => {
      if (/会不会|是不是|好不好|合适吗|为什么|怎么/.test(command)) return [];
      const handMatch = hand.exec(command);
      const match = handMatch || foot.exec(command);
      if (!match) return [];
      return [{ part: handMatch ? 'hand' : 'foot', side: match[1] === '左' ? 'left' : match[1] === '右' ? 'right' : 'both' }];
    });
  }

  function lockedHandContacts(commands, locks) {
    const goals = [];
    for (const [label, side] of [['左', 'left'], ['右', 'right']]) {
      if (!locks.some(lock => lock.part === 'hand' && [side, 'both'].includes(lock.side))) continue;
      const contact = new RegExp('^(?:请\\s*)?(?:把|让)?' + label + '(?:手掌|掌心|掌|手)[^，。；]{0,10}(?:放到|搭在|贴到|摸到|碰到|接触)(?:头顶|头上)$');
      if (commands.some(command => contact.test(command))) goals.push({ kind: 'locked-hand-contact', side, targetPart: 'head' });
    }
    return goals;
  }

  function conflicts(commands, locks) {
    const has = (part, side) => locks.some(lock => lock.part === part && (!side || lock.side === 'both' || lock.side === side));
    const result = [];
    const blocker = (code, message) => result.push({ code, status: 'unreachable', message });
    if (has('head') && commands.some(command => /^(?:请\s*)?(?:把|让)?(?:头|脸)(?:部)?[^，。；]{0,12}(?:转向|转到|转去|转过|扭向|水平转)[^，。；]+/.test(command))) {
      blocker('head-orientation-conflict', '保持头部当前朝向和转头需要不同的朝向，两个条件不能同时满足。');
    }
    for (const [word, side] of [['左', 'left'], ['右', 'right']]) {
      const moves = new RegExp('^(?:请\\s*)?(?:把|让)?' + word + '(?:脚踝|脚|足)(?:向|往)[^，。；]{0,10}(?:迈|挪|移动|跨|踏)');
      if (has('foot', side) && commands.some(command => moves.test(command))) {
        blocker('foot-position-conflict', '保持' + word + '脚原位和让同一只脚迈步需要不同的位置，两个条件不能同时满足。');
      }
    }
    if (has('foot', 'left') && has('foot', 'right') && commands.some(command => /(?:整个人|全身|整个身体)[^，。；]{0,16}(?:平移|整体移动)/.test(command))) {
      blocker('whole-body-translation-conflict', '双脚固定在原地时，整个人无法一起平移。你可以选择保持脚位，或者允许移动双脚。');
    }
    return result;
  }

  function rangeRequirements(commands, capabilities, referenceHeightCm) {
    const blockers = [];
    const requirements = [];
    const blocker = (code, message, status = 'unreachable') => blockers.push({ code, status, message });
    for (const command of commands) {
      const reverseHinge = new RegExp('^(?:请\\s*)?(?:把|让)?(?:[左右])?(肘|膝)(?:关节|盖)?[^，。；]{0,8}(?:反向|反方向|往后反|向后反)[^，。；]{0,14}(?:弯|屈)[^，。；]*?(' + numberPattern + ')\\s*(?:度|°)');
      const hinge = reverseHinge.exec(command);
      if (hinge && chineseNumber(hinge[2]) > 10) {
        blocker('reverse-hinge-limit', (hinge[1] === '肘' ? '手肘' : '膝盖') + '超过伸直位后无法再反向弯曲到这个角度。');
      }
      if (/^(?:请\s*)?(?:把|让)?(?:头|脸)(?:部)?[^，。；]{0,10}(?:转|旋转)[^，。；]{0,12}(?:一整圈|一圈|整整一圈|360\s*(?:度|°)|三百六十度)/.test(command)) {
        blocker('head-full-turn-limit', '头部相对躯干无法旋转一整圈。可以用转身配合转头达到朝向目标。');
      }
      const reachPattern = new RegExp('^(?:请\\s*)?(?:把|让)?([左右])?(?:手指尖|手指|手尖|手腕|手)[^，。；]{0,10}(?:伸到|伸至|伸出|伸向)[^，。；]{0,6}(?:距离|离)(?:同侧|左边|右边|左侧|右侧|[左右])?(?:肩膀|肩部|肩)[^，。；]{0,4}?(' + numberPattern + ')\\s*(' + metricPattern + ')(?:外|以外|远|处)?$', 'i');
      const reach = reachPattern.exec(command);
      if (reach) {
        const required = centimeters(reach[2], reach[3]);
        if (Number.isFinite(required)) {
          const side = reach[1] === '左' ? 'left' : reach[1] === '右' ? 'right' : null;
          const point = /指|手尖/.test(command) ? 'fingertip' : /腕/.test(command) ? 'wrist' : 'hand';
          const sides = side ? [side] : ['left', 'right'];
          const bounds = sides.map(armSide => {
            const arm = capabilities?.limbLengths?.[armSide]?.arm;
            if (!(capabilities?.heightUnits > 0) || !Number.isFinite(arm?.l1) || !Number.isFinite(arm?.l2)) return null;
            // Allow a conservative hand envelope when the adapter has no finger lengths.
            const hand = point === 'wrist' ? 0 : 0.18;
            return Math.ceil(((arm.l1 + arm.l2) / capabilities.heightUnits + hand) * referenceHeightCm);
          });
          const upperBoundCm = bounds.every(Number.isFinite) ? Math.max(...bounds) : null;
          const pointName = { fingertip: '指尖', wrist: '手腕', hand: '手' }[point];
          requirements.push({ kind: 'shoulder-reach', side, point, requiredCm: required, upperBoundCm });
          if (upperBoundCm !== null && required > upperBoundCm) {
            blocker('arm-reach-limit', '要求的肩到' + pointName + '距离为 ' + required + ' 厘米，超出当前角色单臂可及范围。');
          } else if (capabilities?.support?.metricShoulderReach !== true) {
            blocker('arm-reach-unverified', '目前无法验证肩到' + pointName + '达到 ' + required + ' 厘米，保持原姿势。', 'not_implemented');
          }
        }
      }
      if (/(?:纵叉|前后劈叉|竖叉)/.test(command) && /(?:贴|压|接触|落|着)地/.test(command)) {
        requirements.push({ kind: 'grounded-front-split' });
        if (capabilities?.support?.frontSplitGroundContact !== true) {
          blocker('front-split-ground-contact', '当前无法验证纵叉时前后两腿同时贴地。', 'not_implemented');
        }
      }
      const asksSingleLegBalance = /(?:单脚|单腿|一只脚|一条腿)[^，。；]{0,12}(?:站|支撑|承重)|站在(?:单脚|单腿|一只脚|一条腿)上/.test(command);
      if (asksSingleLegBalance && /(?:不扶|无扶|不借助|不靠)/.test(command)) {
        requirements.push({ kind: 'unsupported-single-leg-balance' });
        if (capabilities?.support?.singleLegBalance !== true) {
          blocker('single-leg-balance-unverified', '当前无法验证单脚站立时无需借助支撑仍能保持平衡。', 'not_implemented');
        }
      }
    }
    return { blockers, requirements };
  }

  function analyze(raw, { capabilities = null, sceneAnchors = [], referenceHeightCm = 165 } = {}) {
    const text = String(raw || '').normalize('NFKC');
    const commands = commandsOf(text);
    const locks = locksFor(commands);
    const range = rangeRequirements(commands, capabilities, referenceHeightCm);
    const blockers = conflicts(commands, locks).concat(range.blockers);
    const requirements = range.requirements.concat(lockedHandContacts(commands, locks));
    const available = new Set(sceneAnchors);
    const requested = sceneTargets.filter(anchor => commands.some(command => anchor.pattern.test(command)));
    for (const anchor of requested) requirements.push({ kind: 'scene-contact', anchor: anchor.id });
    const missing = requested.filter(anchor => !available.has(anchor.id));
    if (missing.length) blockers.push({
      code: 'missing-scene-anchor', status: 'not_implemented',
      message: '当前场景缺少可定位的' + missing.map(anchor => anchor.label).join('和') + '，无法验证接触位置。',
    });
    const releasedLocks = releasesFor(commands);
    return { policy: getPolicy(text), locks, releasedLocks, positionEdits: positionEditsFor(commands),
      releases: [...new Set(releasedLocks.map(lock=>lock.part))], blockers, requirements };
  }

  const api = { analyze };
  root.POSA_REQUEST_CONSTRAINTS = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
