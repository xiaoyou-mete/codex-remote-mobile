# Desktop 未公开 RPC 与连接复用验证

环境是 macOS、ChatGPT Desktop `26.1218.102019`、CLI `0.180.0-alpha.5.1`。本记录只读取 `/Applications/ChatGPT.app` 安装包，并结合此前临时 `CODEX_HOME` 隔离窗口测试。没有修改日常应用或配置。

## 找到的内部复用接口

Desktop 的 `app-server-host` utility process 使用 Electron `MessagePort` 与主进程通信。主进程内的 `managerUtility` 暴露两个内部方法。

```text
managerUtility.openConnection(hostId, desktop)
managerUtility.admit(token, context, managerSettings)
```

`openConnection` 创建 `MessageChannelMain`，向 utility process 发送：

```text
{ type: "open-connection", hostId }
```

`admit` 向同一个 utility process 发送带 token 的：

```text
{ type: "admit", token }
```

它返回一个内部 control 对象。这个对象包含：

```text
control.openClient()
control.openCloudThreadDeletion()
```

`openClient()` 会在同一个 control target 上打开一个新的 RPC client。Desktop 内部的搜索、窗口投递、SSH 恢复和部分后台服务都使用这个方法。这是实际存在的连接复用机制。

## 为什么插件拿不到

这个接口的传输层是主进程和 Electron utility process 之间的 `MessageChannelMain`。它没有 TCP 端口、Unix socket、HTTP 路由或 WebSocket URL。`app-server-host` worker 的入口只接受以下内部消息。

```text
bootstrap
open-connection
connection-window
admit
retire
renderer
revoke
```

插件进程由 Codex 以 MCP Server 子进程启动，使用 stdin/stdout MCP 通道。MCP 初始化结果中没有 `managerUtility`、`openClient`、`MessagePort` 或 App Server host token。MCP App iframe 的 `window.openai` bridge 也没有这些对象。

Desktop 另有 `application-websocket-preload.js`。它只在主进程发送私有 `codex:application-websocket` 事件并转移一个 `MessagePort` 时建立 WebSocket bridge。这个事件没有注册为插件能力，也没有向 MCP App 暴露。

## 隔离验证

此前的临时窗口测试确认官方 Desktop 在普通、`CODEX_APP_SERVER_USE_LOCAL_DAEMON=1` 和显式 `CODEX_APP_SERVER_WS_URL` 配置下都没有把日常 host 连接到外部 Daemon。原生进程仍是独立 stdio App Server。

随后对插件 MCP 进程进行事件观察。

| 能力 | 隔离结果 |
| --- | --- |
| 插件启动 MCP 进程 | 成功 |
| 插件工具调用 | 成功，并收到当前 `threadId` |
| 插件获取 Desktop host token | 没有 |
| 插件收到 `MessagePort` | 没有 |
| 插件调用 `control.openClient()` | 没有可调用对象 |
| 插件收到原生 `turn/*`、`item/*` 事件 | 没有 |
| 插件收到原生审批请求 | 没有 |
| 插件进程崩溃影响原生任务 | 没有 |

因此可以确认 Desktop 内部确实存在“第二逻辑客户端”的实现，但它只在 Desktop 主进程和 utility process 内部使用。隔离副本没有可由插件或普通本地进程调用的注册入口。

## 结论

这次发现缩小了实现缺口。实现手机端实时事件和审批接管只需要把内部 `control.openClient()` 通过受控本地 API 转发出来，协议本身已经具备复用能力。当前版本缺少的是授权出口和生命周期绑定。

可以支持该功能的最小官方改动是新增一个受权限保护的本地 broker，完成以下工作。

1. 在 Desktop 创建 `managerUtility` 的第二个 client。
2. 用一次性 token 或 Unix socket 权限把 client 交给插件后台。
3. 让 broker 转发 App Server RPC、通知和审批响应。
4. 随 host manager 关闭时撤销 token，避免残留连接。

直接从插件调用现有内部对象仍不可行。为保留可回滚性，本轮的注入只写入隔离副本，日常安装包仍保持原样。

## 隔离副本 MessagePort bridge 试验

为了验证连接逻辑而不碰日常应用，复制了完整 Desktop 到
`isolated/ChatGPT-Bridge.app`。隔离副本中的 `app.asar` 保留原始副本
`Contents/Resources/app.orig.asar`，并只在 `managerUtility.admit()` 成功后调用
`control.openClient()`。调试 bridge 使用临时 Unix socket，提供以下行协议。

```text
hello
request { id, method, params }
subscribe { methods, threadId }
approval { id, method, threadId, requestId, decision | response }
close
```

补丁脚本和静态检查分别见 `research/isolated-bridge-patch.py` 与
`research/desktop-hidden-rpc-probe.mjs`。静态检查确认了 `MessageChannelMain`、
`admit`、`openConnection`、`openClient` 以及 worker 的 `MessagePort` 转移链路。

macOS 没有成功启动复制出来的 bundle。直接执行和 `open -n` 的一次尝试报告
`nice(5) failed: operation not permitted`。清理复制元数据并做临时 ad-hoc 签名后，进程停在
`_dyld_start`，仍然没有创建 socket。启动尝试只针对隔离副本，日常
`/Applications/ChatGPT.app` 没有写入。

协议回放还覆盖了审批方法。`item/commandExecution/requestApproval` 会调用
`replyWithCommandExecutionApprovalDecision(threadId, requestId, decision)`，文件修改、权限、
用户输入和选项选择分别映射到 Desktop 已有的对应 `replyWith...` 方法。回放结果为
`hello=true`、`request=true`、`event=true`、`approval=true`，并记录了
`["t1", 42, "decline"]` 的命令审批调用。

## 同一 App Server 协议的双客户端验证

由于 bundle 启动被 macOS 拒绝，使用临时本地 App Server fixture 验证了同一连接语义。
fixture 不调用真实模型，也不使用用户会话。第一个 client 创建线程并触发命令审批，第二个
client 连接同一 Unix socket，执行 `thread/loaded/list`、`thread/resume`，订阅事件并通过
`respond()` 回答第一个 client 的审批请求。

结果如下。

```json
{
  "secondClientConnected": true,
  "loaded": true,
  "initialApproval": "item/commandExecution/requestApproval",
  "sideApproval": "item/commandExecution/requestApproval",
  "declined": true,
  "sideEvents": ["item/started", "thread/goal/cleared", "item/commandExecution/requestApproval", "thread/status/changed", "item/completed", "item/agentMessage/delta", "item/completed", "turn/completed"]
}
```

这证明 App Server 的协议层支持第二 client 实时看到审批、状态变化、消息增量和完成事件，
并能提交审批决定。相同脚本连续重复五次都收到
`item/commandExecution/requestApproval`，并成功提交 `decline`。尚未证明的是当前已签名
Desktop bundle 会在外部进程提供这个 client，因为它目前只通过主进程内的
`managerUtility` 和 `MessagePort` 暴露。
