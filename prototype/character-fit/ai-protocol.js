// Posa AI 协议层 —— 浏览器与 Node 服务端共用的唯一真源。
//
// 为什么单独一个文件：过去「模型名 / 超时 / 流式格式」写在三个地方
// （api-contract.js 客户端、serve.mjs 服务端、Android MainActivity.java），
// 三份各自漂移，导致 agent-runtime 设 max_tokens=16384 而 serve.mjs 又拒收 >8192。
// 现在所有跨端常量都从这里出，浏览器走 globalThis，Node 走 import 副作用。
//
// 约定：本文件不依赖 DOM、不依赖 Node API，浏览器和 Node 都能原样执行。
(() => {
  const PROTOCOL_VERSION = 'posa.ai-protocol/1';

  // ---- Provider 注册表 ------------------------------------------------------
  // style: 'chat'      → chat/completions（SSE: data: {choices:[{delta}]}）
  //        'responses' → /v1/responses（SSE: event: response.*）
  function chat(label, base, defaultModel, vision = false, jsonMode = false) {
    return {label, style:'chat', chatUrl:base+'/chat/completions', modelsUrl:base+'/models',
      stream:true, tools:true, thinking:false, vision, jsonMode, defaultModel, fallbackModels:[defaultModel], modelHints:{}};
  }
  const providers = {
    deepseek: {
      label: 'DeepSeek',
      style: 'chat',
      chatUrl: 'https://api.deepseek.com/chat/completions',
      modelsUrl: 'https://api.deepseek.com/models',
      stream: true,
      tools: true,
      thinking: true,
      vision: true,
      jsonMode: true,
      defaultModel: 'deepseek-flash',
      // 这里的清单**只是「发现接口不可用时」的兜底数据**，不是行为判断依据：
      // 选模型、看能力都走 /models 真实清单 + 能力表（pickModel / modelCapability）。
      fallbackModels: ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-reasoner', 'deepseek-chat'],
      modelHints: {
        'deepseek-flash': { vision: true, reasoning: true, note: '支持角色截图' },
        'deepseek-v4-pro': { vision: false, reasoning: true, note: '文字规划' },
        'deepseek-reasoner': { vision: false, reasoning: true, note: '推理模型' },
        'deepseek-chat': { vision: false, reasoning: false, note: '通用对话' },
      },
    },
    openai: chat('OpenAI', 'https://api.openai.com/v1', 'gpt-4.1-mini', true, true),
    anthropic: chat('Anthropic Claude · Compatibility', 'https://api.anthropic.com/v1', 'claude-sonnet-4-6', true),
    gemini: chat('Google Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-2.5-flash', true, true),
    xai: chat('xAI Grok', 'https://api.x.ai/v1', 'grok-4-1-fast-non-reasoning'),
    qwen: chat('Alibaba Qwen · Global', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 'qwen-plus', false, true),
    qwen_cn: chat('阿里云通义千问 · 中国', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus', false, true),
    kimi: chat('Moonshot Kimi', 'https://api.moonshot.cn/v1', 'kimi-k2.5'),
    minimax: chat('MiniMax', 'https://api.minimax.io/v1', 'MiniMax-M2.7'),
    minimax_cn: chat('MiniMax · 中国', 'https://api.minimaxi.com/v1', 'MiniMax-M2.7'),
    glm: chat('Zhipu GLM', 'https://open.bigmodel.cn/api/paas/v4', 'glm-4.7'),
    mistral: chat('Mistral', 'https://api.mistral.ai/v1', 'mistral-small-latest', false, true),
    groq: chat('Groq', 'https://api.groq.com/openai/v1', 'llama-3.3-70b-versatile', false, true),
    openrouter: chat('OpenRouter', 'https://openrouter.ai/api/v1', 'google/gemini-2.5-flash', false, true),
  };

  // ---- 分层超时 ------------------------------------------------------------
  // 旧实现只有两个硬编码：serve.mjs /api/pose 30s、/api/completion 90s，
  // 而且 30s 会把「深度思考」误判成超时。现在按阶段分层。
  const timeouts = {
    connect: 10_000,      // 建连
    firstByte: 45_000,    // 首包（含推理等待）
    streamIdle: 30_000,   // 流式空闲：两个事件之间的最大间隔
    reasoning: 180_000,   // 单次推理阶段上限
    pose: 180_000,        // /api/pose 单次非流式调用总预算
    toolRound: 120_000,   // 单轮工具调用上限
    total: 300_000,       // 单次请求总上限
  };

  const limits = {
    maxTokens: 16384,        // deepseek max_tokens 上限（agent-runtime high 档）
    maxOutputTokens: 4096,   // openai max_output_tokens 上限
    maxTools: 64,            // 本地工具注册表总量
    // 单次请求投放给上游的 function tools 数量上限。
    // 实测上游在 16–18 个以上直接 400（把描述压短后 20 个仍失败 → 是数量上限，不是体积），
    // 所以这里留足余量，并作为服务端与客户端共用的硬约束。
    // 2.0.3：12 → 15。客户端要默认投放「专项 + 核心 + 联网」三组工具，
    // 12 个装不下（核心 10 + 联网 2 + apply_motion = 13）；15 仍在 16 那道墙之下。
    // **服务端与客户端必须同步**：服务端超预算会直接 400 整个请求（客户端会看到
    // 「投放的工具数量 N 超过预算 M」而不是模型答复）。
    maxToolsPerRequest: 15,
    maxRounds: 5,
    maxToolCalls: 40,
  };

  const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/;
  function validModelId(id) {
    return typeof id === 'string' && MODEL_ID_PATTERN.test(id);
  }
  function providerOf(name) {
    const config = providers[name];
    if (!config) throw new Error('不支持的 API 服务商。');
    return config;
  }

  // ---- SSE 解析 ------------------------------------------------------------
  // 分片可能落在任意位置（半个 UTF-8 字符、半个 JSON、行中间），所以解析器
  // 必须是带缓冲的状态机，不能按 chunk 独立解析。
  function createSseParser() {
    let buffer = '';
    function parseBlock(raw) {
      if (!raw) return null;
      let event = null;
      const data = [];
      for (const line of raw.split('\n')) {
        if (!line || line.startsWith(':')) continue;      // 注释/心跳
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') event = value;
        else if (field === 'data') data.push(value);
      }
      if (!data.length && !event) return null;
      const payload = data.join('\n');
      if (payload === '[DONE]') return { event: event || 'done', data: '[DONE]', done: true };
      let json = null;
      if (payload && payload !== '[DONE]') {
        try { json = JSON.parse(payload); } catch { json = null; }
      }
      return { event: event || (json && json.type) || '', data: json, raw: payload };
    }
    return {
      push(chunk) {
        buffer += String(chunk).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const out = [];
        let index;
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const parsed = parseBlock(block);
          if (parsed) out.push(parsed);
        }
        return out;
      },
      flush() {
        const rest = buffer.trim();
        buffer = '';
        if (!rest) return [];
        const parsed = parseBlock(rest);
        return parsed ? [parsed] : [];
      },
    };
  }

  // ---- 统一事件 ------------------------------------------------------------
  // 两种上游协议的差异全部收敛在这里：上层只认 reasoning / text / tool_* / finish。
  function mapUsage(style, usage) {
    if (!usage) return null;
    if (style === 'responses') {
      return {
        prompt_tokens: usage.input_tokens || 0,
        completion_tokens: usage.output_tokens || 0,
        reasoning_tokens: usage.output_tokens_details && usage.output_tokens_details.reasoning_tokens || 0,
      };
    }
    return {
      prompt_tokens: usage.prompt_tokens || 0,
      completion_tokens: usage.completion_tokens || 0,
      reasoning_tokens: usage.completion_tokens_details && usage.completion_tokens_details.reasoning_tokens || 0,
      prompt_cache_hit_tokens: usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens,
      prompt_cache_miss_tokens: usage.prompt_cache_miss_tokens,
    };
  }

  function isContentBlocked(response) {
    return (Array.isArray(response?.choices) && response.choices.some(choice => choice?.finish_reason === 'content_filter' ||
      Boolean(choice?.message?.refusal) || Boolean(choice?.delta?.refusal))) ||
      response?.incomplete_details?.reason === 'content_filter' ||
      (Array.isArray(response?.output) && response.output.some(item =>
        Array.isArray(item?.content) && item.content.some(part => part?.type === 'refusal')));
  }

  function normalizeEvent(provider, parsed) {
    if (!parsed) return null;
    if (parsed.done) return { type: 'done' };
    const data = parsed.data;
    if (!data || typeof data !== 'object') return null;
    if (isContentBlocked(data) || isContentBlocked(data.response) ||
        /^response\.refusal\.(?:delta|done)$/.test(parsed.event || data.type || '')) {
      return { type: 'content_blocked' };
    }
    if (data.error) {
      const message = typeof data.error === 'string' ? data.error
        : (data.error && data.error.message) || '上游返回错误。';
      return { type: 'error', error: message };
    }
    const config = providerOf(provider);
    if (config.style === 'chat') {
      const choice = data.choices && data.choices[0];
      if (!choice) {
        if (data.usage) return { type: 'usage', usage: mapUsage('chat', data.usage) };
        return null;
      }
      const delta = choice.delta || {};
      const reasoning = delta.reasoning_content || delta.reasoning;
      if (typeof reasoning === 'string' && reasoning) return { type: 'reasoning', text: reasoning };
      if (typeof delta.content === 'string' && delta.content) return { type: 'text', text: delta.content };
      if (Array.isArray(delta.tool_calls) && delta.tool_calls.length) {
        return { type: 'tool_delta', toolCalls: delta.tool_calls.map(call => ({
          index: Number.isFinite(call.index) ? call.index : 0,
          id: call.id || '',
          name: (call.function && call.function.name) || '',
          delta: (call.function && call.function.arguments) || '',
        })) };
      }
      if (choice.finish_reason) {
        return { type: 'finish', reason: choice.finish_reason, usage: data.usage ? mapUsage('chat', data.usage) : null };
      }
      if (data.usage) return { type: 'usage', usage: mapUsage('chat', data.usage) };
      return null;
    }
    // responses 风格
    const type = parsed.event || data.type || '';
    if (type === 'response.output_text.delta') return { type: 'text', text: data.delta || '' };
    if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
      return { type: 'reasoning', text: data.delta || '' };
    }
    if (type === 'response.output_item.added') {
      const item = data.item || {};
      if (item.type !== 'function_call') return null;
      return { type: 'tool_start', id: item.call_id || item.id || '', name: item.name || '', index: data.output_index || 0 };
    }
    if (type === 'response.function_call_arguments.delta') {
      return { type: 'tool_delta', toolCalls: [{ index: data.output_index || 0, id: '', name: '', delta: data.delta || '' }] };
    }
    if (type === 'response.function_call_arguments.done') {
      return { type: 'tool_done', index: data.output_index || 0, arguments: data.arguments || '' };
    }
    if (type === 'response.completed') {
      return {
        type: 'finish',
        reason: 'stop',
        model: data.response && data.response.model,
        usage: data.response && data.response.usage ? mapUsage('responses', data.response.usage) : null,
      };
    }
    if (type === 'response.incomplete') return { type: 'finish', reason: 'length' };
    if (type === 'response.failed' || type === 'error') {
      const error = data.response && data.response.error;
      return { type: 'error', error: (error && error.message) || data.message || '上游返回错误。' };
    }
    if (type === 'response.output_text.done') return null;
    return null;
  }

  // ---- 累加器：把事件流还原成「和一次性返回一样的结果」 --------------------
  function createAccumulator(provider) {
    const content = [];
    const reasoning = [];
    const tools = new Map();          // index → {id,name,args}
    let finishReason = 'stop';
    let usage = null;
    let model = '';
    function slot(index) {
      const key = String(index);
      if (!tools.has(key)) tools.set(key, { id: '', name: '', args: '' });
      return tools.get(key);
    }
    return {
      provider,
      push(event) {
        if (!event) return;
        switch (event.type) {
          case 'text': content.push(event.text); return;
          case 'reasoning': reasoning.push(event.text); return;
          case 'tool_start': {
            const item = slot(event.index);
            item.id = event.id || item.id;
            item.name = event.name || item.name;
            return;
          }
          case 'tool_delta': {
            for (const call of event.toolCalls || []) {
              const item = slot(call.index);
              if (call.id) item.id = call.id;
              if (call.name) item.name = call.name;
              if (call.delta) item.args += call.delta;
            }
            return;
          }
          case 'tool_done': {
            const item = slot(event.index);
            if (event.arguments) item.args = event.arguments;
            return;
          }
          case 'finish': {
            if (event.reason) finishReason = event.reason;
            if (event.usage) usage = event.usage;
            if (event.model) model = event.model;
            return;
          }
          case 'usage': if (event.usage) usage = event.usage; return;
          default: return;
        }
      },
      result() {
        const toolCalls = [...tools.entries()]
          .sort((a, b) => Number(a[0]) - Number(b[0]))
          .map(([, item]) => ({ id: item.id, name: item.name, arguments: item.args }))
          .filter(call => call.name);
        return {
          __normalized: true,
          provider,
          model: model || '',
          content: content.join(''),
          reasoning: reasoning.join(''),
          reasoningChars: reasoning.join('').length,
          toolCalls,
          finishReason,
          usage: usage || { prompt_tokens: 0, completion_tokens: 0, reasoning_tokens: 0 },
        };
      },
    };
  }

  // 归一化结果 → 一次性响应形状。上层（agent-runtime / POSA_API.response）
  // 只认这两种形状，所以流式与非流式在下游完全等价。
  function toChatCompletions(norm) {
    const message = { role: 'assistant', content: norm.content || '' };
    if (norm.reasoning) message.reasoning_content = norm.reasoning;
    if (norm.toolCalls && norm.toolCalls.length) {
      // 与非流式响应的形状保持一致：tool_calls 里不带 index（index 只属于流式分片）。
      message.tool_calls = norm.toolCalls.map((call, index) => ({
        id: call.id || 'call_' + index,
        type: 'function',
        function: { name: call.name, arguments: call.arguments || '{}' },
      }));
    }
    return {
      id: 'posa-stream',
      model: norm.model || '',
      choices: [{ index: 0, message, finish_reason: norm.finishReason || 'stop' }],
      usage: {
        prompt_tokens: norm.usage ? norm.usage.prompt_tokens || 0 : 0,
        completion_tokens: norm.usage ? norm.usage.completion_tokens || 0 : 0,
        prompt_cache_hit_tokens: norm.usage?.prompt_cache_hit_tokens,
        prompt_cache_miss_tokens: norm.usage?.prompt_cache_miss_tokens,
        completion_tokens_details: { reasoning_tokens: norm.usage ? norm.usage.reasoning_tokens || 0 : 0 },
      },
    };
  }

  function toResponses(norm) {
    const output = [];
    if (norm.content) {
      output.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: norm.content }] });
    }
    for (const call of norm.toolCalls || []) {
      output.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: call.arguments || '{}' });
    }
    return {
      id: 'posa-stream',
      model: norm.model || '',
      output,
      usage: {
        input_tokens: norm.usage ? norm.usage.prompt_tokens || 0 : 0,
        output_tokens: norm.usage ? norm.usage.completion_tokens || 0 : 0,
        output_tokens_details: { reasoning_tokens: norm.usage ? norm.usage.reasoning_tokens || 0 : 0 },
      },
    };
  }

  function toProviderShape(provider, norm) {
    return providerOf(provider).style === 'responses' ? toResponses(norm) : toChatCompletions(norm);
  }

  // ---- 模型发现 ------------------------------------------------------------
  // 上游 /models 返回 {data:[{id,...}]}。这里只做归一化与去重，
  // 具体「是否允许这个模型」由调用方结合 key 权限判断。
  function normalizeModelList(provider, payload) {
    const rows = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.data) ? payload.data : []);
    const seen = new Set();
    const models = [];
    for (const row of rows) {
      const id = typeof row === 'string' ? row : (row && (row.id || row.name));
      if (!validModelId(id)) continue;
      const key = String(id);
      if (seen.has(key)) continue;
      seen.add(key);
      const config=providerOf(provider);
      const hint=(config.modelHints||{})[key]||{};
      const modalities=typeof row==='object'&&row?.architecture?.input_modalities;
      const vision=Array.isArray(modalities)?modalities.includes('image')
        : key===config.defaultModel?config.vision:null;
      models.push({
        id: key,
        label: key,
        vision: hint.vision ?? vision,
        reasoning: hint.reasoning !== undefined ? hint.reasoning : !!providerOf(provider).thinking,
        note: hint.note || '',
      });
    }
    models.sort((a, b) => a.id.localeCompare(b.id));
    return models;
  }

  // 发现失败时退回 fallback 清单；fallback 永远排在发现结果之后（除非 id 相同）。
  function mergeCatalog(provider, discovered) {
    const config = providerOf(provider);
    const merged = [];
    const seen = new Set();
    for (const model of discovered || []) {
      if (!model || !validModelId(model.id) || seen.has(model.id)) continue;
      seen.add(model.id);
      merged.push(model);
    }
    for (const id of config.fallbackModels || []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const hint = (config.modelHints || {})[id] || {};
      merged.push({
        id,
        label: id,
        vision: hint.vision !== undefined ? hint.vision : !!config.vision,
        reasoning: hint.reasoning !== undefined ? hint.reasoning : !!config.thinking,
        note: hint.note || '（发现接口不可用时的兜底项）',
      });
    }
    return merged;
  }

  // 选模型：**只用 /api/models 的真实清单 + 能力表**决定。
  // 兜底清单（fallbackModels）只在发现接口不可用时用，而且它也带能力标注。
  // 任何地方都不要再写「模型名 == 某个字面量」来判断能力 —— 真机上模型 id 会不一样。
  function pickModel(provider, discovered, options={}) {
    const config = providerOf(provider);
    const list = mergeCatalog(provider, discovered);
    const wantVision = options.preferVision !== false;
    const picked = (wantVision ? list.find(m => m.vision !== false) : null)
      || list.find(m => m.vision === false)
      || list[0];
    return picked ? picked.id : (config.defaultModel || (config.fallbackModels || [])[0] || '');
  }
  // 某个模型能不能看图：查目录 → 查能力表 → 查不到就说「不知道」。
  function modelCapability(provider, id, discovered) {
    const list = mergeCatalog(provider, discovered);
    const hit = list.find(m => m && m.id === id);
    if (hit) return { vision: hit.vision ?? null, reasoning: hit.reasoning !== false, known: typeof hit.vision==='boolean', note: hit.note || '' };
    const hint = (providerOf(provider).modelHints || {})[id];
    if (hint) return { vision: hint.vision !== false, reasoning: hint.reasoning !== false, known: true, note: hint.note || '' };
    return { vision: null, reasoning: null, known: false, note: '' };
  }
  const modelErrorLabels = Object.freeze({
    modelAuth: '服务商拒绝了 API Key，请在「模型与服务」中检查或更换。',
    modelBilling: '服务商要求付费或余额不足，请检查服务商账户。',
    modelPermission: '服务商未授权这个请求，请检查 Key 和所选模型的权限。',
    modelRateLimit: '模型服务请求过多，请稍后重试。',
    modelHttp: '模型服务请求失败（HTTP {status}），请稍后重试。',
    modelTimeout: '模型服务响应超时，请稍后重试。',
    modelConnection: '无法连接模型服务或读取响应，请稍后重试。',
    modelContentBlocked: '模型服务拦截了这次回复。请换一种方式描述你想拍的姿势。',
  });
  function upstreamErrorKey(status) {
    switch (status) {
      case 401: return 'modelAuth';
      case 402: return 'modelBilling';
      case 403: return 'modelPermission';
      case 429: return 'modelRateLimit';
      default: return 'modelHttp';
    }
  }
  const upstreamError = status => modelErrorLabels[upstreamErrorKey(status)].replace('{status}', String(status));
  function contentBlockedError() {
    const key = 'modelContentBlocked';
    const label = globalThis.POSA_I18N?.t(key);
    return Object.assign(Error(label && label !== key ? label : modelErrorLabels[key]), { modelErrorKey: key });
  }
  globalThis.POSA_AI_PROTOCOL = {
    PROTOCOL_VERSION,
    providers,
    timeouts,
    limits,
    validModelId,
    providerOf,
    modelErrorLabels,
    isContentBlocked,
    contentBlockedError,
    upstreamErrorKey,
    upstreamError,
    createSseParser,
    normalizeEvent,
    createAccumulator,
    toChatCompletions,
    toResponses,
    toProviderShape,
    normalizeModelList,
    mergeCatalog,
    pickModel,
    modelCapability,
  };
})();
