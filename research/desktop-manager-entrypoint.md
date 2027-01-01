# Codex Desktop App Server 管理器与插件入口

环境是 macOS、ChatGPT Desktop 26.1218.102019、CLI 0.180.0-alpha.5.1。本记录只分析安装包和隔离窗口，没有修改 /Applications/ChatGPT.app。

## 桌面管理器的实际结构

桌面应用的 App Server 管理器包含以下内部对象。

    WindowContext
      appServerConnectionRegistry
      hostAppServerManagers
      appServerManagersService
      local connection

本地 host 的连接流程会先选择 CLI 二进制和配置覆盖，然后在满足条件时检查以下条件。

- CODEX_APP_SERVER_USE_LOCAL_DAEMON=1
- 没有 CODEX_APP_SERVER_FORCE_CLI
- 没有 CODEX_CLI_PATH
- 没有额外 host 启动参数
- app-server daemon version 成功

满足条件时，桌面通过本地控制套接字创建 WebSocket 连接。否则创建一个新的 codex app-server 子进程，并把 stdio 作为该 host 的唯一传输。

桌面启动日常 Codex 时会为内置 codex_app 工具加入额外启动参数，例如：

    plugins.codex-app-tools@openai-bundled.mcp_servers.codex_app.enabled=true
    --plugin-mcp-launch-cwd ...

因此当前桌面会选择独立 stdio 路径。这个连接由桌面内部的 appServerConnectionRegistry 持有，没有向插件暴露。

## 插件能看到什么

本地插件由 Codex 作为 MCP Server 子进程管理。插件进程收到的是 MCP 的 initialize、tools/list、tools/call、resources/read 等消息。它没有桌面 appServerConnectionRegistry 引用，也没有一个通用的 appServer.sendRequest 插件 API。

MCP App 的 iframe 通过标准 MCP Apps bridge 与宿主通信。可用能力包括：

- 调用插件自己的 MCP 工具
- 读取插件自己的 ui:// 资源
- 发送 ui/message 到宿主聊天
- 更新模型上下文和显示模式

宿主内部确实维护一个 App Server 请求路由，包含 thread/read、thread/resume、turn/start、turn/interrupt、mcpServer/tool/call 等方法。但这条路由属于桌面内部 RPC，不是本地插件或 MCP App iframe 的公开通道。公开的 MCP App adapter 只转发 tools/list、tools/call 和 resources/read 到当前插件服务。

mcpServer/event/stream/start 也不能解决问题。它订阅的是某个 MCP Server 提供的事件流，事件方向是 MCP Server 到 Codex，不能订阅 Codex App Server 的 turn/*、item/* 或审批请求。

## 隔离窗口验证

在一个临时 CODEX_HOME 中启动官方受管 Daemon，然后打开三个隐藏桌面窗口。

| 窗口配置 | Daemon 新连接数 | 原生进程 |
| --- | ---: | --- |
| 普通启动 | 0 | 独立 codex app-server |
| CODEX_APP_SERVER_USE_LOCAL_DAEMON=1 | 0 | 独立 codex app-server |
| 显式 CODEX_APP_SERVER_WS_URL | 0 | 未形成可用原生工具会话 |

Daemon 自己的 Unix 控制套接字可被独立 App Server 客户端连接，但它是另一个服务实例。不能看到原生窗口的会话。

桌面进程的命令行实际包含内置工具启动参数，并且没有 --listen。这验证了桌面管理器选择 stdio 的条件。

此前的隔离插件测试还验证了：

- Codex 可以按需启动插件 MCP 进程
- 插件工具可以被当前线程调用
- threadId 会在桌面调用插件工具时传入
- 插件进程崩溃不会中断原生任务
- 插件可以渲染二维码面板
- 插件没有收到原生 App Server 的 turn/* 事件或审批请求

## 结论

当前版本没有发现允许第三方插件注册为原生 App Server 第二客户端的公开入口。

要实现手机端和桌面端完全相同的实时事件流，必须满足以下任一条件：

1. 桌面应用把日常 host 改为官方共享 Daemon，并把该服务的客户端连接授权给插件。
2. 桌面应用增加一个受支持的本地 App Server client API，让插件通过 host registry 注册第二连接。
3. 官方 Remote Control 增加本地中继或第三方客户端协议。

当前版本都没有满足。官方 Remote Control 默认连接云端安全中继：

    wss://chatgpt.com/backend-api/wham/remote/control/server

它不是插件可以直连的 LAN 地址。

因此没有把插件伪装成 MCP App client，也没有通过 Hooks 或本地文件补齐事件流。MCP Apps 适合做二维码面板，不能代替 App Server 第二连接。

补充的安装包深挖发现，Desktop 内部确实有 `managerUtility` 和 `control.openClient()`。它们通过主进程与 `app-server-host` utility process 之间的 Electron `MessageChannelMain` 复用连接。该接口没有本地监听端口，也没有插件可获得的 MessagePort 或 host token。详细记录和探针结果见 [Desktop 未公开 RPC 与连接复用验证](./desktop-hidden-rpc.md)。

