# 酒馆 API 预设复用：本地真源联调验证记录

> 性质：真实 SillyTavern 实例（非 mock 宿主）上的只读契约与 UI 实测记录，与 `st_api_preset_contract.md` 配套。
> 脱敏说明：不含本机绝对路径、密钥、上游地址与自定义模型代称；全程未向上游真实 API 发起扣费请求（外发请求均被本地路由拦截或指向不可达本地端口）。

## 1. 实测环境

- SillyTavern 本地实例（CSRF 保护开启，主 API 为 `custom` OpenAI 兼容源，已配置自定义模型与密钥）。
- 以酒馆助手脚本包形式导入本插件，运行时宿主模式为 `iframe-penetrated`，页面无 `pageerror` / `console.error`。
- 浏览器驱动使用系统自带 Chromium 内核，遵守零下载红线。

## 2. 运行时字段真源

| 数据 | 真实来源 | 实测结论 |
| --- | --- | --- |
| 主 API 协议类型 | `SillyTavern.getContext().mainApi` | 为 `openai`；聊天补全源由 `chatCompletionSettings.chat_completion_source` 决定（本次为 `custom`） |
| 主 API 设置 | `SillyTavern.getContext().chatCompletionSettings` | 读取到运行时 `custom_model` / `custom_url`；该对象是浏览器内存真源，可能与磁盘 settings.json 的保存值不同，插件读取运行时值正确 |
| 连接预设列表与激活态 | `SillyTavern.getContext().extensionSettings.connectionManager` | 字段名为 `extensionSettings`（非 `extension_settings`）；本次实例 `profiles` 为空，内存模拟新增预设后刷新列表可见 |
| CSRF 头 | `SillyTavern.getContext().getRequestHeaders()` | 返回 `X-CSRF-Token`，宿主窗口 `fetch` + 相对路径可正常通过酒馆鉴权 |

## 3. UI 实测

- 「API 连接配置」仅含「酒馆API配置」「自定义」两按钮，无说明注释。
- 切到「酒馆API配置」后下拉框只有「酒馆主API」，`border-radius: 0px`；刷新图标按钮在下拉框右侧，红绿灯在刷新键右侧同一行，正常态无文字。
- 主 API 配置完整时绿灯（`配置正常`，无 issue）；把运行时 `custom_model` 临时清空并点刷新后变红灯，下方显示「酒馆主 API 源「自定义 OpenAI 兼容接口」尚未选择模型，请先在酒馆里选好聊天补全模型。」；恢复后点刷新回到绿灯。
- 内存新增连接预设并点刷新后，下拉框立即出现新预设项。

## 4. 代发请求与错误链路实测

- 真实发起 `playFloor` 时，桥接命中 `/api/backends/chat-completions/generate`（同源解析），带 `X-CSRF-Token`，无 `Authorization`；请求体含 `chat_completion_source: 'custom'`、`model` 为运行时有效预设模型、`custom_url`、`stream: true`，且不含 `stream_options`。
- 状态条与「开始调用 AI 导演」日志均显示有效预设模型，未出现额外的「使用酒馆 ... 代发导演请求」文案。
- 用不可达本地端口替换 `custom_url` 进行真实服务端联调：酒馆接受 payload 并返回 HTTP 502 `{"error":{"message":"Connection refused: ..."}}`，而非 schema 拒绝；导演引擎与状态条保留完整上游错误原文（「剧场导演失败：导演接口返回 HTTP 502：Connection refused: ...」），日志同步记录失败，未退化为笼统的 Bad Gateway。
- 诊断快照的 `director` 段包含「传输通道」说明（无 token 用量统计、部分源忽略 `reasoning_effort`、酒馆附加参数会覆盖导演请求参数）。

## 5. 未覆盖项

- 真实上游密钥成功返回 SSE / JSON 的完整扣费链路（本次按零扣费原则全部拦截或指向不可达地址）。
- 托管 `custom_auth` 信封、代理预设激活态、连接预设 `custom-connection` 快照在真实酒馆中持久化的端到端场景。
