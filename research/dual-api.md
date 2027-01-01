# 同一个 App Server 上的 stdio 与本地 API

测试对象是这台 Mac 上的桌面应用 `26.1218.102019` 和与内置 CLI 同版本的开源代码 `0.180.0-alpha.5.1`。双通道需要重新编译测试 CLI。没有替换应用内置文件、改写应用签名或注册登录项。

## 本机结果

**同进程双通道、实时消息和隔离故障验证通过。桌面工具兼容性验收未通过，未部署到日常启动。**

| 场景 | 观测 |
| --- | --- |
| 直接 stdio 组 | 测试进程 72841 收到 stdio 发起的审批。先写入下一条查询的前 31 字节，强制终止 Bridge，再写入剩余内容，原始请求获得完整响应。禁用附加接口和故意占用接口路径时 stdio 均可用。保持 API 已连接，关闭 stdio 后服务正常退出。 |
| 原生副本诊断组 | 启动观察器识别了临时应用。通过进程树核实 73249 属于该窗口，标准输入和输出均为已连接的管道或本地套接字。同一个进程另有独立 API。网关在显式选择测试线程前未启动。 |
| 挂起后才加入 | 浏览器显示测试命令。强制终止 Bridge 后原端仍报告等待审批，旧端口拒绝连接。重启后重新配对并取消本轮，发起端核对了相同请求的 resolved 事件、命令 declined 和轮次 interrupted。 |
| 消息与故障 | 手机追问获得 10 段文本。下一轮由原始测试客户端发起，浏览器在该轮结束前已渲染部分回复。此时终止 Bridge，两组均又收到 4 段文本。原会话完成该轮后，还成功执行了新一轮。分段数取决于模拟模型输出节奏。 |
| 桌面工具 | 自编译版报告 codex_app 的 MCP 握手在 discover 阶段关闭，线程级状态 failed，工具为 0。关闭附加入口后仍可复现。使用随应用提供的 CLI 跑原生 stdio 基线，前后均为 47 个工具，read_thread 可查到等待审批和恢复空闲。 |

桌面工具是独立的兼容性门槛。两份 CLI 的签名和构建方式有差异，仅凭现有证据不能确定握手失败原因。自编译调试版还产生了一个关于异常展开表大小的链接器警告。未尝试更改应用信任或签名。没有在日常应用内验证输入框发起、审批卡片消失或全部工具可用。实验不能保证所有故障都对桌面无影响。

## 连接方式

```text
原生窗口 ───── stdio ─────┐
                        ├─ 同一 App Server 进程 ── 本机模拟模型
手机浏览器 ── Bridge ─ Unix API ┘
```

[官方连接说明](https://learn.chatgpt.com/docs/app-server#protocol)列出了默认 stdio 和可选的 Unix 等传输方式。[对应版本的启动代码](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server/src/lib.rs#L859-L906)一次只选择一个本地入口。[实验补丁](../bridge/integration/dual-stdio.patch)在 stdio 分支中额外启动已有的 Unix WebSocket 接收器。两者向同一处理器投递事件，各有独立的客户端连接、写入队列和请求。Bridge 不读取或转发原生标准流。保留[原有的 stdio 关闭判断](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server/src/lib.rs#L1226-L1246)。

补丁仅在 macOS、测试开关开启且临时目录符合所有权和权限要求时创建 `side-<PID>.sock`。监听失败时保留 stdio。该入口使用完整的 App Server 协议，同一用户下能访问套接字的本地进程具有相应权限。手机配对只保护 HTTP 网关。实验只使用临时目录和模拟模型，禁止把这个入口直接暴露给局域网。

## 如何复现

需要 Apple Silicon Mac、Swift、Rust stable、Node.js、Chrome 和已安装的桌面应用。首次构建会下载同版源代码和依赖，在项目的 `bridge/.build/dual` 下编译。测试由 [dual.mjs](../bridge/integration/dual.mjs) 执行。

```sh
cd bridge
npm ci --ignore-scripts
npm run test:dual:control
npm run build:dual
npm run test:dual
npm run test:dual:diagnose
npm run test:stdio
# 以下两项为严格兼容性检查，当前会因缺少桌面工具而失败
npm run test:dual:baseline
npm run test:dual:desktop
```

- 对照组使用装机 CLI，仅开 Unix 服务，验证独立客户端的审批重放和故障隔离。
- 直接 stdio 组使用测试 CLI，测试程序扮演标准输入输出客户端。任务由 stdio 发起。检查禁用附加入口、绑定失败、请求只写入前 31 字节时 Bridge 退出、随后补齐请求，以及保留独立 API 时关闭 stdio。
- 原生桌面组用 Launch Services 打开独立的隐藏窗口。仅该进程使用临时配置目录和 `CODEX_CLI_PATH`。启动脚本用 exec 选择测试服务，不参与后续消息传递。通过 NSWorkspace 识别新进程，检查 API 所属进程与桌面进程的父子关系、标准流和桌面工具。严格模式要求 `read_thread` 可用。诊断模式允许在工具握手失败时单独测试消息和审批，通过独立 API 发起首轮任务，用 `thread/read` 核对状态。未在日常账号的输入框发送消息。
- `test:stdio` 和 `test:dual:baseline` 使用相同的旧版 stdio 测试程序，分别选择装机版和禁用附加 API 的自编译版。两个对照都在临时配置下运行。
- Unix 对照、直接 stdio 和桌面诊断三组均使用 390 × 844 的 Chrome 和回环网络。首次审批出现后才启动手机网关，在审批挂起和回复生成中分别强制终止网关进程。每次重启都要重新配对。审批操作只取消实验中的 `/usr/bin/true`。未操作真实用户审批。

## 启动边界

原应用使用自带 CLI。测试副本的进程环境通过[启动配置](https://developer.apple.com/documentation/appkit/nsworkspace/openconfiguration/environment)在启动前提供。正常点击图标时，菜单助手能收到[应用启动通知](https://developer.apple.com/documentation/appkit/nsworkspace/didlaunchapplicationnotification)，但不能借此给已经启动的应用追加 CLI 配置。未发现当前安装版本可从常规设置启用双通道的入口。没有设置用户全局的 CLI 覆盖、修改 Dock 或改动原应用包。

[菜单栏助手](../bridge/macos/README.md)的默认模式仍然是独立只读快照。明确指定 `--socket` 时，助手在发现应用后先初始化该接口。选择会话前不会启动手机网关。自动识别临时副本接口的逻辑仅在测试程序中。
