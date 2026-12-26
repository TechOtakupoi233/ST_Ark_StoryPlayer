import { describe, expect, it } from 'vitest';
import {
  createStApiBridgeFetch,
  deriveStApiPreset,
  listStApiPresetOptions,
  resolveStApiPreset,
  ST_BRIDGE_API_BASE,
  ST_BRIDGE_API_KEY,
  ST_MAIN_API_PRESET_ID,
} from '../../src/adapters/st-api-preset';
import { normalizeExtensionSettings } from '../../src/adapters/st-host';

interface FakeCtx {
  mainApi?: string;
  chatCompletionSettings?: Record<string, unknown>;
  extensionSettings?: Record<string, unknown>;
  getRequestHeaders?: () => Record<string, string>;
  substituteParams?: (content: string) => string;
}

function fakeWindow(ctx: FakeCtx): Window {
  const win = {
    SillyTavern: { getContext: () => ctx },
    location: { href: 'http://127.0.0.1:28080/' },
  };
  return win as unknown as Window;
}

const CUSTOM_SETTINGS = {
  chat_completion_source: 'custom',
  custom_url: 'https://api.example.com/v1/',
  custom_model: 'example-model',
  custom_include_headers: 'X-Test: {{user}}',
  custom_include_body: '',
  custom_exclude_body: '',
  reverse_proxy: '',
  proxy_password: '',
};

const PROFILE_CUSTOM = {
  id: 'profile-custom-1',
  name: '主力自定义预设',
  mode: 'cc',
  api: 'custom',
  'api-url': 'https://example.com/v1/',
  model: 'deepseek-v4',
  'secret-id': 'secret-1',
  proxy: 'None',
};

function ctxWithProfiles(
  profiles: Array<Record<string, unknown>>,
  chatCompletionSettings: Record<string, unknown> = CUSTOM_SETTINGS,
  selectedProfile = '',
): FakeCtx {
  return {
    mainApi: 'openai',
    chatCompletionSettings,
    extensionSettings: { connectionManager: { selectedProfile, profiles } },
  };
}

const MANAGED_CUSTOM_SNAPSHOT = {
  version: 1,
  provider: { id: 'ext.example:managed', label: '托管供应商' },
  models: { mode: 'manual', suggestions: [] },
  settings: {
    custom_url: 'https://api.example.com/v1/',
    custom_model: 'managed-model',
    custom_include_headers: 'X-Test: {{user}}',
    custom_include_body: 'temperature: 0.3',
    custom_exclude_body: '- frequency_penalty',
    custom_prompt_post_processing: 'merge_tools',
  },
  auth: { mode: 'header', name: 'x-api-key', required: true },
  credential: {
    mode: 'reference',
    key: 'api_key_openai',
    id: 'secret-9',
    endpoint: 'https://api.example.com/v1',
  },
};

describe('deriveStApiPreset（主 API 预设推导）', () => {
  it('主 API（custom 源）：复用自定义地址与模型，去掉尾部斜杠', () => {
    const info = deriveStApiPreset('openai', CUSTOM_SETTINGS);
    expect(info.issue).toBeNull();
    expect(info.available).toBe(true);
    expect(info.kind).toBe('main');
    expect(info.presetId).toBe(ST_MAIN_API_PRESET_ID);
    expect(info.bridgeSupported).toBe(true);
    expect(info.source).toBe('custom');
    expect(info.sourceLabel).toBe('自定义 OpenAI 兼容接口');
    expect(info.endpoint).toBe('https://api.example.com/v1');
    expect(info.customUrl).toBe('https://api.example.com/v1');
    expect(info.model).toBe('example-model');
  });

  it('deepseek 源：读取对应模型字段，并在启用酒馆反代时展示反代地址', () => {
    const info = deriveStApiPreset('openai', {
      chat_completion_source: 'deepseek',
      deepseek_model: 'deepseek-chat',
      reverse_proxy: 'https://proxy.example.com/v1/',
      proxy_password: 'secret',
    });
    expect(info.issue).toBeNull();
    expect(info.model).toBe('deepseek-chat');
    expect(info.endpoint).toBe('https://proxy.example.com/v1');
    expect(info.transport).toContain('反向代理');
  });

  it('非 OpenAI 兼容源（claude / gemini）给出明确不可用原因', () => {
    const claude = deriveStApiPreset('openai', {
      chat_completion_source: 'claude',
      claude_model: 'claude-sonnet-5',
    });
    expect(claude.bridgeSupported).toBe(false);
    expect(claude.issue).toContain('不是 OpenAI 兼容协议');

    const gemini = deriveStApiPreset('openai', { chat_completion_source: 'makersuite' });
    expect(gemini.bridgeSupported).toBe(false);
    expect(gemini.issue).toContain('不是 OpenAI 兼容协议');
  });

  it('主 API 不是聊天补全时拒绝复用', () => {
    const info = deriveStApiPreset('textgenerationwebui', CUSTOM_SETTINGS);
    expect(info.issue).toContain('聊天补全');
  });

  it('主 API 自定义地址非法或模型为空时给出对应原因', () => {
    const badUrl = deriveStApiPreset('openai', {
      chat_completion_source: 'custom',
      custom_url: 'localhost:11434/v1',
      custom_model: 'm',
    });
    expect(badUrl.issue).toContain('地址为空或格式不正确');

    const noModel = deriveStApiPreset('openai', {
      chat_completion_source: 'custom',
      custom_url: 'https://api.example.com/v1',
      custom_model: '',
    });
    expect(noModel.issue).toContain('尚未选择模型');
  });

  it('Workers AI 缺 Account ID 时主 API 与连接预设均标记异常', () => {
    const main = deriveStApiPreset('openai', {
      chat_completion_source: 'workers_ai',
      workers_ai_model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      workers_ai_account_id: '   ',
    });
    expect(main.issue).toContain('Account ID');

    const win = fakeWindow(
      ctxWithProfiles([
        {
          id: 'p-wai',
          name: 'Workers 预设',
          mode: 'cc',
          api: 'workers_ai',
          model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
        },
      ]),
    );
    const profile = resolveStApiPreset(win, 'p-wai');
    expect(profile.issue).toContain('Account ID');
  });

  it('宿主未提供 mainApi 时标记异常而不是默认 openai', () => {
    const win = fakeWindow({ chatCompletionSettings: CUSTOM_SETTINGS });
    const info = resolveStApiPreset(win);
    expect(info.issue).toContain('无法判定');
    expect(info.bridgeSupported).toBe(false);
  });

  it('无酒馆宿主上下文时返回 available=false', () => {
    const info = resolveStApiPreset(null);
    expect(info.available).toBe(false);
    expect(info.issue).toContain('未检测到 SillyTavern 宿主上下文');
  });
});

describe('listStApiPresetOptions / resolveStApiPreset（主 API + 已保存预设选择）', () => {
  it('主 API 在首位，其后列出所有连接配置，并只通过 issue 表达配置是否正常', () => {
    const win = fakeWindow(
      ctxWithProfiles([
        PROFILE_CUSTOM,
        {
          id: 'profile-tc',
          name: '文本补全预设',
          mode: 'tc',
          api: 'openai',
        },
        {
          id: 'profile-claude',
          name: 'Claude 预设',
          mode: 'cc',
          api: 'claude',
          model: 'claude-sonnet-5',
        },
        {
          id: 'profile-no-model',
          name: '缺模型预设',
          mode: 'cc',
          api: 'deepseek',
          'api-url': '',
        },
      ]),
    );
    const options = listStApiPresetOptions(win);
    expect(options.map((o) => o.id)).toEqual([
      'main',
      'profile-custom-1',
      'profile-tc',
      'profile-claude',
      'profile-no-model',
    ]);
    expect(options[0]?.name).toBe('酒馆主API');
    expect(options[0]?.info.issue).toBeNull();
    expect(options[1]?.name).toBe('主力自定义预设');
    expect(options[1]?.info.issue).toBeNull();
    expect(options[1]?.info.kind).toBe('profile');
    expect(options[1]?.info.model).toBe('deepseek-v4');
    expect(options[1]?.info.customUrl).toBe('https://example.com/v1');
    expect(options[2]?.info.issue).toContain('不是聊天补全');
    expect(options[3]?.info.issue).toContain('不是 OpenAI 兼容协议');
    expect(options[4]?.info.issue).toContain('没有记录模型名称');
  });

  it('连接配置 api 字段按酒馆别名映射（oai→openai，google→makersuite）', () => {
    const win = fakeWindow(
      ctxWithProfiles([
        { id: 'p-oai', name: 'OpenAI 预设', mode: 'cc', api: 'oai', model: 'gpt-4.1' },
        { id: 'p-google', name: 'Google 预设', mode: 'cc', api: 'google', model: 'gemini-2.5' },
      ]),
    );
    const openai = resolveStApiPreset(win, 'p-oai');
    expect(openai.source).toBe('openai');
    expect(openai.issue).toBeNull();
    const google = resolveStApiPreset(win, 'p-google');
    expect(google.source).toBe('makersuite');
    expect(google.issue).toContain('不是 OpenAI 兼容协议');
  });

  it('选中的预设 ID 不存在时给出“已不存在”原因', () => {
    const win = fakeWindow(ctxWithProfiles([PROFILE_CUSTOM]));
    const info = resolveStApiPreset(win, 'profile-deleted');
    expect(info.kind).toBe('missing');
    expect(info.bridgeSupported).toBe(false);
    expect(info.issue).toContain('已不存在');
  });
});

describe('createStApiBridgeFetch（酒馆服务端代发桥）', () => {
  it('主 API：命中占位 Base 时改发酒馆 generate 路由，注入主 API 模型/源并保留导演请求参数', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fallbackFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response('{"choices":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const bridge = createStApiBridgeFetch({
      win: fakeWindow({
        mainApi: 'openai',
        chatCompletionSettings: CUSTOM_SETTINGS,
        getRequestHeaders: () => ({
          'Content-Type': 'application/json',
          'X-CSRF-Token': 'csrf-token',
        }),
        substituteParams: (content) => content.replace('{{user}}', '博士'),
      }),
      fallbackFetch,
    });

    const response = await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ST_BRIDGE_API_KEY}` },
      body: JSON.stringify({
        model: 'plugin-placeholder',
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
        stream_options: { include_usage: true },
        temperature: 0.2,
        tools: [{ type: 'function', function: { name: 'demo', parameters: {} } }],
        tool_choice: 'auto',
      }),
    });

    expect(response.ok).toBe(true);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe('/api/backends/chat-completions/generate');
    expect(call?.init?.method).toBe('POST');
    const forwarded = JSON.parse(String(call?.init?.body)) as Record<string, unknown>;
    expect(forwarded.chat_completion_source).toBe('custom');
    expect(forwarded.custom_url).toBe('https://api.example.com/v1');
    expect(forwarded.model).toBe('example-model');
    expect(forwarded.stream).toBe(true);
    expect(forwarded.stream_options).toBeUndefined();
    expect(forwarded.temperature).toBe(0.2);
    expect(forwarded.tool_choice).toBe('auto');
    expect(forwarded.tools).toHaveLength(1);
    expect(forwarded.messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(forwarded.custom_include_headers).toBe('X-Test: 博士');
    expect(forwarded.custom_auth).toBeUndefined();
    const headers = call?.init?.headers as Record<string, string>;
    expect(headers['X-CSRF-Token']).toBe('csrf-token');
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('指定连接配置预设：按预设内的 API 源/地址/模型/密钥 id 代发，不夹带主 API 的附加头', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fallbackFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response('{"choices":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const bridge = createStApiBridgeFetch({
      win: fakeWindow(ctxWithProfiles([PROFILE_CUSTOM])),
      presetId: 'profile-custom-1',
      fallbackFetch,
    });

    await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({
        model: 'placeholder',
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
        tools: [{ type: 'function', function: { name: 'demo', parameters: {} } }],
      }),
    });

    expect(calls).toHaveLength(1);
    const forwarded = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(forwarded.chat_completion_source).toBe('custom');
    expect(forwarded.custom_url).toBe('https://example.com/v1');
    expect(forwarded.model).toBe('deepseek-v4');
    expect(forwarded.secret_id).toBe('secret-1');
    expect(forwarded.stream).toBe(true);
    expect(forwarded.tools).toHaveLength(1);
    expect(forwarded.custom_include_headers).toBeUndefined();
  });

  it('连接配置绑定代理预设且为当前激活连接时，用已应用的 reverse_proxy 代发（真实宿主无 oai.proxies）', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fallbackFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: String(init?.body ?? '') });
      return new Response('{"choices":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const activeProxySettings = {
      ...CUSTOM_SETTINGS,
      reverse_proxy: 'https://proxy.example.com/v1/',
      proxy_password: 'pw',
    };
    const win = fakeWindow(
      ctxWithProfiles(
        [
          {
            id: 'p-proxy',
            name: '带代理预设',
            mode: 'cc',
            api: 'openai',
            model: 'gpt-4.1',
            proxy: '公司代理',
          },
        ],
        activeProxySettings,
        'p-proxy',
      ),
    );
    expect(resolveStApiPreset(win, 'p-proxy').issue).toBeNull();
    const bridge = createStApiBridgeFetch({
      win,
      presetId: 'p-proxy',
      fallbackFetch,
    });

    await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ messages: [], stream: false }),
    });

    expect(calls.map((c) => c.url)).toEqual(['/api/backends/chat-completions/generate']);
    const forwarded = JSON.parse(calls[0]?.body ?? '{}') as Record<string, unknown>;
    expect(forwarded.chat_completion_source).toBe('openai');
    expect(forwarded.reverse_proxy).toBe('https://proxy.example.com/v1');
    expect(forwarded.proxy_password).toBe('pw');
  });

  it('真实宿主无 oai.proxies：非激活连接绑定代理预设时解析期即标记异常（红灯），请求期不发起', async () => {
    let called = false;
    const fallbackFetch = (async () => {
      called = true;
      return new Response('{"choices":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const win = fakeWindow(
      ctxWithProfiles(
        [
          {
            id: 'p-inactive-proxy',
            name: '未激活代理预设',
            mode: 'cc',
            api: 'openai',
            model: 'gpt-4.1',
            proxy: '公司代理',
          },
        ],
        CUSTOM_SETTINGS,
        '',
      ),
    );
    const info = resolveStApiPreset(win, 'p-inactive-proxy');
    expect(info.issue).toContain('当前未激活');
    expect(info.issue).toContain('公司代理');
    const bridge = createStApiBridgeFetch({
      win,
      presetId: 'p-inactive-proxy',
      fallbackFetch,
    });
    await expect(
      bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ messages: [] }),
      }),
    ).rejects.toThrow('当前未激活');
    expect(called).toBe(false);
  });

  it('激活连接绑定的代理预设地址为空或非法时解析期即标记异常，不静默直连', async () => {
    let called = false;
    const fallbackFetch = (async () => {
      called = true;
      return new Response('{"choices":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const win = fakeWindow(
      ctxWithProfiles(
        [
          {
            id: 'p-bad-proxy',
            name: '坏代理预设',
            mode: 'cc',
            api: 'openai',
            model: 'gpt-4.1',
            proxy: '坏代理',
          },
        ],
        { ...CUSTOM_SETTINGS, reverse_proxy: 'not-a-url', proxy_password: '' },
        'p-bad-proxy',
      ),
    );
    const info = resolveStApiPreset(win, 'p-bad-proxy');
    expect(info.issue).toContain('地址为空或格式不正确');
    const bridge = createStApiBridgeFetch({
      win,
      presetId: 'p-bad-proxy',
      fallbackFetch,
    });
    await expect(
      bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ messages: [] }),
      }),
    ).rejects.toThrow('地址为空或格式不正确');
    expect(called).toBe(false);
  });

  it('流式响应缺少 Content-Type 时补回 text/event-stream，保留原始 SSE 流', async () => {
    const sseText = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n';
    const fallbackFetch = (async () => new Response(sseText, { status: 200 })) as typeof fetch;
    const bridge = createStApiBridgeFetch({
      win: fakeWindow({ mainApi: 'openai', chatCompletionSettings: CUSTOM_SETTINGS }),
      fallbackFetch,
    });
    const response = await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ messages: [], stream: true }),
    });
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(await response.text()).toBe(sseText);
  });

  it('非桥接 URL 原样回落，不影响 PRTS 检索等其他 fetch', async () => {
    const calls: string[] = [];
    const fallbackFetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    const bridge = createStApiBridgeFetch({
      win: fakeWindow({ mainApi: 'openai', chatCompletionSettings: CUSTOM_SETTINGS }),
      fallbackFetch,
    });
    await bridge('https://prts.wiki/w/api.php?action=query', { method: 'GET' });
    expect(calls).toEqual(['https://prts.wiki/w/api.php?action=query']);
  });

  it('所选预设不可用时抛出明确原因，而不是发出请求', async () => {
    let called = false;
    const fallbackFetch = (async () => {
      called = true;
      return new Response('', { status: 200 });
    }) as typeof fetch;
    const bridge = createStApiBridgeFetch({
      win: fakeWindow({
        mainApi: 'openai',
        chatCompletionSettings: { chat_completion_source: 'claude', claude_model: 'x' },
      }),
      fallbackFetch,
    });
    await expect(
      bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ messages: [] }),
      }),
    ).rejects.toThrow('不是 OpenAI 兼容协议');
    expect(called).toBe(false);
  });

  it('酒馆返回 {error:true} 时转换为可读错误信息', async () => {
    const fallbackFetch = (async () =>
      new Response('{"error":true}', {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    const bridge = createStApiBridgeFetch({
      win: fakeWindow({ mainApi: 'openai', chatCompletionSettings: CUSTOM_SETTINGS }),
      fallbackFetch,
    });
    const response = await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ messages: [] }),
    });
    expect(response.ok).toBe(false);
    const json = (await response.json()) as { error?: { message?: string } };
    expect(json.error?.message).toContain('酒馆 API 预设拒绝了本次请求');
  });

  it('主 API 透传 zai / siliconflow / minimax 端点变体与 Workers AI Account ID', async () => {
    const cases = [
      {
        settings: {
          chat_completion_source: 'zai',
          zai_model: 'glm-4.6',
          zai_endpoint: 'https://api.z.ai/api/coding/paas/v4',
        },
        field: 'zai_endpoint',
        value: 'https://api.z.ai/api/coding/paas/v4',
      },
      {
        settings: {
          chat_completion_source: 'siliconflow',
          siliconflow_model: 'Qwen/Qwen3-32B',
          siliconflow_endpoint: 'https://api.siliconflow.cn/v1',
        },
        field: 'siliconflow_endpoint',
        value: 'https://api.siliconflow.cn/v1',
      },
      {
        settings: {
          chat_completion_source: 'minimax',
          minimax_model: 'MiniMax-M2',
          minimax_endpoint: 'https://api.minimaxi.com/v1',
        },
        field: 'minimax_endpoint',
        value: 'https://api.minimaxi.com/v1',
      },
      {
        settings: {
          chat_completion_source: 'workers_ai',
          workers_ai_model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
          workers_ai_account_id: 'acc-123',
        },
        field: 'workers_ai_account_id',
        value: 'acc-123',
      },
    ] as const;

    for (const item of cases) {
      let forwarded: Record<string, unknown> = {};
      const fallbackFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        forwarded = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response('{"choices":[]}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch;
      const bridge = createStApiBridgeFetch({
        win: fakeWindow({
          mainApi: 'openai',
          chatCompletionSettings: { ...item.settings },
        }),
        fallbackFetch,
      });
      await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ messages: [] }),
      });
      expect(forwarded[item.field]).toBe(item.value);
    }
  });

  it('连接配置所属 API 源不支持代理时不读取代理预设，也不透传 reverse_proxy', async () => {
    const calls: string[] = [];
    let forwarded: Record<string, unknown> = {};
    const fallbackFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(input));
      forwarded = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response('{"choices":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const bridge = createStApiBridgeFetch({
      win: fakeWindow(
        ctxWithProfiles([
          {
            id: 'p-openrouter',
            name: 'OpenRouter 预设',
            mode: 'cc',
            api: 'openrouter',
            model: 'openai/gpt-4o',
            proxy: '公司代理',
          },
        ]),
      ),
      presetId: 'p-openrouter',
      fallbackFetch,
    });

    await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ messages: [] }),
    });

    expect(calls).toEqual(['/api/backends/chat-completions/generate']);
    expect(forwarded.chat_completion_source).toBe('openrouter');
    expect(forwarded.reverse_proxy).toBeUndefined();
    expect(forwarded.proxy_password).toBeUndefined();
  });

  it('同一桥接实例快照预设配置：中途修改预设不改变当前楼层后续请求', async () => {
    const profiles = [{ ...PROFILE_CUSTOM }];
    const win = fakeWindow(ctxWithProfiles(profiles));
    const bodies: Array<Record<string, unknown>> = [];
    const fallbackFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response('{"choices":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const bridge = createStApiBridgeFetch({
      win,
      presetId: 'profile-custom-1',
      fallbackFetch,
    });
    const call = (): Promise<Response> =>
      bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ messages: [] }),
      });

    await call();
    profiles.splice(0, profiles.length, { ...PROFILE_CUSTOM, model: 'changed-model' });
    await call();

    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.model).toBe('deepseek-v4');
    expect(bodies[1]?.model).toBe('deepseek-v4');
    expect(bodies[1]?.chat_completion_source).toBe('custom');
    expect(bodies[1]?.custom_url).toBe('https://example.com/v1');
  });

  it('流式请求返回显式 application/json 时保留 JSON 头，不误判为 SSE', async () => {
    const jsonBody = '{"choices":[{"message":{"role":"assistant","content":"{}"}}]}';
    const fallbackFetch = (async () =>
      new Response(jsonBody, {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      })) as typeof fetch;
    const bridge = createStApiBridgeFetch({
      win: fakeWindow({ mainApi: 'openai', chatCompletionSettings: CUSTOM_SETTINGS }),
      fallbackFetch,
    });
    const response = await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ messages: [], stream: true }),
    });
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.text()).toBe(jsonBody);
  });

  it('默认使用宿主窗口 fetch 与相对路径代发（iframe 下保留酒馆同源凭据）', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fakeDoc = { body: {} } as unknown as Document;
    const hostWin = {
      document: fakeDoc,
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        return new Response('{"choices":[]}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    } as unknown as Window;
    const iframeWin = {
      location: { href: 'about:srcdoc' },
      parent: hostWin,
      document: fakeDoc,
      SillyTavern: {
        getContext: () => ({
          mainApi: 'openai',
          chatCompletionSettings: CUSTOM_SETTINGS,
          getRequestHeaders: () => ({ 'X-CSRF-Token': 'csrf-token' }),
        }),
      },
    } as unknown as Window;
    const bridge = createStApiBridgeFetch({ win: iframeWin });
    const response = await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ messages: [] }),
    });
    expect(response.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/backends/chat-completions/generate');
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers['X-CSRF-Token']).toBe('csrf-token');
  });

  it('酒馆返回 {error:true, message} 时保留原始 message', async () => {
    const fallbackFetch = (async () =>
      new Response('{"error":true,"message":"Invalid API key"}', {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    const bridge = createStApiBridgeFetch({
      win: fakeWindow({ mainApi: 'openai', chatCompletionSettings: CUSTOM_SETTINGS }),
      fallbackFetch,
    });
    const response = await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ messages: [] }),
    });
    const json = (await response.json()) as { error?: { message?: string } };
    expect(json.error?.message).toContain('Invalid API key');
  });

  it('主 API custom 托管鉴权：按 custom_provider_state.active 下发 custom_auth 信封', async () => {
    let forwarded: Record<string, unknown> = {};
    const fallbackFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      forwarded = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response('{"choices":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const win = fakeWindow({
      mainApi: 'openai',
      chatCompletionSettings: {
        chat_completion_source: 'custom',
        custom_url: 'https://api.example.com/v1/',
        custom_model: 'example-model',
        custom_prompt_post_processing: 'merge_tools',
        custom_provider_state: {
          version: 1,
          active: {
            provider: { id: 'ext.example:managed', label: '托管供应商' },
            models: { mode: 'manual', suggestions: [] },
            auth: { mode: 'bearer', required: true },
            credential: {
              mode: 'reference',
              key: 'api_key_openai',
              id: 'secret-main',
              endpoint: 'https://api.example.com/v1',
            },
          },
          manual: null,
          drafts: {},
        },
      },
    });
    const bridge = createStApiBridgeFetch({ win, fallbackFetch });
    await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ messages: [] }),
    });
    expect(forwarded.custom_url).toBe('https://api.example.com/v1');
    expect(forwarded.custom_prompt_post_processing).toBe('merge_tools');
    expect(forwarded.custom_auth).toEqual({
      version: 1,
      auth: { mode: 'bearer', required: true },
      credential: {
        mode: 'reference',
        key: 'api_key_openai',
        id: 'secret-main',
        endpoint: 'https://api.example.com/v1',
      },
    });
  });

  it('主 API custom 托管鉴权缺有效密钥或引用根地址不匹配时 fail-closed', async () => {
    let called = false;
    const fallbackFetch = (async () => {
      called = true;
      return new Response('{"choices":[]}', { status: 200 });
    }) as typeof fetch;
    const base = {
      chat_completion_source: 'custom',
      custom_url: 'https://api.example.com/v1',
      custom_model: 'example-model',
    };
    const unboundWin = fakeWindow({
      mainApi: 'openai',
      chatCompletionSettings: {
        ...base,
        custom_provider_state: {
          version: 1,
          active: {
            provider: null,
            models: { mode: 'manual', suggestions: [] },
            auth: { mode: 'bearer', required: true },
            credential: { mode: 'unbound' },
          },
          manual: null,
          drafts: {},
        },
      },
    });
    const unboundInfo = resolveStApiPreset(unboundWin);
    expect(unboundInfo.issue).toContain('托管鉴权');
    expect(unboundInfo.issue).toContain('暂不支持复用');
    const bridge = createStApiBridgeFetch({ win: unboundWin, fallbackFetch });
    await expect(
      bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ messages: [] }),
      }),
    ).rejects.toThrow('托管鉴权');
    expect(called).toBe(false);

    const mismatchInfo = deriveStApiPreset('openai', {
      ...base,
      custom_provider_state: {
        version: 1,
        active: {
          provider: null,
          models: { mode: 'manual', suggestions: [] },
          auth: { mode: 'bearer', required: true },
          credential: {
            mode: 'reference',
            key: 'api_key_openai',
            id: 'secret-main',
            endpoint: 'https://other.example.com/v1',
          },
        },
        manual: null,
        drafts: {},
      },
    });
    expect(mismatchInfo.issue).toContain('引用密钥未绑定');
  });

  it('连接配置 custom-connection 快照：使用快照设置与托管鉴权信封', async () => {
    let forwarded: Record<string, unknown> = {};
    const fallbackFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      forwarded = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response('{"choices":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const win = fakeWindow({
      ...ctxWithProfiles([
        {
          id: 'p-managed',
          name: '托管自定义预设',
          mode: 'cc',
          api: 'custom',
          'api-url': 'https://legacy.example.com/v1',
          model: 'legacy-model',
          'secret-id': 'legacy-secret',
          'custom-connection': MANAGED_CUSTOM_SNAPSHOT,
        },
      ]),
      substituteParams: (content) => content.replace('{{user}}', '博士'),
    });
    const bridge = createStApiBridgeFetch({
      win,
      presetId: 'p-managed',
      fallbackFetch,
    });
    await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ messages: [] }),
    });
    expect(forwarded.chat_completion_source).toBe('custom');
    expect(forwarded.custom_url).toBe('https://api.example.com/v1');
    expect(forwarded.model).toBe('managed-model');
    expect(forwarded.custom_include_headers).toBe('X-Test: 博士');
    expect(forwarded.custom_include_body).toBe('temperature: 0.3');
    expect(forwarded.custom_exclude_body).toBe('- frequency_penalty');
    expect(forwarded.custom_prompt_post_processing).toBe('merge_tools');
    expect(forwarded.custom_auth).toEqual({
      version: 1,
      auth: { mode: 'header', name: 'x-api-key', required: true },
      credential: {
        mode: 'reference',
        key: 'api_key_openai',
        id: 'secret-9',
        endpoint: 'https://api.example.com/v1',
      },
    });
  });

  it('连接配置 custom-connection 被排除或快照凭据不匹配时 fail-closed', () => {
    const excludedWin = fakeWindow(
      ctxWithProfiles([
        {
          ...PROFILE_CUSTOM,
          id: 'p-excluded',
          name: '排除快照预设',
          'custom-connection': { version: 1, excluded: true },
        },
      ]),
    );
    const excludedInfo = resolveStApiPreset(excludedWin, 'p-excluded');
    expect(excludedInfo.issue).toContain('排除了自定义连接');
    expect(excludedInfo.issue).not.toContain('托管鉴权');
    expect(excludedInfo.issue).toContain('暂不支持复用');

    const mismatchSnapshot = {
      ...MANAGED_CUSTOM_SNAPSHOT,
      credential: {
        ...MANAGED_CUSTOM_SNAPSHOT.credential,
        endpoint: 'https://other.example.com/v1',
      },
    };
    const mismatchWin = fakeWindow(
      ctxWithProfiles([
        {
          ...PROFILE_CUSTOM,
          id: 'p-mismatch',
          name: '凭据不匹配预设',
          'custom-connection': mismatchSnapshot,
        },
      ]),
    );
    const mismatchInfo = resolveStApiPreset(mismatchWin, 'p-mismatch');
    expect(mismatchInfo.issue).toContain('引用密钥未绑定');
  });

  it('主 API 非 custom 源透传 additional_parameters 并替换宏', async () => {
    let forwarded: Record<string, unknown> = {};
    const fallbackFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      forwarded = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response('{"choices":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const win = fakeWindow({
      mainApi: 'openai',
      chatCompletionSettings: {
        chat_completion_source: 'deepseek',
        deepseek_model: 'deepseek-chat',
        additional_parameters: {
          deepseek: {
            include_body: 'top_p: 0.5\nuser: "{{user}}"',
            exclude_body: '- temperature',
            include_headers: 'X-Trace: {{user}}',
          },
        },
      },
      substituteParams: (content) => content.replaceAll('{{user}}', '博士'),
    });
    const bridge = createStApiBridgeFetch({ win, fallbackFetch });
    await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ messages: [] }),
    });
    expect(forwarded.additional_parameters).toEqual({
      include_body: 'top_p: 0.5\nuser: "博士"',
      exclude_body: '- temperature',
      include_headers: 'X-Trace: 博士',
    });
  });

  it('连接预设 additional-parameters JSON 透传并替换宏，非法 JSON 标记异常', async () => {
    let forwarded: Record<string, unknown> = {};
    const fallbackFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      forwarded = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response('{"choices":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const win = fakeWindow({
      ...ctxWithProfiles([
        {
          id: 'p-ds-extra',
          name: 'DeepSeek 带附加参数',
          mode: 'cc',
          api: 'deepseek',
          model: 'deepseek-chat',
          'additional-parameters': JSON.stringify({
            include_body: 'temperature: 0.2',
            exclude_body: '',
            include_headers: 'X-Trace: {{user}}',
          }),
        },
      ]),
      substituteParams: (content) => content.replaceAll('{{user}}', '博士'),
    });
    const bridge = createStApiBridgeFetch({
      win,
      presetId: 'p-ds-extra',
      fallbackFetch,
    });
    await bridge(`${ST_BRIDGE_API_BASE}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ messages: [] }),
    });
    expect(forwarded.additional_parameters).toEqual({
      include_body: 'temperature: 0.2',
      exclude_body: '',
      include_headers: 'X-Trace: 博士',
    });

    const badWin = fakeWindow(
      ctxWithProfiles([
        {
          id: 'p-bad-extra',
          name: '坏附加参数预设',
          mode: 'cc',
          api: 'deepseek',
          model: 'deepseek-chat',
          'additional-parameters': '{bad json',
        },
      ]),
    );
    const badInfo = resolveStApiPreset(badWin, 'p-bad-extra');
    expect(badInfo.issue).toContain('附加参数不是合法 JSON');
  });

  it('托管鉴权自定义连接：附加请求头含保留凭据头、与密钥头重名或请求体含内部元数据键时解析期即标记异常', async () => {
    const baseSettings = {
      chat_completion_source: 'custom',
      custom_url: 'https://api.example.com/v1',
      custom_model: 'example-model',
    };
    const managedState = (auth: Record<string, unknown>, credential: Record<string, unknown>) => ({
      version: 1,
      active: {
        provider: { id: 'ext.example:managed', label: '托管供应商' },
        models: { mode: 'manual', suggestions: [] },
        auth,
        credential,
      },
      manual: null,
      drafts: {},
    });
    const bearerReference = {
      mode: 'reference',
      key: 'api_key_openai',
      id: 'secret-main',
      endpoint: 'https://api.example.com/v1',
    };

    const reservedWin = fakeWindow({
      mainApi: 'openai',
      chatCompletionSettings: {
        ...baseSettings,
        custom_include_headers: 'Authorization: bearer-should-not-pass',
        custom_provider_state: managedState({ mode: 'bearer', required: true }, bearerReference),
      },
    });
    const reservedInfo = resolveStApiPreset(reservedWin);
    expect(reservedInfo.issue).toContain('保留凭据头');
    expect(reservedInfo.issue).toContain('Authorization');
    let called = false;
    const fallbackFetch = (async () => {
      called = true;
      return new Response('{"choices":[]}', { status: 200 });
    }) as typeof fetch;
    await expect(
      createStApiBridgeFetch({ win: reservedWin, fallbackFetch })(
        `${ST_BRIDGE_API_BASE}/chat/completions`,
        { method: 'POST', body: JSON.stringify({ messages: [] }) },
      ),
    ).rejects.toThrow('保留凭据头');
    expect(called).toBe(false);

    const duplicateWin = fakeWindow({
      mainApi: 'openai',
      chatCompletionSettings: {
        ...baseSettings,
        custom_include_headers: '- "X-Custom-Key": v1',
        custom_provider_state: managedState(
          { mode: 'header', name: 'x-custom-key', required: true },
          bearerReference,
        ),
      },
    });
    expect(resolveStApiPreset(duplicateWin).issue).toContain('重名');

    const metadataWin = fakeWindow({
      mainApi: 'openai',
      chatCompletionSettings: {
        ...baseSettings,
        custom_include_body: 'messages: []\nsecret_id: leaked',
        custom_provider_state: managedState({ mode: 'bearer', required: true }, bearerReference),
      },
    });
    const metadataInfo = resolveStApiPreset(metadataWin);
    expect(metadataInfo.issue).toContain('内部元数据字段');
    expect(metadataInfo.issue).toContain('secret_id');

    const flowSequenceWin = fakeWindow({
      mainApi: 'openai',
      chatCompletionSettings: {
        ...baseSettings,
        custom_include_headers: '- {Cookie: session=abc}',
        custom_provider_state: managedState({ mode: 'bearer', required: true }, bearerReference),
      },
    });
    expect(resolveStApiPreset(flowSequenceWin).issue).toContain('保留凭据头');
  });

  it('连接预设 custom-connection 托管鉴权：附加请求头含保留凭据头时解析期标记异常', () => {
    const win = fakeWindow(
      ctxWithProfiles([
        {
          ...PROFILE_CUSTOM,
          id: 'p-managed-bad-header',
          name: '托管保留头预设',
          'custom-connection': {
            ...MANAGED_CUSTOM_SNAPSHOT,
            settings: {
              ...MANAGED_CUSTOM_SNAPSHOT.settings,
              custom_include_headers: 'Cookie: session=abc',
            },
          },
        },
      ]),
    );
    const info = resolveStApiPreset(win, 'p-managed-bad-header');
    expect(info.issue).toContain('保留凭据头');
    expect(info.issue).toContain('Cookie');
  });

  it('legacy-custom 托管信封允许保留头但仍拦截请求体内部元数据键', () => {
    const legacyState = {
      version: 1,
      active: {
        provider: null,
        models: { mode: 'manual', suggestions: [] },
        auth: { mode: 'bearer', required: false },
        credential: { mode: 'legacy-custom', id: null },
      },
      manual: null,
      drafts: {},
    };
    const headerOk = fakeWindow({
      mainApi: 'openai',
      chatCompletionSettings: {
        chat_completion_source: 'custom',
        custom_url: 'https://api.example.com/v1',
        custom_model: 'example-model',
        custom_include_headers: 'Authorization: custom-header-ok',
        custom_provider_state: legacyState,
      },
    });
    expect(resolveStApiPreset(headerOk).issue).toBeNull();

    const bodyBlocked = fakeWindow({
      mainApi: 'openai',
      chatCompletionSettings: {
        chat_completion_source: 'custom',
        custom_url: 'https://api.example.com/v1',
        custom_model: 'example-model',
        custom_include_body: 'credential: nope',
        custom_provider_state: legacyState,
      },
    });
    expect(resolveStApiPreset(bodyBlocked).issue).toContain('内部元数据字段');
  });

  it('扩展设置规范化：apiSource 默认 custom，stApiPresetId 默认 main', () => {
    expect(normalizeExtensionSettings({}).apiSource).toBe('custom');
    expect(normalizeExtensionSettings({ apiSource: 'st' }).apiSource).toBe('st');
    expect(normalizeExtensionSettings({ apiSource: 'st' }).stApiPresetId).toBe('main');
    expect(
      normalizeExtensionSettings({ apiSource: 'st', stApiPresetId: 'profile-abc' }).stApiPresetId,
    ).toBe('profile-abc');
    expect(normalizeExtensionSettings({ stApiPresetId: '   ' }).stApiPresetId).toBe('main');
    expect(normalizeExtensionSettings(null).apiSource).toBe('custom');
    expect(normalizeExtensionSettings(null).stApiPresetId).toBe('main');
  });
});
