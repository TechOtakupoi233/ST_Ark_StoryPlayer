/**
 * 复用酒馆 API 预设（AI 导演可选传输层）：
 * - 可选「主 API」（SillyTavern 当前生效的聊天补全设置）或任意已保存的酒馆 API 预设
 *   （API 连接配置 / Connection Manager Profile）；
 * - 导演请求由酒馆服务端 `/api/backends/chat-completions/generate` 代发：
 *   API Key 留在酒馆服务端（不读取、不复制），同时天然绕开浏览器跨域/CORS 限制；
 * - 仅支持 OpenAI 兼容协议的 API 源；配置是否可用统一收敛为 issue 字段供 UI 显示状态。
 */

import type { StContext } from '../types/st-host';
import {
  getStContext,
  readStRequestHeaders,
  resolveHostEnvironment,
  ST_MAIN_API_PRESET_ID,
} from './st-host';

export { ST_MAIN_API_PRESET_ID };

/** 复用酒馆预设时传给导演引擎的占位 Base URL（真实请求被桥接函数拦截，不会访问该域名）。 */
export const ST_BRIDGE_API_BASE = 'http://st-ark-preset.invalid/v1';
/** 占位 Key：仅用于通过导演引擎的本地 Key 非空校验，实际请求不含该字段。 */
export const ST_BRIDGE_API_KEY = 'st-host-preset';
export const ST_BRIDGE_GENERATE_PATH = '/api/backends/chat-completions/generate';

interface StCompatibleSourceSpec {
  readonly label: string;
  readonly modelField: string;
  readonly defaultEndpoint: string;
  /** 酒馆前端是否允许该源走反向代理预设（reverse_proxy / proxy_password）。 */
  readonly proxy: boolean;
}

/** 酒馆后端会原样转发上游 OpenAI 格式响应（JSON/SSE）的 API 源。 */
const ST_COMPATIBLE_SOURCES: Readonly<Record<string, StCompatibleSourceSpec>> = {
  custom: {
    label: '自定义 OpenAI 兼容接口',
    modelField: 'custom_model',
    defaultEndpoint: '',
    proxy: false,
  },
  openai: {
    label: 'OpenAI',
    modelField: 'openai_model',
    defaultEndpoint: 'https://api.openai.com/v1',
    proxy: true,
  },
  openrouter: {
    label: 'OpenRouter',
    modelField: 'openrouter_model',
    defaultEndpoint: 'https://openrouter.ai/api/v1',
    proxy: false,
  },
  deepseek: {
    label: 'DeepSeek',
    modelField: 'deepseek_model',
    defaultEndpoint: 'https://api.deepseek.com',
    proxy: true,
  },
  groq: {
    label: 'Groq',
    modelField: 'groq_model',
    defaultEndpoint: 'https://api.groq.com/openai/v1',
    proxy: false,
  },
  perplexity: {
    label: 'Perplexity',
    modelField: 'perplexity_model',
    defaultEndpoint: 'https://api.perplexity.ai',
    proxy: false,
  },
  xai: {
    label: 'xAI',
    modelField: 'xai_model',
    defaultEndpoint: 'https://api.x.ai/v1',
    proxy: true,
  },
  siliconflow: {
    label: 'SiliconFlow',
    modelField: 'siliconflow_model',
    defaultEndpoint: 'https://api.siliconflow.com/v1',
    proxy: false,
  },
  moonshot: {
    label: 'Moonshot',
    modelField: 'moonshot_model',
    defaultEndpoint: 'https://api.moonshot.cn/v1',
    proxy: true,
  },
  fireworks: {
    label: 'Fireworks',
    modelField: 'fireworks_model',
    defaultEndpoint: 'https://api.fireworks.ai/inference/v1',
    proxy: false,
  },
  zai: {
    label: 'Z.AI',
    modelField: 'zai_model',
    defaultEndpoint: 'https://api.z.ai/api/paas/v4',
    proxy: true,
  },
  aimlapi: {
    label: 'AIML API',
    modelField: 'aimlapi_model',
    defaultEndpoint: 'https://api.aimlapi.com/v1',
    proxy: false,
  },
  chutes: {
    label: 'Chutes',
    modelField: 'chutes_model',
    defaultEndpoint: 'https://llm.chutes.ai/v1',
    proxy: false,
  },
  nanogpt: {
    label: 'NanoGPT',
    modelField: 'nanogpt_model',
    defaultEndpoint: 'https://nano-gpt.com/api/v1',
    proxy: false,
  },
  electronhub: {
    label: 'ElectronHub',
    modelField: 'electronhub_model',
    defaultEndpoint: 'https://api.electronhub.ai/v1',
    proxy: false,
  },
  cometapi: {
    label: 'CometAPI',
    modelField: 'cometapi_model',
    defaultEndpoint: 'https://api.cometapi.com/v1',
    proxy: false,
  },
  minimax: {
    label: 'MiniMax',
    modelField: 'minimax_model',
    defaultEndpoint: 'https://api.minimax.io/v1',
    proxy: false,
  },
  workers_ai: {
    label: 'Cloudflare Workers AI',
    modelField: 'workers_ai_model',
    defaultEndpoint: 'https://api.cloudflare.com/client/v4/accounts',
    proxy: false,
  },
};

/** 主 API 需从 chatCompletionSettings 原样透传给酒馆后端的非模型字段。 */
const MAIN_SOURCE_EXTRA_FIELDS: Readonly<Record<string, string>> = {
  zai: 'zai_endpoint',
  siliconflow: 'siliconflow_endpoint',
  minimax: 'minimax_endpoint',
  workers_ai: 'workers_ai_account_id',
};

/**
 * 酒馆连接配置的 `api` 字段存的是 CONNECT_API_MAP 的键，个别是别名；
 * 这里对齐酒馆 `CONNECT_API_MAP` 映射回 `chat_completion_source`。
 */
const PROFILE_API_SOURCE_ALIASES: Readonly<Record<string, string>> = {
  openai: 'openai',
  oai: 'openai',
  google: 'makersuite',
  openrouter: 'openrouter',
};

export type StApiPresetKind = 'main' | 'profile' | 'missing';
export type StApiPresetMode = 'main' | 'cc' | 'tc' | 'unknown';

export interface StApiPresetInfo {
  /** 是否检测到 SillyTavern 宿主上下文。 */
  readonly available: boolean;
  /** 解析到的预设 ID：`main` 或连接配置 id；缺失时为请求的 id。 */
  readonly presetId: string;
  readonly kind: StApiPresetKind;
  /** 展示名：主 API 或连接配置名称。 */
  readonly presetName: string;
  /** 酒馆当前主 API（main 预设时用于判断是否聊天补全）。 */
  readonly mainApi: string;
  /** 连接配置类型：main / cc（聊天补全）/ tc（文本补全）/ unknown。 */
  readonly presetMode: StApiPresetMode;
  /** 实际转发用的 chat_completion_source。 */
  readonly source: string;
  readonly sourceLabel: string;
  readonly model: string;
  readonly endpoint: string;
  readonly transport: string;
  /** 能否经酒馆服务端代发导演请求。 */
  readonly bridgeSupported: boolean;
  /** 不可用/异常原因；配置正常时为 null。 */
  readonly issue: string | null;
  /** 仅 custom 源：规范化后的自定义接口地址。 */
  readonly customUrl: string;
  /** 仅连接配置：原始 api-url（zai/siliconflow/minimax 端点开关或自定义地址）。 */
  readonly profileApiUrl: string;
  /** 仅连接配置：预设绑定的密钥 id（为空则使用该源当前激活密钥）。 */
  readonly secretId: string;
  /** 仅连接配置：预设绑定的酒馆代理预设名称（已剔除 None）。 */
  readonly proxyName: string;
  /**
   * 仅 custom 源：酒馆 custom_auth 托管鉴权信封；legacy 自定义连接为 null。
   * 信封仅含密钥类别引用、Secret ID 与 API 根地址，不含密钥值；仅供桥接内部使用，禁止写入日志或诊断。
   */
  readonly customAuth: StCustomAuthEnvelope | null;
  /** 仅 custom 源：自定义附加请求头/体（原始 YAML 文本，含宏）。 */
  readonly customIncludeHeaders: string;
  readonly customIncludeBody: string;
  readonly customExcludeBody: string;
  readonly customPromptPostProcessing: string;
  /** 仅非 custom 源：酒馆「Additional Parameters」原始文本（含宏）；未配置为 null。 */
  readonly additionalParameters: Readonly<Record<string, string>> | null;
}

export interface StCustomAuthEnvelope {
  readonly version: 1;
  readonly auth: Readonly<Record<string, unknown>>;
  readonly credential: Readonly<Record<string, unknown>>;
}

export interface StApiPresetOption {
  readonly id: string;
  readonly name: string;
  readonly info: StApiPresetInfo;
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\/[^\s]+$/iu.test(value);
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/u, '');
}

function normalizeProfileProxyName(value: unknown): string {
  const trimmed = asTrimmedString(value);
  if (trimmed.length === 0 || /^(?:none|<none>)$/iu.test(trimmed)) return '';
  return trimmed;
}

function resolveProfileSource(profileApi: string): string {
  return PROFILE_API_SOURCE_ALIASES[profileApi] ?? profileApi;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const CUSTOM_CONNECTION_FIELDS = [
  'custom_url',
  'custom_model',
  'custom_include_headers',
  'custom_include_body',
  'custom_exclude_body',
  'custom_prompt_post_processing',
] as const;

const CUSTOM_POST_PROCESSING_VALUES = new Set([
  '',
  'merge',
  'merge_tools',
  'semi',
  'semi_tools',
  'strict',
  'strict_tools',
  'single',
]);

const CUSTOM_CREDENTIAL_KEYS = new Set(
  [
    'openai',
    'claude',
    'openrouter',
    'ai21',
    'makersuite',
    'vertexai',
    'mistralai',
    'custom',
    'cohere',
    'perplexity',
    'groq',
    'chutes',
    'electronhub',
    'nanogpt',
    'deepseek',
    'aimlapi',
    'xai',
    'fireworks',
    'minimax',
    'moonshot',
    'cometapi',
    'azure_openai',
    'zai',
    'siliconflow',
    'pollinations',
    'workers_ai',
  ].map((name) => `api_key_${name}`),
);

/** 与酒馆 custom-connection.js 的 normalizeAuth 一致：禁止凭据头占用传输会话来头。 */
const RESERVED_CUSTOM_KEY_HEADERS =
  /^(?:host|content-length|content-type|transfer-encoding|connection|accept|accept-encoding|user-agent|cookie|set-cookie|proxy-authorization)$/iu;

function assertAllowedKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown !== undefined) {
    throw new Error(`${label}包含不支持的字段「${unknown}」`);
  }
}

/** 与酒馆 normalizeCustomEndpoint 一致的 API 根地址规范化；非法返回 null。 */
function normalizeCustomEndpoint(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  try {
    const url = new URL(value.trim());
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username.length > 0 ||
      url.password.length > 0 ||
      url.search.length > 0 ||
      url.hash.length > 0
    ) {
      return null;
    }
    if (/\/chat\/completions\/?$/iu.test(url.pathname)) return null;
    return url.toString().replace(/\/+$/u, '');
  } catch {
    return null;
  }
}

function normalizeCustomAuthPolicy(value: unknown): Record<string, unknown> {
  if (!isPlainRecord(value)) throw new Error('鉴权策略格式无效');
  assertAllowedKeys(value, ['mode', 'required', 'name'], '鉴权策略');
  const mode = value.mode;
  if (mode === 'none') {
    if (value.required !== undefined || value.name !== undefined) {
      throw new Error('无鉴权策略不应携带 required/name');
    }
    return { mode: 'none' };
  }
  if (mode === 'bearer') {
    if (typeof value.required !== 'boolean' || value.name !== undefined) {
      throw new Error('Bearer 鉴权策略缺少合法的 required 布尔值');
    }
    return { mode: 'bearer', required: value.required };
  }
  if (mode === 'header') {
    if (typeof value.required !== 'boolean') {
      throw new Error('Header 鉴权策略缺少合法的 required 布尔值');
    }
    const name = typeof value.name === 'string' ? value.name : '';
    if (!/^[A-Za-z][A-Za-z0-9-]{0,63}$/u.test(name) || RESERVED_CUSTOM_KEY_HEADERS.test(name)) {
      throw new Error('Header 鉴权策略的 header 名称无效');
    }
    return { mode: 'header', name, required: value.required };
  }
  throw new Error('鉴权策略 mode 必须是 none / bearer / header');
}

function normalizeCustomCredentialBinding(
  value: unknown,
  auth: Readonly<Record<string, unknown>>,
  customUrl: string,
): Record<string, unknown> {
  if (!isPlainRecord(value)) throw new Error('凭据绑定格式无效');
  assertAllowedKeys(value, ['mode', 'key', 'id', 'endpoint'], '凭据绑定');
  const mode = value.mode;
  let credential: Record<string, unknown>;
  if (mode === 'reference') {
    const key = typeof value.key === 'string' ? value.key : '';
    if (!CUSTOM_CREDENTIAL_KEYS.has(key)) throw new Error('引用的密钥类型不受支持');
    const id = typeof value.id === 'string' ? value.id.trim() : '';
    if (id.length === 0) throw new Error('引用密钥缺少 Secret ID');
    const endpoint = normalizeCustomEndpoint(value.endpoint);
    if (endpoint === null) throw new Error('引用密钥缺少合法 API 根地址');
    const expectedEndpoint = normalizeCustomEndpoint(customUrl);
    if (expectedEndpoint === null || endpoint !== expectedEndpoint) {
      throw new Error('引用密钥未绑定到当前 API 根地址，请重新选择密钥');
    }
    credential = { mode: 'reference', key, id, endpoint };
    if (auth.mode === 'none') throw new Error('无鉴权连接不能绑定密钥');
  } else if (mode === 'legacy-custom') {
    assertAllowedKeys(value, ['mode', 'id'], '旧版密钥绑定');
    const rawId = value.id;
    if (!(rawId === null || (typeof rawId === 'string' && rawId.trim().length > 0))) {
      throw new Error('旧版密钥绑定的 Secret ID 无效');
    }
    credential = { mode: 'legacy-custom', id: typeof rawId === 'string' ? rawId.trim() : null };
    if (auth.mode !== 'bearer' || auth.required !== false) {
      throw new Error('旧版密钥仅支持可选 Bearer 鉴权');
    }
  } else if (mode === 'unbound' || mode === 'none') {
    if (Object.keys(value).length !== 1) throw new Error('无密钥绑定不应携带密钥字段');
    credential = { mode };
  } else {
    throw new Error('不支持的凭据绑定模式');
  }
  if (auth.mode === 'none' && credential.mode !== 'none') {
    throw new Error('无鉴权连接不能绑定密钥');
  }
  if (auth.mode !== 'none' && auth.required === true && credential.mode === 'none') {
    throw new Error('必填鉴权连接缺少密钥绑定');
  }
  if (credential.mode === 'unbound') {
    throw new Error('该连接尚未绑定有效密钥');
  }
  return credential;
}

/** 构造酒馆后端 resolveCustomAuth 严格要求的 { version, auth, credential } 信封。 */
function buildCustomAuthEnvelope(
  authRaw: unknown,
  credentialRaw: unknown,
  customUrl: string,
): StCustomAuthEnvelope {
  const auth = normalizeCustomAuthPolicy(authRaw);
  const credential = normalizeCustomCredentialBinding(credentialRaw, auth, customUrl);
  return { version: 1, auth, credential };
}

function resolveMainCustomAuth(
  oai: Readonly<Record<string, unknown>>,
  customUrl: string,
): { readonly customAuth: StCustomAuthEnvelope | null; readonly issue: string | null } {
  const state = oai.custom_provider_state;
  if (state === undefined || state === null) return { customAuth: null, issue: null };
  if (!isPlainRecord(state)) {
    return {
      customAuth: null,
      issue: '酒馆主 API 的自定义连接使用托管鉴权，暂不支持复用：连接状态格式无效。',
    };
  }
  if (state.version !== 1) {
    return {
      customAuth: null,
      issue: `酒馆主 API 的自定义连接使用托管鉴权，暂不支持复用：连接状态版本「${String(state.version)}」不受支持。`,
    };
  }
  const active = state.active;
  if (active === null || active === undefined) return { customAuth: null, issue: null };
  if (!isPlainRecord(active)) {
    return {
      customAuth: null,
      issue: '酒馆主 API 的自定义连接使用托管鉴权，暂不支持复用：活动连接配置格式无效。',
    };
  }
  try {
    return {
      customAuth: buildCustomAuthEnvelope(active.auth, active.credential, customUrl),
      issue: null,
    };
  } catch (error) {
    return {
      customAuth: null,
      issue: `酒馆主 API 的自定义连接使用托管鉴权，暂不支持复用：${errorMessage(error)}`,
    };
  }
}

interface ParsedProfileCustomSnapshot {
  readonly customUrl: string;
  readonly model: string;
  readonly includeHeaders: string;
  readonly includeBody: string;
  readonly excludeBody: string;
  readonly promptPostProcessing: string;
  readonly customAuth: StCustomAuthEnvelope;
}

function parseProfileCustomSnapshot(raw: unknown): ParsedProfileCustomSnapshot {
  if (!isPlainRecord(raw)) throw new Error('自定义连接快照格式无效');
  assertAllowedKeys(
    raw,
    ['version', 'provider', 'models', 'settings', 'auth', 'credential'],
    '自定义连接快照',
  );
  if (raw.version !== 1) throw new Error('自定义连接快照版本不受支持');
  const settings = raw.settings;
  if (!isPlainRecord(settings)) throw new Error('快照缺少连接设置');
  assertAllowedKeys(settings, CUSTOM_CONNECTION_FIELDS, '连接设置');
  for (const field of CUSTOM_CONNECTION_FIELDS) {
    if (typeof settings[field] !== 'string') {
      throw new Error(`连接设置字段 ${field} 必须是字符串`);
    }
  }
  // 与酒馆 captureCustomFields(..., true) 一致：连接快照校验时把 legacy 'claude' 归一为 'merge'；
  // 主 API 路径则与酒馆前端 generate_data 一样原样透传 custom_prompt_post_processing。
  let promptPostProcessing = asTrimmedString(settings.custom_prompt_post_processing);
  if (promptPostProcessing === 'claude') promptPostProcessing = 'merge';
  if (!CUSTOM_POST_PROCESSING_VALUES.has(promptPostProcessing)) {
    throw new Error('提示词后处理类型不受支持');
  }
  if (raw.provider !== null) {
    if (!isPlainRecord(raw.provider)) throw new Error('供应商身份格式无效');
    assertAllowedKeys(raw.provider, ['id', 'label'], '供应商身份');
    if (
      typeof raw.provider.id !== 'string' ||
      raw.provider.id.trim().length === 0 ||
      typeof raw.provider.label !== 'string' ||
      raw.provider.label.trim().length === 0
    ) {
      throw new Error('供应商身份缺少 id/label');
    }
  }
  if (!isPlainRecord(raw.models)) throw new Error('模型设置格式无效');
  assertAllowedKeys(raw.models, ['mode', 'suggestions'], '模型设置');
  if (raw.models.mode !== 'discover' && raw.models.mode !== 'manual') {
    throw new Error('模型设置 mode 无效');
  }
  const suggestions = raw.models.suggestions ?? [];
  if (!Array.isArray(suggestions)) throw new Error('模型建议列表格式无效');
  for (const item of suggestions) {
    if (!isPlainRecord(item)) throw new Error('模型建议项格式无效');
    assertAllowedKeys(item, ['id', 'label'], '模型建议项');
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      throw new Error('模型建议项缺少 id');
    }
    if (item.label !== undefined && typeof item.label !== 'string') {
      throw new Error('模型建议项 label 必须是字符串');
    }
  }
  const customUrlRaw = settings.custom_url as string;
  const customAuth = buildCustomAuthEnvelope(raw.auth, raw.credential, customUrlRaw);
  if (customAuth.credential.mode === 'legacy-custom' && raw.provider !== null) {
    throw new Error('旧版密钥绑定仅适用于手动自定义连接');
  }
  return {
    customUrl: trimTrailingSlash(customUrlRaw),
    model: settings.custom_model as string,
    includeHeaders: settings.custom_include_headers as string,
    includeBody: settings.custom_include_body as string,
    excludeBody: settings.custom_exclude_body as string,
    promptPostProcessing,
    customAuth,
  };
}

function normalizeAdditionalParameterFields(raw: unknown): Readonly<Record<string, string>> | null {
  if (!isPlainRecord(raw)) return null;
  const fields = ['include_body', 'exclude_body', 'include_headers'] as const;
  const values: Record<string, string> = {};
  let hasAny = false;
  for (const field of fields) {
    const value = typeof raw[field] === 'string' ? (raw[field] as string) : '';
    values[field] = value;
    if (value.length > 0) hasAny = true;
  }
  return hasAny ? values : null;
}

function parseStoredAdditionalParameters(raw: unknown): {
  readonly values: Readonly<Record<string, string>> | null;
  readonly issue: string | null;
} {
  if (raw === undefined || raw === null) return { values: null, issue: null };
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return { values: null, issue: null };
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return { values: null, issue: '附加参数不是合法 JSON，请更新该预设。' };
    }
  }
  if (!isPlainRecord(parsed)) {
    return { values: null, issue: '附加参数格式无效，请更新该预设。' };
  }
  return { values: normalizeAdditionalParameterFields(parsed), issue: null };
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (first === '"' && last === '"') {
      try {
        const decoded: unknown = JSON.parse(trimmed);
        if (typeof decoded === 'string') return decoded;
      } catch {
        // 非法转义时退回去引号原文
      }
      return trimmed.slice(1, -1);
    }
    if (first === "'" && last === "'") {
      return trimmed.slice(1, -1).replace(/''/gu, "'");
    }
  }
  return trimmed;
}

function findYamlKeySeparator(line: string): number {
  let quote: string | null = null;
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index];
    if (quote !== null) {
      if (quote === '"' && ch === '\\') {
        index += 1;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && line[index + 1] === "'") {
          index += 1;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (index === 0 || /\s/u.test(line[index - 1] ?? ''))) break;
    if (ch === ':') {
      const next = line[index + 1];
      if (next === undefined || /\s/u.test(next)) return index;
    }
  }
  return -1;
}

function parseBlockMappingKey(content: string): string | null {
  const line = content.trim();
  if (
    line.length === 0 ||
    line.startsWith('#') ||
    line.startsWith('-') ||
    line === '---' ||
    line === '...'
  ) {
    return null;
  }
  const separator = findYamlKeySeparator(line);
  if (separator <= 0) return null;
  const key = unquoteYamlScalar(line.slice(0, separator));
  return key.length > 0 ? key : null;
}

function splitYamlFlowItems(inner: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let index = 0; index < inner.length; index += 1) {
    const ch = inner[index];
    if (quote !== null) {
      if (quote === '"' && ch === '\\') {
        index += 1;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && inner[index + 1] === "'") {
          index += 1;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{' || ch === '[') {
      depth += 1;
      continue;
    }
    if (ch === '}' || ch === ']') {
      depth -= 1;
      continue;
    }
    if (ch === ',' && depth === 0) {
      items.push(inner.slice(start, index));
      start = index + 1;
    }
  }
  items.push(inner.slice(start));
  return items;
}

function extractYamlFlowMappingKeys(inner: string): string[] {
  const keys: string[] = [];
  for (const item of splitYamlFlowItems(inner)) {
    const trimmed = item.trim();
    if (trimmed.length === 0) continue;
    let depth = 0;
    let quote: string | null = null;
    let separator = -1;
    for (let index = 0; index < trimmed.length; index += 1) {
      const ch = trimmed[index];
      if (quote !== null) {
        if (quote === '"' && ch === '\\') {
          index += 1;
          continue;
        }
        if (ch === quote) {
          if (quote === "'" && trimmed[index + 1] === "'") {
            index += 1;
            continue;
          }
          quote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '{' || ch === '[') {
        depth += 1;
      } else if (ch === '}' || ch === ']') {
        depth -= 1;
      } else if (ch === ':' && depth === 0) {
        separator = index;
        break;
      }
    }
    if (separator <= 0) continue;
    const key = unquoteYamlScalar(trimmed.slice(0, separator));
    if (key.length > 0) keys.push(key);
  }
  return keys;
}

/**
 * 提取 YAML 顶层映射（或映射数组）的键名，用于解析期复刻酒馆后端 `validateParameters`
 * 对托管鉴权自定义连接的保留凭据头 / metadata 键检查；完整 YAML 语法合法性仍由酒馆后端兜底。
 */
function extractYamlTopLevelMappingKeys(text: string): string[] {
  const trimmedText = text.trim();
  if (trimmedText.length === 0) return [];
  if (trimmedText.startsWith('{') && trimmedText.endsWith('}')) {
    return extractYamlFlowMappingKeys(trimmedText.slice(1, -1));
  }
  if (trimmedText.startsWith('[') && trimmedText.endsWith(']')) {
    const keys: string[] = [];
    for (const item of splitYamlFlowItems(trimmedText.slice(1, -1))) {
      const trimmed = item.trim();
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        keys.push(...extractYamlFlowMappingKeys(trimmed.slice(1, -1)));
      }
    }
    return keys;
  }

  const entries: Array<{ readonly indent: number; readonly body: string }> = [];
  for (const rawLine of trimmedText.split(/\r?\n/u)) {
    const match = /^( *)(.*)$/u.exec(rawLine);
    if (match === null) continue;
    const indent = (match[1] ?? '').length;
    const body = match[2] ?? '';
    const content = body.trim();
    if (content.length === 0 || content.startsWith('#') || content === '---' || content === '...') {
      continue;
    }
    entries.push({ indent, body });
  }
  const first = entries[0];
  if (first === undefined) return [];
  const baseIndent = first.indent;
  const firstContent = first.body.trimStart();
  const keys: string[] = [];

  if (firstContent === '-' || firstContent.startsWith('- ')) {
    let itemKeyIndent: number | null = null;
    let pendingItemMapping = false;
    for (const entry of entries) {
      const content = entry.body.trimStart();
      if (entry.indent === baseIndent && (content === '-' || content.startsWith('- '))) {
        const afterDash = content.slice(1);
        const dashSpaces = afterDash.length - afterDash.trimStart().length;
        const itemContent = afterDash.trimStart();
        pendingItemMapping = itemContent.length === 0;
        itemKeyIndent = itemContent.length > 0 ? baseIndent + 1 + dashSpaces : null;
        if (itemContent.length > 0 && !itemContent.startsWith('-')) {
          if (itemContent.startsWith('{') && itemContent.endsWith('}')) {
            keys.push(...extractYamlFlowMappingKeys(itemContent.slice(1, -1)));
          } else {
            const key = parseBlockMappingKey(itemContent);
            if (key !== null) keys.push(key);
          }
        }
        continue;
      }
      if (pendingItemMapping && entry.indent > baseIndent) {
        itemKeyIndent = entry.indent;
        pendingItemMapping = false;
        const key = parseBlockMappingKey(content);
        if (key !== null) keys.push(key);
        continue;
      }
      if (itemKeyIndent !== null && entry.indent === itemKeyIndent) {
        const key = parseBlockMappingKey(content);
        if (key !== null) keys.push(key);
      }
    }
    return keys;
  }

  for (const entry of entries) {
    if (entry.indent !== baseIndent) continue;
    const key = parseBlockMappingKey(entry.body);
    if (key !== null) keys.push(key);
  }
  return keys;
}

/** 与酒馆后端 validateParameters 的托管自定义鉴权保留头集合一致。 */
const MANAGED_CUSTOM_RESERVED_HEADER_KEYS =
  /^(?:authorization|proxy-authorization|x-api-key|api-key|cookie|set-cookie)$/iu;

/** 与酒馆后端 validateParameters 禁止写入上游请求体的内部元数据键一致。 */
const CUSTOM_BODY_METADATA_KEYS = new Set([
  'custom_auth',
  'custom_provider_state',
  'custom-connection',
  'credential',
  'secret_id',
]);

function validateManagedCustomParameters(
  customAuth: StCustomAuthEnvelope,
  customIncludeHeaders: string,
  customIncludeBody: string,
): string | null {
  const managed = customAuth.credential.mode !== 'legacy-custom';
  const headerKeys = extractYamlTopLevelMappingKeys(customIncludeHeaders);
  if (managed) {
    const reservedKey = headerKeys.find((key) => MANAGED_CUSTOM_RESERVED_HEADER_KEYS.test(key));
    if (reservedKey !== undefined) {
      return `自定义附加请求头使用了保留凭据头「${reservedKey}」，酒馆托管鉴权不允许透传该请求头`;
    }
    const auth = customAuth.auth;
    if (auth.mode === 'header' && typeof auth.name === 'string') {
      const authName = auth.name.toLowerCase();
      const duplicated = headerKeys.find((key) => key.toLowerCase() === authName);
      if (duplicated !== undefined) {
        return `自定义附加请求头「${duplicated}」与该连接的密钥请求头重名，酒馆托管鉴权不允许重复注入`;
      }
    }
  }
  const bodyKeys = extractYamlTopLevelMappingKeys(customIncludeBody);
  const metadataKey = bodyKeys.find((key) => CUSTOM_BODY_METADATA_KEYS.has(key));
  if (metadataKey !== undefined) {
    return `自定义附加请求体包含酒馆内部元数据字段「${metadataKey}」，不允许发送到上游`;
  }
  return null;
}

interface EmptyPresetInfoFields {
  readonly available: boolean;
  readonly presetId: string;
  readonly presetName: string;
  readonly sourceLabel: string;
  readonly issue: string;
}

function emptyPresetInfo(fields: EmptyPresetInfoFields): StApiPresetInfo {
  return {
    available: fields.available,
    presetId: fields.presetId,
    kind: 'missing',
    presetName: fields.presetName,
    mainApi: '',
    presetMode: 'unknown',
    source: '',
    sourceLabel: fields.sourceLabel,
    model: '',
    endpoint: '',
    transport: '',
    bridgeSupported: false,
    issue: fields.issue,
    customUrl: '',
    profileApiUrl: '',
    secretId: '',
    proxyName: '',
    customAuth: null,
    customIncludeHeaders: '',
    customIncludeBody: '',
    customExcludeBody: '',
    customPromptPostProcessing: '',
    additionalParameters: null,
  };
}

function missingPresetInfo(presetId: string, issue: string): StApiPresetInfo {
  return emptyPresetInfo({
    available: true,
    presetId,
    presetName: '未知预设',
    sourceLabel: '未选择',
    issue,
  });
}

/** 纯函数：根据酒馆主 API 与 Chat Completion 设置推导「主 API」预设的可用信息。 */
export function deriveStApiPreset(
  mainApi: string,
  chatCompletionSettings: Readonly<Record<string, unknown>> | null | undefined,
): StApiPresetInfo {
  const oai = chatCompletionSettings ?? {};
  const source = asTrimmedString(oai.chat_completion_source);
  const spec = source.length > 0 ? ST_COMPATIBLE_SOURCES[source] : undefined;
  const sourceLabel = spec?.label ?? (source.length > 0 ? source : '未选择');
  const model = spec !== undefined ? asTrimmedString(oai[spec.modelField]) : '';

  let endpoint = '';
  let transport = '';
  let issue: string | null = null;
  let customUrl = '';
  let customAuth: StCustomAuthEnvelope | null = null;
  let customIncludeHeaders = '';
  let customIncludeBody = '';
  let customExcludeBody = '';
  let customPromptPostProcessing = '';
  let additionalParameters: Readonly<Record<string, string>> | null = null;

  if (mainApi !== 'openai') {
    issue = '酒馆主 API 不是「聊天补全（Chat Completion）」，请先在酒馆切换到聊天补全 API。';
  } else if (source.length === 0) {
    issue = '酒馆尚未选择聊天补全 API 源，请先在酒馆里完成主 API 设置。';
  } else if (spec === undefined) {
    issue = `酒馆主 API 的 API 源「${source}」不是 OpenAI 兼容协议（或暂未适配导演复用），无法复用。`;
  } else {
    const reverseProxyRaw = asTrimmedString(oai.reverse_proxy);
    const useReverseProxy = spec.proxy && reverseProxyRaw.length > 0 && isHttpUrl(reverseProxyRaw);
    if (source === 'custom') {
      customUrl = trimTrailingSlash(asTrimmedString(oai.custom_url));
      endpoint = customUrl;
      transport = '酒馆服务端转发 · 主 API 自定义接口';
      customIncludeHeaders = asTrimmedString(oai.custom_include_headers);
      customIncludeBody = asTrimmedString(oai.custom_include_body);
      customExcludeBody = asTrimmedString(oai.custom_exclude_body);
      customPromptPostProcessing = asTrimmedString(oai.custom_prompt_post_processing);
      if (!isHttpUrl(customUrl)) {
        issue =
          '酒馆主 API 的「自定义 OpenAI 兼容接口」地址为空或格式不正确，请先在酒馆里填写有效地址。';
      } else {
        const resolvedAuth = resolveMainCustomAuth(oai, customUrl);
        customAuth = resolvedAuth.customAuth;
        if (resolvedAuth.issue !== null) {
          issue = resolvedAuth.issue;
        } else if (customAuth !== null) {
          const paramIssue = validateManagedCustomParameters(
            customAuth,
            customIncludeHeaders,
            customIncludeBody,
          );
          if (paramIssue !== null) issue = `酒馆主 API 的${paramIssue}，请先在酒馆里修正。`;
        }
      }
    } else {
      const additionalRaw = isPlainRecord(oai.additional_parameters)
        ? oai.additional_parameters[source]
        : undefined;
      additionalParameters = normalizeAdditionalParameterFields(additionalRaw);
      if (useReverseProxy) {
        endpoint = trimTrailingSlash(reverseProxyRaw);
        transport = `酒馆服务端转发 · 主 API ${spec.label}（经酒馆反向代理）`;
      } else {
        endpoint = spec.defaultEndpoint;
        transport = `酒馆服务端转发 · 主 API ${spec.label}`;
      }
    }
    if (
      issue === null &&
      source === 'workers_ai' &&
      asTrimmedString(oai.workers_ai_account_id).length === 0
    ) {
      issue = '酒馆主 API 源「Cloudflare Workers AI」尚未填写 Account ID，请先在酒馆里填写。';
    }
    if (issue === null && model.length === 0) {
      issue = `酒馆主 API 源「${spec.label}」尚未选择模型，请先在酒馆里选好聊天补全模型。`;
    }
  }

  return {
    available: true,
    presetId: ST_MAIN_API_PRESET_ID,
    kind: 'main',
    presetName: '酒馆主API',
    mainApi,
    presetMode: 'main',
    source,
    sourceLabel,
    model,
    endpoint,
    transport,
    bridgeSupported: mainApi === 'openai' && spec !== undefined,
    issue,
    customUrl: source === 'custom' ? customUrl : '',
    profileApiUrl: '',
    secretId: '',
    proxyName: '',
    customAuth: source === 'custom' ? customAuth : null,
    customIncludeHeaders: source === 'custom' ? customIncludeHeaders : '',
    customIncludeBody: source === 'custom' ? customIncludeBody : '',
    customExcludeBody: source === 'custom' ? customExcludeBody : '',
    customPromptPostProcessing: source === 'custom' ? customPromptPostProcessing : '',
    additionalParameters: source === 'custom' ? null : additionalParameters,
  };
}

interface StConnectionRuntimeContext {
  readonly oai: Readonly<Record<string, unknown>>;
  readonly selectedProfile: string;
}

function readStConnectionRuntimeContext(ctx: StContext | null): StConnectionRuntimeContext {
  const rawOai = ctx?.chatCompletionSettings;
  const oai: Readonly<Record<string, unknown>> = isPlainRecord(rawOai) ? rawOai : {};
  const manager = ctx?.extensionSettings?.connectionManager;
  const selectedProfile =
    isPlainRecord(manager) && typeof manager.selectedProfile === 'string'
      ? manager.selectedProfile
      : '';
  return { oai, selectedProfile };
}

function buildProfilePresetInfo(
  profile: Readonly<Record<string, unknown>>,
  presetId: string,
  runtime: StConnectionRuntimeContext,
): StApiPresetInfo {
  const presetName = asTrimmedString(profile.name) || '未命名预设';
  const modeRaw = asTrimmedString(profile.mode);
  const presetMode: StApiPresetMode = modeRaw === 'cc' ? 'cc' : modeRaw === 'tc' ? 'tc' : 'unknown';
  const profileApi = asTrimmedString(profile.api);
  const source = resolveProfileSource(profileApi);
  const spec = source.length > 0 ? ST_COMPATIBLE_SOURCES[source] : undefined;
  const sourceLabel = spec?.label ?? (profileApi.length > 0 ? profileApi : '未选择');
  let model = asTrimmedString(profile.model);
  const profileApiUrl = asTrimmedString(profile['api-url']);
  let customUrl = source === 'custom' ? trimTrailingSlash(profileApiUrl) : '';
  const secretId = asTrimmedString(profile['secret-id']);
  const proxyName = normalizeProfileProxyName(profile.proxy);
  let customAuth: StCustomAuthEnvelope | null = null;
  let customIncludeHeaders = '';
  let customIncludeBody = '';
  let customExcludeBody = '';
  let customPromptPostProcessing = '';
  let additionalParameters: Readonly<Record<string, string>> | null = null;
  let customDataIssue: string | null = null;
  let additionalIssue: string | null = null;

  if (Object.hasOwn(profile, 'custom-connection')) {
    const rawSnapshot = profile['custom-connection'];
    if (source !== 'custom') {
      customDataIssue = `预设「${presetName}」带有自定义连接快照但 API 源不是 custom，请更新该预设。`;
    } else if (isPlainRecord(rawSnapshot) && rawSnapshot.excluded === true) {
      if (Object.keys(rawSnapshot).some((key) => key !== 'version' && key !== 'excluded')) {
        customDataIssue = `预设「${presetName}」的自定义连接快照格式无效，暂不支持复用。`;
      } else if (rawSnapshot.version !== 1) {
        customDataIssue = `预设「${presetName}」的自定义连接快照版本不受支持，请更新酒馆后重新保存该预设。`;
      } else {
        customDataIssue = `预设「${presetName}」排除了自定义连接（custom-connection），未保存可用的自定义连接配置，暂不支持复用；请在酒馆中重新保存包含自定义连接的预设，或改用酒馆主 API。`;
      }
    } else {
      try {
        const snapshot = parseProfileCustomSnapshot(rawSnapshot);
        customUrl = snapshot.customUrl;
        model = snapshot.model;
        customIncludeHeaders = snapshot.includeHeaders;
        customIncludeBody = snapshot.includeBody;
        customExcludeBody = snapshot.excludeBody;
        customPromptPostProcessing = snapshot.promptPostProcessing;
        customAuth = snapshot.customAuth;
        const paramIssue = validateManagedCustomParameters(
          snapshot.customAuth,
          snapshot.includeHeaders,
          snapshot.includeBody,
        );
        if (paramIssue !== null) {
          customDataIssue = `预设「${presetName}」的${paramIssue}，请更新该预设。`;
        }
      } catch (error) {
        customDataIssue = `预设「${presetName}」的自定义连接配置校验未通过，暂不支持复用：${errorMessage(error)}`;
      }
    }
  }

  if (source !== 'custom' && spec !== undefined) {
    const parsedAdditional = parseStoredAdditionalParameters(profile['additional-parameters']);
    additionalParameters = parsedAdditional.values;
    if (parsedAdditional.issue !== null) {
      additionalIssue = `预设「${presetName}」的${parsedAdditional.issue}`;
    }
  }

  // 酒馆代理预设只存在根设置与 openai.js 模块变量中，不暴露给扩展；仅当该连接处于激活态时，
  // oai_settings.reverse_proxy 才已应用其绑定的代理，因此代理可解析性必须在此解析期判定并写入 issue。
  let proxyIssue: string | null = null;
  if (proxyName.length > 0 && spec?.proxy === true) {
    if (runtime.selectedProfile.length === 0 || runtime.selectedProfile !== presetId) {
      proxyIssue = `预设「${presetName}」绑定了酒馆代理预设「${proxyName}」，但该连接当前未激活；酒馆不向扩展暴露代理预设内容，请先在酒馆中激活该连接，或移除该预设的代理绑定。`;
    } else if (!isHttpUrl(asTrimmedString(runtime.oai.reverse_proxy))) {
      proxyIssue = `预设「${presetName}」绑定的酒馆代理预设「${proxyName}」当前地址为空或格式不正确，请在酒馆中重新选择该代理预设。`;
    }
  }

  let endpoint = '';
  let transport = '';
  let issue: string | null = null;

  if (presetMode !== 'cc') {
    issue = `预设「${presetName}」不是聊天补全（Chat Completion）类型的 API 预设，无法用于 AI 导演。`;
  } else if (profileApi.length === 0) {
    issue = `预设「${presetName}」没有记录 API 源（创建时可能排除了「API」项），请更新该预设。`;
  } else if (spec === undefined) {
    issue = `预设「${presetName}」使用的 API 源「${profileApi}」不是 OpenAI 兼容协议（或暂未适配导演复用）。`;
  } else if (source === 'workers_ai') {
    endpoint = spec.defaultEndpoint;
    transport = `酒馆服务端转发 · 预设「${presetName}」${spec.label}`;
    issue = `预设「${presetName}」使用 Cloudflare Workers AI：连接预设未保存 Account ID，请改用酒馆主 API 或自定义配置。`;
  } else {
    if (source === 'custom') {
      endpoint = customUrl;
      transport = `酒馆服务端转发 · 预设「${presetName}」自定义接口`;
      if (!isHttpUrl(customUrl)) {
        issue = `预设「${presetName}」没有记录合法的自定义接口地址，请更新该预设。`;
      } else if (customDataIssue !== null) {
        issue = customDataIssue;
      }
    } else {
      endpoint = spec.defaultEndpoint;
      transport = `酒馆服务端转发 · 预设「${presetName}」${spec.label}`;
      if (additionalIssue !== null) issue = additionalIssue;
    }
    if (issue === null && model.length === 0) {
      issue = `预设「${presetName}」没有记录模型名称，请更新该预设。`;
    }
    if (issue === null && proxyIssue !== null) {
      issue = proxyIssue;
    }
  }

  return {
    available: true,
    presetId,
    kind: 'profile',
    presetName,
    mainApi: '',
    presetMode,
    source,
    sourceLabel,
    model,
    endpoint,
    transport,
    bridgeSupported: presetMode === 'cc' && spec !== undefined,
    issue,
    customUrl,
    profileApiUrl,
    secretId,
    proxyName,
    customAuth: source === 'custom' ? customAuth : null,
    customIncludeHeaders: source === 'custom' ? customIncludeHeaders : '',
    customIncludeBody: source === 'custom' ? customIncludeBody : '',
    customExcludeBody: source === 'custom' ? customExcludeBody : '',
    customPromptPostProcessing: source === 'custom' ? customPromptPostProcessing : '',
    additionalParameters: source === 'custom' ? null : additionalParameters,
  };
}

function readStConnectionProfiles(win?: Window | null): Array<Record<string, unknown>> {
  const ctx = getStContext(win);
  const manager: unknown = ctx?.extensionSettings?.connectionManager;
  if (manager === null || typeof manager !== 'object' || Array.isArray(manager)) return [];
  const profiles = (manager as Record<string, unknown>).profiles;
  if (!Array.isArray(profiles)) return [];
  return profiles.filter(
    (entry): entry is Record<string, unknown> =>
      entry !== null && typeof entry === 'object' && !Array.isArray(entry),
  );
}

/** 读取酒馆宿主并解析指定 API 预设（默认主 API）；预设缺失或配置异常均通过 issue 返回。 */
export function resolveStApiPreset(
  win?: Window | null,
  presetId: string = ST_MAIN_API_PRESET_ID,
): StApiPresetInfo {
  const normalizedId = presetId.trim().length > 0 ? presetId.trim() : ST_MAIN_API_PRESET_ID;
  const ctx = getStContext(win);
  if (ctx === null) {
    return emptyPresetInfo({
      available: false,
      presetId: normalizedId,
      presetName: '未检测到酒馆',
      sourceLabel: '未检测到酒馆',
      issue: '未检测到 SillyTavern 宿主上下文，无法使用酒馆 API 预设。',
    });
  }

  if (normalizedId !== ST_MAIN_API_PRESET_ID) {
    const profile = readStConnectionProfiles(win).find(
      (entry) => asTrimmedString(entry.id) === normalizedId,
    );
    if (profile === undefined) {
      return missingPresetInfo(
        normalizedId,
        '所选酒馆 API 预设已不存在（可能已被删除），请重新选择一个预设。',
      );
    }
    return buildProfilePresetInfo(profile, normalizedId, readStConnectionRuntimeContext(ctx));
  }

  if (typeof ctx.mainApi !== 'string' || ctx.mainApi.trim().length === 0) {
    return {
      ...emptyPresetInfo({
        available: true,
        presetId: ST_MAIN_API_PRESET_ID,
        presetName: '酒馆主API',
        sourceLabel: '未选择',
        issue: '无法判定酒馆主 API 类型（宿主未提供 mainApi），请更新酒馆或改用自定义配置。',
      }),
      kind: 'main',
      presetMode: 'main',
    };
  }
  const oai =
    ctx.chatCompletionSettings !== null && typeof ctx.chatCompletionSettings === 'object'
      ? ctx.chatCompletionSettings
      : {};
  return deriveStApiPreset(ctx.mainApi, oai);
}

/** 列出可选择项：主 API 始终在首位，其后为酒馆已保存的 API 预设（连接配置）。 */
export function listStApiPresetOptions(win?: Window | null): StApiPresetOption[] {
  const options: StApiPresetOption[] = [
    {
      id: ST_MAIN_API_PRESET_ID,
      name: '酒馆主API',
      info: resolveStApiPreset(win, ST_MAIN_API_PRESET_ID),
    },
  ];
  const runtime = readStConnectionRuntimeContext(getStContext(win));
  for (const profile of readStConnectionProfiles(win)) {
    const id = asTrimmedString(profile.id);
    if (id.length === 0 || id === ST_MAIN_API_PRESET_ID) continue;
    options.push({
      id,
      name: asTrimmedString(profile.name) || id,
      info: buildProfilePresetInfo(profile, id, runtime),
    });
  }
  return options;
}

function resolveSubstitutedPresetString(ctx: StContext | null, value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  try {
    if (ctx !== null && typeof ctx.substituteParams === 'function') {
      const rendered = ctx.substituteParams(trimmed);
      if (typeof rendered === 'string' && rendered.trim().length > 0) return rendered;
    }
  } catch {
    // 宏替换失败时退回原文
  }
  return trimmed;
}

function resolveMainProxy(
  source: string,
  oai: Readonly<Record<string, unknown>>,
): { url: string; password: string } | null {
  const spec = ST_COMPATIBLE_SOURCES[source];
  if (spec === undefined || !spec.proxy) return null;
  const rawUrl = asTrimmedString(oai.reverse_proxy);
  if (!isHttpUrl(rawUrl)) return null;
  return {
    url: trimTrailingSlash(rawUrl),
    password: asTrimmedString(oai.proxy_password),
  };
}

function substitutePresetParamText(ctx: StContext | null, value: string): string {
  if (value.length === 0) return '';
  try {
    if (ctx !== null && typeof ctx.substituteParams === 'function') {
      const rendered = ctx.substituteParams(value);
      if (typeof rendered === 'string') return rendered;
    }
  } catch {
    // 宏替换失败时退回原文
  }
  return value;
}

/**
 * 解析连接预设绑定的酒馆代理预设：酒馆不向扩展暴露代理预设列表（仅存根设置与 openai.js 模块变量），
 * 只有该连接处于激活态时 `oai_settings.reverse_proxy / proxy_password` 才已应用对应代理。
 * 解析期已把「未激活 / 地址非法」写入 issue fail-fast，这里仅做请求期防御性复核。
 */
function resolveProfileProxy(
  preset: StApiPresetInfo,
  oai: Readonly<Record<string, unknown>>,
  selectedProfile: string,
): { url: string; password: string } | null {
  if (preset.proxyName.length === 0) return null;
  const spec = ST_COMPATIBLE_SOURCES[preset.source];
  if (spec?.proxy !== true) return null;
  if (selectedProfile.length === 0 || selectedProfile !== preset.presetId) {
    throw new Error(
      `API 预设「${preset.presetName}」绑定了酒馆代理预设「${preset.proxyName}」，但该连接当前未激活，无法解析代理配置`,
    );
  }
  const rawUrl = asTrimmedString(oai.reverse_proxy);
  if (!isHttpUrl(rawUrl)) {
    throw new Error(
      `API 预设「${preset.presetName}」绑定的酒馆代理预设「${preset.proxyName}」地址为空或格式不正确，请更新该代理预设`,
    );
  }
  return { url: trimTrailingSlash(rawUrl), password: asTrimmedString(oai.proxy_password) };
}

/**
 * 选择代发请求使用的 fetch：优先宿主窗口 fetch（保留第三方桥接并随宿主发送同源 cookie/CSRF），
 * 请求使用相对路径 `/api/backends/chat-completions/generate`，与 chat-sidecar-storage 一致。
 */
function resolveBridgeFetch(win: Window | null, explicit?: typeof fetch): typeof fetch {
  if (explicit !== undefined) return explicit;
  try {
    const env = resolveHostEnvironment(win ?? undefined);
    if (typeof env.hostWindow.fetch === 'function') {
      return env.hostWindow.fetch.bind(env.hostWindow);
    }
  } catch {
    // 跨域或宿主探测失败时继续回退当前窗口 fetch
  }
  try {
    if (win !== null && typeof win.fetch === 'function') return win.fetch.bind(win);
  } catch {
    // 忽略受限窗口 fetch 读取异常
  }
  if (typeof globalThis.fetch === 'function') {
    return globalThis.fetch.bind(globalThis);
  }
  throw new Error('当前环境缺少可用的 fetch 实现');
}

function parseBridgeRequestBody(body: BodyInit | null | undefined): Record<string, unknown> {
  if (typeof body !== 'string') {
    throw new Error('复用酒馆 API 预设时仅支持 JSON 字符串请求体');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error('复用酒馆 API 预设时请求体不是合法 JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('复用酒馆 API 预设时请求体必须是 JSON 对象');
  }
  return { ...(parsed as Record<string, unknown>) };
}

/** 酒馆 `forwardFetchResponse` 不复制上游 Content-Type；流式响应补回 SSE 头，保证导演引擎按增量流解析。 */
function ensureBridgeStreamResponse(response: Response, streaming: boolean): Response {
  if (!streaming || !response.ok || response.body === null) return response;
  const contentType = response.headers.get('content-type') ?? '';
  // 酒馆转发流式响应时常丢失 Content-Type；但显式 application/json 表示上游忽略了 stream，
  // 保留该头让导演引擎走 JSON 解析分支，不能强行当 SSE 读取。
  if (/text\/event-stream|application\/json/iu.test(contentType)) return response;
  const headers = new Headers(response.headers);
  headers.set('content-type', 'text/event-stream; charset=utf-8');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function explainRejectedBridgeResponse(response: Response): Promise<Response> {
  if (response.ok) return response;
  try {
    const copy = response.clone();
    const text = await copy.text();
    const parsed: unknown = JSON.parse(text);
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).error === true
    ) {
      const record = parsed as Record<string, unknown>;
      const originalMessage =
        typeof record.message === 'string' && record.message.trim().length > 0
          ? `（酒馆返回：${record.message.trim().slice(0, 200)}）`
          : '';
      return new Response(
        JSON.stringify({
          error: {
            message: `酒馆 API 预设拒绝了本次请求（HTTP ${response.status}）${originalMessage}：请检查所选预设的 API 源、密钥、模型是否有效，以及该源是否支持导演所需的 tools/stream 参数`,
          },
        }),
        { status: response.status, headers: { 'content-type': 'application/json' } },
      );
    }
  } catch {
    // 非 JSON 错误体保持原样交给上层
  }
  return response;
}

export interface CreateStApiBridgeFetchOptions {
  readonly win?: Window | null;
  /** 选中的酒馆 API 预设 ID（`main` 或连接配置 id），默认主 API。 */
  readonly presetId?: string;
  /** 非桥接请求（如 PRTS 检索/目录加载）回退使用的 fetch。 */
  readonly fallbackFetch?: typeof fetch;
}

export function isStBridgeEndpoint(url: string): boolean {
  return url.startsWith(ST_BRIDGE_API_BASE);
}

/**
 * 构造导演专用 fetch：命中占位 Base 时改发酒馆后端 `/api/backends/chat-completions/generate`，
 * 其余 URL 原样回落，避免影响资料检索与静态资源请求。
 * 默认使用宿主窗口 fetch + 相对路径，保证 iframe 场景携带酒馆同源会话与 CSRF cookie，
 * 并保留宿主已安装的第三方 fetch 桥接（不做包装剥离）。
 */
export function createStApiBridgeFetch(options: CreateStApiBridgeFetchOptions = {}): typeof fetch {
  const win = options.win ?? (typeof window !== 'undefined' ? window : null);
  const sendFetch = resolveBridgeFetch(win, options.fallbackFetch);
  const presetId = options.presetId ?? ST_MAIN_API_PRESET_ID;
  let snapshot: {
    readonly preset: StApiPresetInfo;
    readonly oai: Readonly<Record<string, unknown>>;
    readonly selectedProfile: string;
  } | null = null;

  // 同一楼层多轮 agent loop 共用一份配置快照，避免中途改预设/删预设导致换源或换模型
  const loadSnapshot = (): {
    readonly preset: StApiPresetInfo;
    readonly oai: Readonly<Record<string, unknown>>;
    readonly selectedProfile: string;
  } => {
    if (snapshot !== null) return snapshot;
    const preset = resolveStApiPreset(win, presetId);
    if (!preset.available || !preset.bridgeSupported || preset.issue !== null) {
      throw new Error(preset.issue ?? '所选酒馆 API 预设不可用');
    }
    const runtime = readStConnectionRuntimeContext(getStContext(win));
    snapshot = { preset, oai: { ...runtime.oai }, selectedProfile: runtime.selectedProfile };
    return snapshot;
  };

  const bridgeFetch = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!isStBridgeEndpoint(rawUrl)) {
      return sendFetch(input, init);
    }
    if (typeof input !== 'string') {
      throw new Error(
        '复用酒馆 API 预设时仅支持字符串 URL 的 (url, init) 调用，不支持 Request/URL 对象',
      );
    }

    const { preset, oai, selectedProfile } = loadSnapshot();
    const ctx = getStContext(win);
    const requestBody = parseBridgeRequestBody(init?.body);
    const payload: Record<string, unknown> = {
      ...requestBody,
      model: preset.model,
      chat_completion_source: preset.source,
      stream: requestBody.stream === true,
    };
    // 酒馆后端按白名单重建上游请求体，不转发 stream_options：
    // 经酒馆代发拿不到 usage chunk，token 用量统计不可用（诊断面板已显式标注）；
    // 同时部分 API 源会忽略 reasoning_effort 等仅少数源映射的参数。
    delete payload.stream_options;

    const applyCustomFields = (): void => {
      payload.custom_url = preset.customUrl;
      const includeHeaders = resolveSubstitutedPresetString(ctx, preset.customIncludeHeaders);
      if (includeHeaders !== undefined) payload.custom_include_headers = includeHeaders;
      const includeBody = resolveSubstitutedPresetString(ctx, preset.customIncludeBody);
      if (includeBody !== undefined) payload.custom_include_body = includeBody;
      const excludeBody = resolveSubstitutedPresetString(ctx, preset.customExcludeBody);
      if (excludeBody !== undefined) payload.custom_exclude_body = excludeBody;
      if (preset.customPromptPostProcessing.length > 0) {
        payload.custom_prompt_post_processing = preset.customPromptPostProcessing;
      }
      if (preset.customAuth !== null) {
        payload.custom_auth = preset.customAuth;
      }
    };

    const applyAdditionalParameters = (): void => {
      if (preset.additionalParameters === null) return;
      const substituted: Record<string, string> = {};
      for (const [field, value] of Object.entries(preset.additionalParameters)) {
        substituted[field] = substitutePresetParamText(ctx, value);
      }
      payload.additional_parameters = substituted;
    };

    if (preset.kind === 'profile') {
      if (preset.secretId.length > 0) {
        payload.secret_id = preset.secretId;
      }
      if (preset.source === 'custom') {
        applyCustomFields();
      } else if (preset.profileApiUrl.length > 0) {
        if (preset.source === 'zai') payload.zai_endpoint = preset.profileApiUrl;
        else if (preset.source === 'siliconflow') {
          payload.siliconflow_endpoint = preset.profileApiUrl;
        } else if (preset.source === 'minimax') payload.minimax_endpoint = preset.profileApiUrl;
      }
      const proxy = resolveProfileProxy(preset, oai, selectedProfile);
      if (proxy !== null) {
        payload.reverse_proxy = proxy.url;
        if (proxy.password.length > 0) payload.proxy_password = proxy.password;
      }
      applyAdditionalParameters();
    } else {
      if (preset.source === 'custom') {
        applyCustomFields();
      }
      const extraField = MAIN_SOURCE_EXTRA_FIELDS[preset.source];
      if (extraField !== undefined) {
        const extraValue = asTrimmedString(oai[extraField]);
        if (extraValue.length > 0) payload[extraField] = extraValue;
      }
      const proxy = resolveMainProxy(preset.source, oai);
      if (proxy !== null) {
        payload.reverse_proxy = proxy.url;
        if (proxy.password.length > 0) payload.proxy_password = proxy.password;
      }
      applyAdditionalParameters();
    }

    const headers: Record<string, string> = {
      ...readStRequestHeaders(win),
      'Content-Type': 'application/json',
    };
    const response = await sendFetch(ST_BRIDGE_GENERATE_PATH, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      ...(init?.signal === undefined ? {} : { signal: init.signal }),
      cache: 'no-store',
    });
    return explainRejectedBridgeResponse(
      ensureBridgeStreamResponse(response, payload.stream === true),
    );
  };

  return bridgeFetch as typeof fetch;
}
