# 酒馆聊天补全代发与 API 预设复用契约调研

> 性质：面向「AI 导演复用酒馆 API 预设」功能的只读契约核实笔记，依据 SillyTavern `release` 分支前端/后端实现与连接配置扩展。
> 适用范围：`src/adapters/st-api-preset.ts` 的预设解析、鉴权信封构造与 `/api/backends/chat-completions/generate` 代发桥接。

## 1. 代发请求契约

- `POST /api/backends/chat-completions/generate` 由酒馆服务端按白名单重建发往上游的请求体，未知字段会被丢弃；`stream_options` 不会转发到上游，因此经酒馆代发的导演请求拿不到 usage chunk，无法统计 token 用量。
- 酒馆响应转发不复制上游 `Content-Type`；桥接在流式成功响应缺少该头时补回 `text/event-stream`，但对显式 `application/json` 的响应必须保留原头（兼容忽略 `stream` 的反代），否则导演引擎会把完整 JSON 误当空 SSE 流。
- 接口使用相对路径 `/api/backends/chat-completions/generate` 并配合宿主窗口 `fetch` 调用，以携带酒馆同源会话 cookie 与 `X-CSRF-Token`，同时保留宿主已安装的第三方 fetch 桥接；酒馆助手 iframe（`about:srcdoc` 等）场景下不能依赖 iframe 自身 `location` 拼接绝对地址。

## 2. 密钥与 API 源

- 非自定义源密钥由服务端按 `reverse_proxy ? proxy_password : readSecret(SECRET_KEYS.X, secret_id)` 解析；连接预设的 `secret-id` 原样透传为 `secret_id`，留空则使用该源当前激活密钥。
- 自定义源（custom）前端需下发 `custom_auth` 信封，来源为 `oai_settings.custom_provider_state.active`（主 API）或连接预设的 `custom-connection` 原子快照；信封只含 `{ version: 1, auth, credential }`，credential 内只有密钥类别引用、Secret ID 与 API 根地址，不含密钥值。
- 仅支持 OpenAI 兼容协议的源可复用；Claude / Gemini / Vertex AI / Cohere / Mistral 等非 OpenAI 协议源不适用。
- 端点变体字段：`zai_endpoint`、`siliconflow_endpoint`、`minimax_endpoint` 与 `workers_ai_account_id` 需原样透传；Workers AI 主 API 必须填写 Account ID，连接配置无法保存 Account ID。
- `custom_prompt_post_processing`：主 API 路径按酒馆前端行为原样透传；连接快照校验语义会把 legacy `claude` 归一为 `merge`，两条路径与酒馆各自实现保持一致。

## 3. 托管自定义连接的参数校验

酒馆后端在自定义源携带 `custom_auth` 信封时执行额外校验，失败返回 400 `CUSTOM_AUTH`：

- `custom_include_headers`、`custom_include_body`、`custom_exclude_body` 必须为合法 YAML；本扩展在解析期只做保留头与内部元数据键的预校验，语法合法性仍以酒馆后端为准。
- 托管连接（credential 模式非 `legacy-custom`）的 `custom_include_headers` 不得包含 `authorization` / `proxy-authorization` / `x-api-key` / `api-key` / `cookie` / `set-cookie`，且 header 类型鉴权不得与 `auth.name` 重名。
- `custom_include_body` 顶层键不得包含 `custom_auth` / `custom_provider_state` / `custom-connection` / `credential` / `secret_id`（legacy 与托管连接均拦截）。

## 4. 附加参数（Additional Parameters）

- 非 custom 源：主 API 读取 `oai_settings.additional_parameters[source]`，连接配置读取 `additional-parameters` 的 JSON 字符串，下发为 `additional_parameters`（三段 YAML 文本，含宏替换）。
- custom 源不使用 `additional_parameters`，沿用 `custom_include_*` / `custom_exclude_body`。
- 后端最后应用附加参数：`include_body` 可覆盖导演请求的 `temperature` / `max_tokens` 等参数，`exclude_body` 可删除字段（包括 `tools` / `messages`）；属于酒馆原生行为，诊断信息中已提示用户。

## 5. 代理预设

- 代理预设保存在根设置 `settings.proxies`，运行期存在酒馆前端模块级变量中；既不写入 `oai_settings`，也未通过 `getContext()` 暴露给扩展。
- 只有某个连接预设处于激活态时，酒馆才会把其绑定的代理应用到 `oai_settings.reverse_proxy / proxy_password`。因此扩展无法在连接未激活时解析任意代理预设内容，只能在解析期标记配置异常（红灯）并提示先激活该连接，避免请求期意外直连或抛错。

## 6. 状态与错误

- 主 API 不是聊天补全、主 API 类型缺失、源非 OpenAI 兼容、缺模型、缺自定义地址、托管鉴权信封无效、保留头/metadata 键违规、Workers AI 缺 Account ID、代理不可解析等，均在解析期写入 `issue`，供 UI 红绿灯与导演启动 fail-fast 使用。
- 酒馆返回 `{ error: true, message }` 时保留原始 `message` 摘要（截断至 200 字符），便于定位密钥、模型或参数问题。
- 信封对象含密钥引用与 Secret ID（无密钥值），仅用于桥接内部请求体，不写入日志、诊断或持久化设置。
