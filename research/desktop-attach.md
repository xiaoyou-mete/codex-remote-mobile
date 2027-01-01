# 原生桌面连接实验

环境为 macOS arm64、ChatGPT / Codex 桌面版 26.1218.51550，随应用提供的 CLI 为 0.180.0-alpha.5.1。这里分开验证两件事。第一，当前运行的日常实例是否有第二个客户端入口。第二，同一版本的原生桌面能否从启动时就连接一个可共享的实例。

**[原生 stdio 接入新实验](stdio-bridge.md)** 在隔离原生副本中，Bridge 与桌面共用同一条 App Server 协议连接。手机尺寸浏览器已验证流式追问和取消待审批。桌面工具列表前后均为 47 个，实际回读了测试会话状态。此实验需要在副本启动时接入，未部署到日常进程。

## 新版实测与菜单栏助手

更新到桌面版 `26.1218.102019` 后，CLI 仍为 `0.180.0-alpha.5.1`。默认控制套接字的版本检查和直连检查均返回 `ENOENT`。同时指定 `--stdio` 和 `--listen` 或重复指定 `--listen` 都被本机 CLI 拒绝。[官方传输说明](https://learn.chatgpt.com/docs/app-server)列出了可选择的连接方式。

- [守护进程对照](../bridge/integration/mac-desktop.mjs)在独立目录内提供临时控制地址，CLI 报告服务运行、两端版本一致。启动仅设置 `CODEX_APP_SERVER_USE_LOCAL_DAEMON=1` 的隐藏副本，8 秒内桌面新增连接为 0。不能据此断言所有配置都不会使用守护进程。
- 显式指定 `CODEX_APP_SERVER_WS_URL` 的对照副本建立了 1 条连接，查询到同一任务在等待审批。服务中 `codex_app` 工具数仍为 0。测试没有把此配置应用于日常桌面。
- [启停验证](../bridge/integration/mac-desktop.mjs)只跟踪临时副本。进程出现后网关配对并读到了原有待办。该副本退出后 SSE 断开、端口关闭，任务仍由原服务持有。日常进程号前后均为 47381。[本机启动器](../bridge/integration/mac-launcher.mjs)也已独立验证，在未选择会话时未监听 TCP 端口。
- [当前真实对话只读验证](../bridge/integration/mac-read.mjs)通过回环网关获取了两次新的 API 快照，包括助手消息、命令和文件变更。没有向本次对话发送消息或提交审批。
- [手机尺寸 Chrome 测试](../bridge/integration/mac-queue.mjs)验证只读限制和隔离任务排队。正常完成的会话两次约 12.2 秒看到回复。另一次在刚取消的会话中，排队后 30 秒内网页未观察到追问，原因未确定。不能保证任何一次入队的执行时间，也未对用户的日常任务进行写入测试。

以下为此前版本的实验记录。

## 当前日常实例

- 通过进程父子关系和标准输入输出类型确认本地桌面服务以默认 stdio 方式启动。其标准流是已经连接的匿名端点，未发现该服务提供的具名 Unix 控制套接字或 TCP 监听。
- `codex app-server daemon version`、`codex app-server proxy` 及[独立直连程序](native-attach.mjs)均在默认地址得到 `ENOENT`，后者在沙箱外复核了相同结果。探针没有自动创建新服务。没有把宿主内部的插件通信地址当成 App Server 接口。
- [同版启动逻辑](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server/src/lib.rs#L814-L894)在启动时选择本地传输。[proxy](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/cli/src/app_server_proxy.rs#L10-L42)只中继已有套接字的字节。没有找到为当前 stdio 进程动态添加共享监听的公开方法。
- 结论只适用于当前进程和装机版本。另起服务不能接管已有任务。真实桌面尚未直接接入，未对任何日常会话提交审批。

## 同版本原生桌面使用共享服务

使用系统的 `open -n` 启动独立桌面进程，进程专属的 `CODEX_HOME`、`CODEX_ELECTRON_USER_DATA_PATH` 和 `--user-data-dir` 均指向临时目录。`CODEX_APP_SERVER_WS_URL` 只给这个副本设置。未设置全局环境变量或改写应用。未复制登录信息。外部客户端使用 [App Server 协议](https://learn.chatgpt.com/docs/app-server)直连同一个 Unix WebSocket。

```text
原生桌面测试副本 → 测试用 Unix WebSocket 转发器 ─┐
                                                    ├─ 实例 1 → 本机模拟模型
发起任务的客户端 A、观察程序、审批客户端 B ─────────┘
对照客户端 C ───────────────────────────────────────── 实例 2
```

[测试转发器](desktop-lab.mjs)只在临时目录里使用，用于确认原生副本实际发送的 RPC 和收到的测试事件。只输出指定的方法名、返回状态以及与测试线程匹配的事件类型。没有代理日常应用的流量。独立观察程序和审批客户端不经过转发器。模型服务只在本机回环地址，测试命令为 `/usr/bin/true`，审批客户端只发送拒绝。

### 自动对照结果

| 场景 | 观察 |
| --- | --- |
| 先挂起审批，再通过[会话链接](https://learn.chatgpt.com/docs/reference/commands#deep-links)打开原生副本 | 原生副本握手成功，对目标 `thread/read` 返回 `active` 和 `waitingOnApproval`。外部拒绝后原生连接收到空闲状态，重新读取获 `idle` |
| 先打开原生副本，再由 A 触发审批 | 原生连接先看到 `idle`，随后收到 `active`、`waitingOnApproval` 和 `idle` 的状态通知 |
| 外部观察程序在审批挂起后直连 | 两次分别在 3 ms 和 7 ms 收到挂起的命令审批。模拟模型延后 600 ms 才结束，观察程序两次都在结束前约 600 ms 收到文本增量 |
| B 加入同一实例 | 核对请求 ID、轮次、线程和条目与 A 一致后拒绝。A 和 B 都收到 `serverRequest/resolved` 和 `turn/completed`，命令状态为 `declined` |
| 直连程序连到另一个实例 | 在 `thread/loaded/list` 即停下并报 `NOT_LOADED_HERE`。另一个专门的测试客户端强制调用 `thread/resume` 得到写入冲突 |

数字仅为同机测试样本，未测手机网络延迟。A 发起的任务在原生桌面只触发了查询和状态更新。原生副本没有主动 `thread/resume`，没有收到该任务的完整审批请求。这两个自动场景明确输出 `LIMITED` 并返回退出码 2，不能据此认定用户在原生窗口看见了弹窗。

### 原生输入框交互测试

第一次通过带有临时目录的新对话链接打开测试窗口。用户看到文件夹信任提示和新用户欢迎页。180 秒等待期内仅收到 `initialize`、`account/read` 和 `thread/list`，三个调用都成功。没有收到 `thread/start` 或 `turn/start`，模拟模型调用次数为 0。未触发命令审批，无法据此判断屏幕上是否出现审批卡片或手机回应后卡片是否消失。项目目录和登录状态均没有自动授权。

第二次先在临时服务中生成一条无敏感内容的测试会话，再让新桌面进程通过 `codex://threads/<UUID>` 打开它。原生副本成功调用 `thread/read`，确认同一线程为空闲。用户确认屏幕仍显示欢迎页或登录页。未收到该副本的 `turn/start`，预建会话后模拟模型新增调用为 0，未发送审批决定。没有以复制登录态或修改日常桌面配置的方式继续。

前两轮未完成原生输入框发起审批的验证。临时副本已退出，测试目录已清理，原桌面进程未重启。

### 已登录环境的真实原生输入框测试

使用当前 CLI 的 ChatGPT 登录启动临时 Unix App Server，独立原生窗口通过 `CODEX_APP_SERVER_WS_URL` 连接。用户在该窗口发送了两条编号测试消息，使用了真实模型服务。第一条测试中的 `/usr/bin/true` 执行完成，退出码为 0。

后一次测试在临时服务中指定 `approval_policy=on-request` 和 `approvals_reviewer=user`。编号 `LAN-88a4137fb408` 的任务进入 `waitingOnApproval`，第二个客户端通过 `thread/resume` 加入后收到了待审批请求。

**更正**　此前关于严格匹配并成功拒绝的结论缺少证据。自动校验未通过。随后在新连接上用之前观察到的数字 ID 2 尝试发送 `decline`，没有在该连接上重新核对待办，也没有采集到对应的 `serverRequest/resolved` 和命令终态。无法确认拒绝生效或原生界面撤掉了卡片。日常 Codex 配置没有改动。

### 新网关的隔离回归

[集成测试](../bridge/integration/real.test.mjs)使用临时的真实 Codex App Server、模拟模型和两个 API 客户端。网关仅用当前连接收到的请求 ID 回复，每个待办向浏览器分配一个随机 ID。测试核对任务发起端和网关两边的命令结果，覆盖取消本轮、单次允许固定的空操作、重复提交和电脑先处理。此测试未启动原生窗口。

## 复现与边界

在项目根目录使用 Node 26 和随应用提供的 Codex CLI。新增的 Unix 客户端使用锁定版本的 `ws`。前两项只连接已有地址。附带 `--observe` 会使用 [thread/resume](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server/README.md#L53-L61) 加入已加载且活跃的线程，持续 30 秒，只输出事件类型。它会成为协议客户端，不能保证跨请求检查与加入之间的状态不发生变化。探针不会自动处理任何真实审批。

```sh
npm ci --prefix research --ignore-scripts --no-audit --no-fund
node research/native-attach.mjs
node research/native-attach.mjs --observe '<已授权的线程 UUID>' '<现有 App Server 的 Unix 地址绝对路径>'
```

以下均为隔离实验。`--unix-lab` 不启动原生窗口。两项 `--desktop-lab` 启动隐藏的临时副本。`--interactive-lab` 会启动一个可见临时窗口，需要看到“这是本机隔离测试”的预建对话后，手动发送“局域网审批测试”。无须登录、修改权限或改动真实账户。若显示欢迎页或信任提示，保留原状，在终端等待超时或按 Ctrl+C 结束等待。程序只会在匹配临时实例、预期消息、测试模型、审批 ID、测试命令和原因后向测试请求返回拒绝。等待到期则清理副本。

```sh
node research/probe.mjs --unix-lab
node research/probe.mjs --desktop-lab
node research/probe.mjs --desktop-lab --before-turn
node research/probe.mjs --interactive-lab
```

`CODEX_APP_SERVER_WS_URL` 目前属于启动实现细节。它只能影响新启动的实例。已有[桌面内置工具失效报告](https://github.com/openai/codex/issues/47425)和[其他客户端任务刷新问题](https://github.com/openai/codex/issues/67574)。正式启用前还需要测试登录、桌面工具、自动审核、插件、重连、应用升级及退出行为。日常环境未设置该选项，没有部署常驻服务。
