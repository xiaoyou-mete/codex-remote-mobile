# 本机协议验证记录

最新的 [原生桌面连接实验](desktop-attach.md)使用独立的桌面副本和 Unix WebSocket。下文保留真实会话的只读查询、MCP 审批和两个 App Server 的对照实验。[当前架构](../README.md)只通过 API 获取会话数据。[此前的 Companion 实验](native-desktop.md)已停用。

## 观察到的环境

| 项目 | 本机结果 |
| --- | --- |
| 系统 | macOS 27.3，arm64 |
| 桌面应用 | `/Applications/ChatGPT.app`，标识 `com.openai.codex`，版本 `26.1218.51550`（构建号 48034） |
| 桌面应用随附的 CLI | `codex-cli 0.180.0-alpha.5.1` |
| 测试运行时 | Node.js 26.14.0，无 npm 依赖 |
| `codex app-server daemon version` | 默认控制套接字 `~/.codex/app-server-control/app-server-control.sock` 不存在 |
| 桌面进程检查 | 当时没有发现可接入的公开 App Server TCP 监听或具名控制套接字 |

公开的 [CLI 命令](https://learn.chatgpt.com/docs/developer-commands)支持把终端连到指定的服务，不能据此推断桌面应用也已经连到它。当前未确认桌面提供受支持的共享配置。社区有[桌面单独使用 stdio 的报告](https://github.com/openai/codex/issues/41014)、[共享实例后桌面工具失效的报告](https://github.com/openai/codex/issues/47425)和[外接服务的功能请求](https://github.com/openai/codex/issues/40134)。这些是其他版本的用户报告，无法替代本机验证。

## 1. 真实桌面会话的只读查询

[只读探针](native-api.mjs)启动一个独立的 `codex app-server --stdio` 子进程，使用当前用户的 Codex 环境。探针不访问会话文件、数据库或凭据。它通过 `initialize` 和 `initialized` 握手，调用 `thread/loaded/list`、`thread/read`、`thread/turns/list`、`thread/items/list`，不调用 `thread/resume`，不向会话发送内容或审批结果。

```sh
# 在 Codex 任务中默认取 CODEX_THREAD_ID
node research/native-api.mjs 50
# 终端内可显式传入目标会话的 UUID 或官方会话链接，替换下面的占位符
node research/native-api.mjs 20 'codex://threads/<UUID>'
```

采样间隔约 1 秒。探针在内存中取最新一轮和最近 16 个条目，以轮次 ID、可见条目 ID 和完成时间识别变化，仅输出分类、状态及统计。此方法会遗漏窗口之外的记录和同一条目的纯文本增量，不能用来计算逐字延迟。

| 同一条正在执行调研的原生会话 | 结果 |
| --- | --- |
| 桌面宿主内置的 `read_thread` 工具 | 两次只查状态，确认为同一会话，返回 `active`。此工具依赖宿主提供的权限 |
| 独立 App Server | 采样前后均未在本实例加载该线程。返回 `notLoaded`，最新一轮显示 `interrupted` |
| 50 秒内的记录 | 51 次采样，9 次检测到变化。观察到 `agentMessage`、`commandExecution`、`fileChange`、`mcpToolCall`、`webSearch` 等类型 |
| 当前线程相关的通知与服务端请求 | 0 次推送，0 次请求。该测试没有刻意触发真实审批，挂起审批的对照见第三节 |

这证明另一个进程可以通过公开 API 看到更新后的记录。桌面宿主内置工具仅用于本次对照。[官方文档](https://learn.chatgpt.com/docs/app-server)也区分只读查询和加载线程。产品界面应显示最后同步时间，保留“运行状态未知”。禁止用该快照判断任务已完成。

## 2. 受信任的 MCP 工具钩子

```sh
node research/probe.mjs --mcp-lab
```

临时配置使用本机模拟模型、独立的 MCP HTTP 服务和真实 Codex App Server。脚本仅在临时目录定义并信任本次测试的三个钩子。新会话使用 `approvalPolicy: on-request` 和 `approvalsReviewer: user`。模拟模型请求执行 `/usr/bin/true`，两次测试均拒绝，未批准任何命令。未安装到桌面或接入真实手机。

两轮均依次收到 `PreToolUse`、`PermissionRequest` 和 `Stop`，会话和轮次 ID 一一吻合。对命令审批还校验了 `tool_name`、`tool_input.command`、`tool_input.description` 和 `cwd`。这里的 `cwd` 是会话目录，服务端仍须确认具体操作的执行上下文。

| 模拟手机行为 | 验证结果 |
| --- | --- |
| 立即拒绝 | MCP 返回 `deny`，拒绝理由出现在下一次模拟模型请求中。原客户端未收到重复审批 |
| 未回应 | MCP 服务自行等待 700 ms 后在超时前返回 `{}`。原客户端收到审批，明确拒绝，命令状态为 `declined` |

此处测试的是应用主动交回决定，未模拟进程崩溃。该方法只作用于[受支持的新请求](https://learn.chatgpt.com/docs/hooks#permissionrequest)。[MCP 工具钩子](https://learn.chatgpt.com/docs/hooks#mcp-tool-hooks)要求已经连上 MCP 服务。真实桌面的自动审核策略未改动，不能据此假设人工放行可用。

## 3. 同一实例与不同实例的审批和追问

### 实验方法

在项目根目录运行以下命令。需要 PATH 中有 Codex CLI 和支持自定义 WebSocket 请求头的 Node.js，本次使用 Node 26。实验约 10 至 15 秒，需要允许进程临时监听本机回环地址。

```sh
codex --version
node --version
node --check research/probe.mjs
node research/probe.mjs --api-queue
```

[脚本](probe.mjs)在临时目录里单独设置 HOME、CODEX_HOME 和工作目录，只使用合成文本。两个真实的 Codex App Server 进程使用启用令牌认证的 `127.0.0.1` 随机端口，模型由本机模拟 Responses 服务代替。脚本不需要用户密钥、现有对话或真实模型调用。测试配置仅为隔离线程指定人工审核和只读沙箱。模拟模型请求对无副作用命令 `/usr/bin/true` 进行审批，测试客户端只返回拒绝。正常退出或断言失败后脚本关闭本次子进程并清理临时目录。

```text
客户端 A ─┐
          ├─ 实例 1（持有测试线程）─┐
客户端 B ─┘                        ├─ 相同的临时 CODEX_HOME
客户端 C ─── 实例 2 ────────────────┘
追问由客户端 C 通过实例 2 的 JSON-RPC 提交
```

### 实测结果

| 验证点 | 观察 |
| --- | --- |
| A 在实例 1 发起任务，B 仅查看 | B 在 `thread/loaded/list` 找到相同线程。`thread/read` 后尚未收到审批 |
| B 在命令已等待审批时加入 | `thread/resume` 返回 `active / waitingOnApproval`。B 收到与 A 相同请求 ID、线程、轮次和操作的待处理请求 |
| C 在实例 2 查看同一任务 | `thread/read` 显示 `notLoaded`。本次 `thread/turns/list` 显示 `interrupted`，仅能读到用户消息。此时 A 和 B 仍在等待审批 |
| C 尝试恢复 | 等待审批时和本轮结束但实例 1 仍持有线程时，均收到 `-32600 … already has an active writer` |
| B 拒绝 | A 和 B 都收到 `serverRequest/resolved`。命令结果为 `declined`，模拟模型继续回复，两端收到文本增量和 `turn/completed`。本轮状态为 `completed` |
| C 在第一轮完成后再看 | 快照包含用户消息、命令、助手消息，状态为 `completed` |
| C 通过 JSON-RPC 排队追问 | C 在握手中启用 `experimentalApi`，调用 `thread/queue/add`。本次从提交到收到入队回执 22 ms，到实例 1 发出下一轮 `turn/started` 共 9481 ms。实例 2 仍未加载该线程 |
| 早期 CLI 对照 | 不带参数执行脚本，改用 `codex queue`。三次测得 9475 ms、9492 ms、9486 ms |
| B 直接控制下一轮 | `turn/start` 后，`turn/steer` 返回相同轮次 ID。`turn/interrupt` 后两端都收到 `interrupted` |

**对产品的影响**

1. 单独启动另一个实例能读出部分历史，但在本次实验中无法判断活跃任务的真实状态。不能将查询快照当成实时状态，也不能在遇到写锁时强行接管。
2. 审批结论和对话轮次结局应分开展示。一次命令被拒绝后，助手仍能正常结束该轮。
3. 排队追问有额外等待。[当前版本的跨进程队列检查](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/ext/queue/src/service.rs#L144-L155)使用 10 秒定时器。测量包含轮询等待和客户端的采样开销，结果仅反映此次轮询位置。实验没有测量手机网络延迟或原生桌面唤醒。

同版本官方测试覆盖[跨进程写锁](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server/tests/suite/v2/thread_resume.rs#L572-L659)和[挂起的命令及文件审批重放](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server/tests/suite/v2/thread_resume.rs#L6074-L6320)。本机脚本只测了命令拒绝分支。协议升级后，建议先用下面的命令查看装机版本类型，再重新运行实验。

```sh
schema_dir="$(mktemp -d)"
codex app-server generate-ts --experimental --out "$schema_dir"
```

## 仍需端到端验证

- 实验中的 A 和 B 是协议客户端。没有接管当前桌面聊天、安装插件、修改 Hook 信任设置或执行真实放行。原生界面与插件之间的线程定位、原生审批路由、文件权限、后台会话唤醒仍需逐项复测。
- 本节测试使用本机令牌 WebSocket。Unix socket 的测试详见[原生桌面连接实验](desktop-attach.md)。已登录原生输入框的人工审批测试也在该文档中记录。手机 HTTPS、二维码、证书信任、文件预览、应用启停与后台推送均未部署。
- 复测桌面兼容性时，先创建无敏感内容的测试线程，仅通过已公开或用户配置的共享端点检查 `thread/loaded/list`。在确认线程由该实例持有后，才用 `thread/resume` 订阅并核对事件。没有端点就保留受限模式，避免对真实聊天做写入实验。
- 手机实测应覆盖锁屏、断网、Wi-Fi 切换、重复点击与电脑同时响应。优先确认拒绝和撤销即时生效，再测试仅限一次的人工同意。
