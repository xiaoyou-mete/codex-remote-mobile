# Codex 插件与开源远控项目对照

## 官方插件能力

当前 Codex 的插件包可以包含 Skills、MCP Server、MCP App UI 和生命周期 Hooks。MCP Server
适合连接外部服务、提供工具和返回结构化数据。MCP App UI 可以作为侧栏或会话面板打开。
插件包由 Codex 管理安装和启用，MCP Server 的进程由 Codex 运行时管理。

公开插件接口没有暴露以下能力。

- 读取当前 Desktop 内部 App Server 的事件总线
- 获取 `managerUtility`、`MessagePort` 或 `control.openClient()`
- 订阅所有原生线程的 `turn/*`、`item/*` 事件
- 接管已经发给 Desktop 窗口的审批请求
- 注册一个随 Desktop 启动、独立于某次工具调用的 LAN HTTP/WebSocket 监听器

因此，插件可以提供一个内嵌的手机控制页面和配对工具，但它无法只靠公开插件 API 接管当前
正在使用的原生 Desktop 会话。

## 与 Antigravity Sidecar 的差异

Antigravity 的 sidecar 是宿主级后台进程能力。插件在 `sidecars/` 中声明
`sidecar.json` 后，Antigravity App 可以在插件启用时启动进程、按配置重启崩溃进程，并在
插件禁用时停止进程。Sidecar 只对全局插件生效，工作区插件不会运行 sidecar。

Codex Plugin Creator 当前没有 `sidecars/` 或等价的常驻进程声明。最接近的能力是本地 stdio
MCP Server，它在 MCP 客户端初始化时启动，当前版本实测发生在线程创建或恢复阶段。插件启用
和 Desktop 图标启动都不会直接拉起 MCP Server。`SessionStart` Hook 属于会话生命周期，也
没有提供应用级启动回调。

因此反重力的实现可以把 Bridge 作为宿主托管的 sidecar。Codex 可以把 Bridge 打包进本地
MCP Server，用户无需手动启动，但它的生命周期仍绑定 MCP 连接。要达到 sidecar 同样的行为，
Codex 需要新增宿主托管的 background process 能力，或提供由 Desktop 管理的本地 broker。

参考

- [Antigravity Sidecars](https://antigravity.google/docs/sidecars/)
- [Antigravity Plugins](https://antigravity.google/docs/plugins/)

本机做了一个只写临时 NDJSON 日志的插件探针。插件安装并启用后，单独启动 App Server
没有创建 MCP 进程。创建线程时，Codex 发出 `mcpServer/startupStatus/updated`，随后拉起
插件进程并报告 `ready`。App Server 退出时，插件进程收到 stdin EOF 并退出。公开插件机制
因此可以承载 Bridge 子进程，当前触发点属于线程的 MCP 初始化，表现为按需启动。

官方文档

- [Plugin architecture](https://developers.openai.com/plugins/concepts/plugins)
- [Plugin Extensions](https://developers.openai.com/plugins/build/extensions)
- [MCP server and UI quickstart](https://developers.openai.com/plugins/build/app-quickstart)

## 开源项目对照

### dreamingboat/codex-lan-companion

工作区中的 [codex-lan-companion](../codex-lan-companion) 是“接管已打开 Desktop 会话”路线。
它通过 Desktop 私有 IPC 和本地状态读取会话，再用浏览器页面提供扫码、消息、审批和资源预览。
项目文档明确标注这些接口是私有实现细节，版本升级时需要重新适配。它没有使用公开插件
API，也没有通过 App Server `MessagePort` 注册第二客户端。

### coronanimo/CodexLAN

已克隆到 [CodexLAN](../CodexLAN)。它是一个独立 LAN Web 服务，核心代码在
`CodexLAN/server/codex-client.mjs`。服务启动自己的
`codex app-server --listen stdio://` 子进程，用 JSONL 连接、订阅事件、提交审批和维护线程。
它适合“手机控制由服务创建的 Codex 会话”，不会加入已经由 Desktop 创建的 stdio 会话。
项目目标平台是 Windows。

### Cheaux/codex-remote

[Codex Remote](https://cheaux.github.io/codex-remote/) 使用 Codex 官方 managed remote service
和手机 ChatGPT 的配对流程。它参考了官方远控的配对方式，连接路径仍然经过官方远程服务，
没有提供局域网直连当前 Desktop 会话的接口。

### MatrixCoreX/codex-remote-terminal

[Codex Remote Terminal](https://github.com/MatrixCoreX/codex-remote-terminal) 用 PTY 包装一个
新的 Codex CLI 进程，提供手机浏览器终端。它没有连接 Desktop App Server，也没有原生审批事件。

## 对当前需求的结论

需求中的“插件随 Codex 启动、手机页面内嵌、实时查看原生任务、接管原生审批、保持原生输入
习惯”需要两个能力同时成立。

1. 插件需要一个受信任的本地服务生命周期。
2. 这个服务需要从 Desktop 主进程获得 `control.openClient()`。

公开插件机制只覆盖第一部分的一部分，当前版本也没有承诺插件进程在 Desktop 启动时自动
常驻。第二部分完全没有公开出口。

可行性排序如下。

| 路线 | 当前会话接管 | 随 Codex 启动 | 公开兼容性 | 结论 |
| --- | --- | --- | --- | --- |
| 纯 MCP 插件和 MCP App | 否 | 只保证插件运行时 | 高 | 适合独立控制台，不能满足原生会话接管 |
| 插件 + 独立 LAN broker + 新 App Server | 否 | 可由 broker/LaunchAgent 保证 | 高 | 适合新会话，改变任务归属 |
| 私有 Desktop IPC + LAN 页面 | 是 | 可用 LaunchAgent 保证 | 低 | 当前版本最接近目标，升级需适配 |
| Desktop 官方扩展出口 | 是 | 可由 Desktop 管理 | 最高 | 需要官方提供第二客户端 broker 或插件权限 |

后续实现应把插件作为安装、配置和页面入口，把“原生会话接管”单独视为 Desktop 连接层。
在官方没有开放连接层之前，继续扩大 MCP 工具或 Hooks 无法补出实时事件和已弹审批的权限。
