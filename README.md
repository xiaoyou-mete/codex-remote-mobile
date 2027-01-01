# Codex 局域网手机遥控

**[同一进程双通道实测](research/dual-api.md)** 自编译测试版保留原生 stdio，并用额外的 Unix API 接入手机网关。消息、挂起审批重放和 Bridge 崩溃测试通过。自编译版无法加载原生桌面工具，未用于日常启动。

**[日常启动和故障隔离验证](research/launch-recovery.md)** 菜单栏助手运行时，照常打开 Codex 即可自动连接独立只读 API。默认不分享会话。实时控制仅在隔离副本中验证，转发进程在消息中途退出可能丢失数据。

**保留原生输入框，只通过 API 获取会话数据。** 这台 Mac 上有两种情况。正在运行的日常桌面使用独立 stdio，没有发现能供新客户端加入的监听地址。另开的隔离原生桌面可以在启动时通过 `CODEX_APP_SERVER_WS_URL` 指向共享 App Server，直连客户端能加入同一实例、接收实时输出和挂起审批。详见[原生桌面连接验证](research/desktop-attach.md)。

**[第一版 Bridge 和手机网关](bridge/README.md)已实现。** 在项目根目录执行以下命令，打开终端给出的临时链接即可在 Mac 上试用[手机页面](bridge/preview.png)。

```sh
cd bridge
npm ci --ignore-scripts
npm run demo
```

演示使用本机 Codex App Server、模拟模型和临时会话。网关只通过 API 获取会话和审批，不解析本地会话文件、数据库或登录凭据。局域网访问需要指定内网地址和手机信任的证书。未修改日常桌面配置或部署常驻服务。下文包括[早期协议实验](research/verification.md)和后续设计，实际已交付的功能以[运行说明](bridge/README.md)为准。

**[Mac 菜单栏助手](bridge/macos/README.md)已完成本机验证。** 日常桌面可通过独立 API 查看已选择的会话快照。排队追问默认关闭，已在隔离会话验证。原生桌面启动、退出和手机网关回收已用临时副本验证，日常实例的实时审批仍未接通。默认应用包只开本机访问，未安装登录项。

**[原生 stdio 接入新实验](research/stdio-bridge.md)** 在隔离原生副本中，Bridge 与桌面共用同一条 App Server 协议连接。手机尺寸浏览器已验证流式追问和取消待审批。桌面工具列表前后均为 47 个，实际回读了测试会话状态。此实验需要在副本启动时接入，未部署到日常进程。

## 官方远控如何接入

[官方远控说明](https://learn.chatgpt.com/docs/remote-connections)介绍了设备配对和安全中继。按本机 CLI 版本 `0.180.0-alpha.5.1` 的开源实现，Mac 上的 App Server 会建立[出站 WebSocket 连接](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server-transport/src/transport/remote_control/websocket.rs#L1419-L1459)。[远控传输协议](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server-transport/src/transport/remote_control/protocol.rs#L96-L191)为 JSON-RPC 消息标记客户端、流和序号，并处理确认、心跳与分片。

```text
Mac 原生界面 ── 本地通道 ──┐
                          ├── 同一个 App Server ── 运行中任务、事件和待审批请求
手机官方客户端 ── 安全中继 ──┘
```

关键在于[远控连接被登记为客户端](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server-transport/src/transport/remote_control/client_tracker.rs#L176-L252)，与本地传输[共用同一实例的事件入口](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server/src/lib.rs#L818-L894)。[审批](https://learn.chatgpt.com/docs/app-server#approvals)由服务端向客户端发起，客户端对仍待决的请求 ID 返回决定。仅凭对话 ID 无法向另一个进程提交决定。

同版本[实验接口](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server-protocol/src/protocol/common.rs#L1292-L1333)中，`remoteControl/enable`、`disable`、`status/read`、`pairing/start`、`pairing/status`、`client/list`、`client/revoke` 用于管理官方远控。配对响应包含配对码、环境 ID 和有效期，未提供本地浏览器可连接的地址。未找到为当前桌面进程动态追加 LAN 监听、接入第三方远控客户端或自选局域网中继的公开接口。这里仅分析公开的主机侧代码，未对官方手机客户端抓包。

## 这台 Mac 上能做到什么

| 目标 | 验证结果 | 适用范围 |
| --- | --- | --- |
| 中途查看当前任务 | 50 秒内用 `thread/turns/list`、`thread/items/list` 等查询 51 次，检测到 9 次记录变化，包含命令、文件修改和消息。收到 0 次相关推送 | 真实桌面会话，只读快照。9 表示相邻采样不同的次数 |
| 判断运行状态 | 桌面内置工具报告 `active`，独立进程同时报告 `notLoaded`，最新一轮为 `interrupted` | 真实桌面会话。禁止用这个快照发出完成或中断通知 |
| 从另一进程追问 | 实验性 `thread/queue/add` 用时 22 ms 返回入队，原实例约 9.48 秒后开始下一轮 | 隔离测试中原实例空闲且仍持有线程。无法保证即时插话 |
| 处理后续命令审批 | 受信任的 `mcp_tool` Hook 收到命令、理由和会话目录。模拟拒绝生效，模拟手机超时后原客户端收到审批 | 隔离测试，采用人工审核策略。未测试真实放行，不能回溯处理已有弹窗 |
| 逐字推送、接手待审批、中断 | 两个客户端接入同一实例时全部验证通过。独立实例 `thread/resume` 收到 `-32600` 写入冲突 | 隔离测试。当前桌面实例还缺少公开接入点 |
| 让原生桌面使用指定的服务 | 临时启动的原生客户端通过 Unix WebSocket 连上共享服务，确认同一线程的等待审批状态和解除后的空闲状态 | 仅试验性启动选项。没有改动正在运行的用户实例 |
| 已登录原生输入框发起审批 | 用户在临时原生窗口发送带编号消息。直连客户端通过 `thread/resume` 收到待审批请求，未确认拒绝生效 | 临时 App Server 强制 `on-request + user`。最终条目状态和原生弹窗消失没有在窗口关闭前单独核验 |

## 推荐架构

```text
手机 Safari / Chrome ── 同源 HTTPS（SSE / POST）── Mac 网关
                                                    ├── Unix WebSocket → 共享 App Server（启动时接入）
                                                    ├── stdio → 独立 App Server（只读快照、可选排队）
                                                    ├── 本机 MCP 服务 ← 桌面受信任的 Hooks（可选）
                                                    └── 本机管理界面（二维码、选择线程、撤销设备）
```

手机到网关的通信走局域网。模型请求仍走 Codex 已配置的模型服务。只有网关的 HTTPS 入口绑定选定的局域网地址。手机锁屏后，网关保持上游连接，遇到断连立即撤销待审批操作。Mac 休眠或网络隔离时显示离线。第二节的共享实例用于说明完整控制所需的条件，日常使用不要求从 CLI 或另一个面板启动对话。

本机已登录测试证明共享服务的协议链路可行。它没有证明 `CODEX_APP_SERVER_WS_URL` 是官方稳定配置，也没有证明所有桌面内置 MCP 工具会在 Unix 连接上可用。当前临时服务的 `codex_app` 状态是 `disabled`，工具数为 0。桌面宿主 MCP 绑定只在 stdio 连接中注入，[对应源码](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server/src/message_processor.rs#L442-L447)说明共享服务不能直接当成原生桌面的无损替代。

### 1. 在 Codex 里显示配对和任务面板

官方 [MCP Extensions](https://developers.openai.com/plugins/build/extensions) 支持全局侧栏 `global` 和会话侧面板 `thread`。可从[官方示例 Bits & Bolts](https://github.com/openai/mcp-extensions/tree/main/plugins/bits-and-bolts)起步。给 MCP 工具注册 UI 资源时可使用如下元数据，实际可将两个入口分成两个工具。

```json
{
  "_meta": {
    "ui": { "resourceUri": "ui://lan-companion/panel" },
    "openai/ui": { "entrypoints": [{ "type": "global" }, { "type": "thread" }] }
  }
}
```

- **全局侧栏**展示网络状态、配对二维码、复制链接、已配对设备及撤销操作。
- **会话面板**展示可分享的任务，提供“在手机和电脑上继续”的入口。按[规范](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#thread-entrypoint)，打开入口时工具参数为 `{}`。应给出明确的任务选择和确认，不假定自动得到当前线程 ID 或全局消息读取权。
- 可用[手动安装的本地插件](https://developers.openai.com/plugins/build/plugins)打包 MCP 服务和 Hooks。用户需要在桌面设置中审核并信任 Hooks。实际面板能否出现在本机版本、所用工作区和本地插件来源中，仍需装载示例验证。若入口不可用，菜单栏可提供同一组管理功能。
- 不把配对链接发给模型、写进对话或作为普通工具的文本结果。管理操作必须校验本机授权。工具对模型隐藏只改善展示，不能用作鉴权。

**[MCP 扩展插件](plugin/README.md)已按本节实现。** 全局侧栏和会话面板由一个本地插件提供，手机网关和 App Server 托管在独立的外挂 Bridge 进程里，由插件 MCP 进程通过本机 IPC 和心跳租约控制，默认不监听。配对链接的密钥和六位配对码都只在 Mac 面板内生成，服务端只收到摘要；手机扫码或打开链接会直接配对，链接失效时可在手机页输入桌面端显示的配对码。`0.3.0` 增加了 macOS 桌面 stdio 转发器（`npm run desktop:install` 安装 `cli-shim` 和 LaunchAgent）：桌面启动的 `codex app-server` 经 `observer.mjs` 透传 stdio，Bridge 通过仅当前用户可访问的 `observer-<pid>.sock` 加入同一个 App Server，按线程 `watch` 授权转发事件和审批，手机可直接查看并继续桌面已打开的会话；未安装转发器或转发连接不可用时自动回退到插件自有 App Server。面板在模拟宿主和真实 Chrome 中验证过点击流程，并已在本机真实 Codex 桌面应用中安装跑通（面板、外挂 Bridge 启停/重启/退出、真实 App Server、配对与撤销、关闭清理、带 shim 的桌面共享会话）；普通桌面启动所需的 LaunchAgent 写入在本环境中被沙箱拒绝，需在普通终端执行一次 `npm run desktop:install` 并重启 Codex。实体手机、内网证书和真实模型任务尚未验证。

### 2. 共享 App Server（原生副本已连接；插件 0.3.0 通过桌面 stdio 转发器接入日常实例）

Mac 测试副本启动时，通过仅对该进程生效的 `CODEX_APP_SERVER_WS_URL` 连接 Unix WebSocket。新加入的 API 客户端直接连接同一服务，验证 `thread/loaded/list` 和 `thread/read` 后再执行 `thread/resume`。这个设置只影响新启动的进程。已登录测试确认能收到实时事件和待审批请求，但没有证明所有桌面内置 MCP 工具在 Unix 连接上可用。日常应用不设置全局变量，不自动迁移或重启。`CODEX_APP_SERVER_WS_URL` 目前属于桌面构建的启动实现细节，不是官方 App Server 文档承诺的重定向接口。

优先使用 [Codex App Server](https://learn.chatgpt.com/docs/app-server) 的双向 JSON-RPC。仅由网关控制时直接启动 `codex app-server --stdio`。希望电脑终端也能直接加入时，改用位于用户专属目录的 Unix socket，目录权限设为 `0700`。例如在同一用户下用两个终端连接同一个新实例。

```sh
# 终端一。只在要启动独立服务时执行
mkdir -p -m 700 "$HOME/.codex-lan"
codex app-server --listen "unix://$HOME/.codex-lan/app.sock"

# 终端二。让 CLI 连接上面的同一实例
codex --remote "unix://$HOME/.codex-lan/app.sock"
```

Unix socket 上使用 WebSocket Upgrade 握手，stdio 使用逐行 JSON。上述命令不会让已打开的桌面应用自动改连该服务。正式实现由助手管理进程，避免每次手机刷新就启动一个新实例。官方将部分传输和接口标为实验性，需按装机版本生成及校验类型。

插件 `0.3.0` 选择了另一条接入路径：不重定向桌面到新服务，而是在桌面与真实 CLI 的 stdio 之间挂一个转发器（`CODEX_CLI_PATH` → `cli-shim` → `stdio-launch` + `observer.mjs`），保留桌面原有 App Server 实例和全部内置工具，只旁路转发授权线程的事件与审批。详见 [plugin/README.md](plugin/README.md) 与 [plugin/HANDOVER.md](plugin/HANDOVER.md)。

| 手机动作 | 网关与 Codex 的交互 |
| --- | --- |
| 首次连接 | `initialize` → `initialized`，以服务端版本和协商能力启用功能 |
| 选择已有任务 | `thread/loaded/list` 确认实例，`thread/read` 只读，`thread/resume` 加入已授权的运行线程。用 `thread/turns/list`、`thread/items/list` 分页补历史 |
| 发起或追问 | `thread/start`、`turn/start`。运行中用 `turn/steer` 并带 `expectedTurnId`，停止用 `turn/interrupt` 并带 `turnId` |
| 观察执行 | 合并 `item/agentMessage/delta`、`item/started`、`item/completed`、`item/commandExecution/outputDelta`、`turn/plan/updated`、`turn/diff/updated`。只展示客户端可见且已授权的内容 |
| 处理审批 | 分别识别 `item/commandExecution/requestApproval`、`item/fileChange/requestApproval`、`item/permissions/requestApproval`。用户问题 `item/tool/requestUserInput` 单独渲染 |
| 收尾 | `serverRequest/resolved` 清理待办。按 `item/completed` 判断操作结果，按 `turn/completed` 的 `completed`、`failed`、`interrupted` 区分本轮结局 |

**审批必须保留原始上下文。** 网关缓存上游连接代次、线程、轮次、JSON-RPC 请求 ID 与原始请求，手机提交决定时仅使用网关分配的一次性操作 ID。展示完整命令、工作目录、原因和范围，文件修改展示差异。首版只开放原请求允许的单次决定，权限申请按所请求的子集和当前轮次返回。信息不全、特殊人工复核和 MCP 授权等请求留给有资格的电脑客户端。独占 stdio 时，原生桌面不会自动接手。助手必须提供本机待办界面，确实无法处理时按协议明确拒绝或取消并提示原因。保留既有沙箱和审核策略。

同一请求只提交一次。电脑先处理就立刻撤掉手机卡片，过期操作返回冲突。`resolved` 也可能代表请求已清掉，不能据此显示“已批准”。重连后重新核实待办，禁止重放审批。参见[审批协议](https://learn.chatgpt.com/docs/app-server#approvals)和[该版本的请求处理代码](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server/src/outgoing_message.rs#L756-L799)。

### 3. 保留桌面原生输入框的用法

- **选择会话**　在本机选择并授权，使用 `thread/list` 或[官方会话链接](https://learn.chatgpt.com/docs/reference/commands#deep-links)中的 UUID。会话链接只负责定位，手机仍需独立配对。桌面内部的 `read_thread` 工具用于对照，不作为第三方网关依赖。
- **查看进度**　通过一个长连接调用 [App Server](https://learn.chatgpt.com/docs/app-server) 的 `thread/read`、`thread/turns/list` 和 `thread/items/list`。按线程、轮次、条目 ID 合并变更并分页补齐，手机端显示采样时间。只查询用户选中的任务，页面关闭后降低频率。该路径不订阅原实例。不要根据 `notLoaded`、`interrupted` 或一段时间没有新记录推断任务结束。
- **事件提醒**　可选安装 [MCP tool hooks](https://learn.chatgpt.com/docs/hooks#mcp-tool-hooks)，由用户在桌面审核和信任。Codex 通过已连接的本机 MCP 服务直接传递指定字段。`PreToolUse` 提供工具开始提示，`Stop` 表示本次输出停止，后续仍可能续跑。只在拿到可靠终态的情况下发送成功、失败或取消通知。未连接 MCP 服务时仍可查看快照，界面提示事件提醒不可用。
- **追问**　仅对单独授权的会话启用实验性 `thread/queue/add`。传入 `threadId`、随机 `clientUserMessageId` 和文本 `input`。只在确认入队后显示“已排队”，原实例接收后再显示“已开始”。[当前版本的跨进程队列](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/ext/queue/src/service.rs#L144-L155)按 10 秒周期检查。提交结果不明时不要自动重发，未加载的会话不承诺唤醒。
- **后续审批**　[PermissionRequest](https://learn.chatgpt.com/docs/hooks#permissionrequest) 可在部分普通审核开始前同步调用 MCP 服务。只向配对并授权的在线设备展示，手机等待时限必须短于 MCP 和 Hook 超时。未作决定时返回 `{}`，立即作废手机卡片，走原审批流程。测试仅覆盖人工审核模式下的命令拒绝与交回原审批。已弹出的请求没有这个入口。当前环境使用自动审核，[官方测试](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/core/tests/suite/hooks.rs#L3236-L3376)表明直接放行会取代自动审核。保留原有审核策略，不向手机开放该操作。
- **能力降级**　没有授权、上下文不完整、缺少可靠的原始请求或上游版本不匹配时，隐藏对应的控制按钮。禁止通过复制登录态、修改桌面应用、私有 IPC 或解析底层会话数据补全能力。

### 4. 扫码、复制链接和局域网安全

1. **先解决 HTTPS。** 有域名时，建议使用内网 DNS 将专用子域名解析到 Mac 内网地址，用 [DNS-01](https://letsencrypt.org/docs/challenge-types/#dns-01-challenge) 申请受信证书，无需把服务端口开放到公网。没有域名时可使用[本地 CA](https://caddyserver.com/docs/automatic-https#local-https)，手机需事先安全安装并信任该 CA，[iOS 还需手动开启 SSL 信任](https://support.apple.com/en-us/102390)。不要求用户忽略证书告警。访客 Wi-Fi 的设备隔离可能阻断直连。
2. **一次性票据和桌面配对码。** Mac 上点击配对，面板生成 32 字节安全随机数作为链接密钥（90 秒有效）和六位配对码（10 分钟内有效）。二维码和复制按钮共用 `https://<内网主机>/#pair=<票据>`，扫码或打开链接直接配对，服务端只保留摘要并原子消费，重复、过期均拒绝。链接失效时，在手机配对页输入桌面端显示的六位配对码仍可配对；配对码连续 5 次输错作废，并限制同一来源的失败次数。[URL 片段](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment)不随最初的 HTTP 请求发送，但剪贴板和截图仍可能泄漏它。面板提示链接和配对码等同于控制权，首次授权时请在 Mac 上核对设备列表。
3. **设备可撤销。** 用 `__Host-` 前缀的 [Secure、HttpOnly、SameSite=Strict Cookie](https://developer.mozilla.org/en-US/docs/Web/Security/Practical_implementation_guides/Cookies) 维持会话，设置 `Path=/` 且不设 Domain。配对设备默认拥有控制和审批权限，服务端按设备、线程授权。支持空闲过期、撤销后立即断流、停止订阅。对写操作校验 Host、Origin、CSRF 令牌，限速并做幂等。见 [OWASP 授权建议](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)及 [CSRF 防护](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)。
4. **缩小接口。** 不把 App Server 直接暴露给手机，不转发任意 RPC、Shell 或本机路径，也不向浏览器返回 Codex 凭据。绑定指定网卡，限制来源网段，切换网络后重新核验。二维码本地生成，页面资源不依赖外部 CDN，敏感响应使用 `Cache-Control: no-store`。日志仅留审计元数据。

### 5. 手机界面、预览和通知

- **任务页**只列已授权对话，先放待审批，再列运行中和最近完成。详情页固定显示状态、最后同步时间和连接情况。命令输出默认折叠，保留完整审批上下文。底部仅显示有权使用且已验证的动作。无法确定实时状态时明确标记“进度快照”。
- **事件同步**用一条带递增序号的 [SSE 连接](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)下发经过筛选的事件。写操作用 POST。Wi-Fi 切换或页面恢复时按上次序号补发，缓存缺失则重新拉快照并核对待办。禁用代理缓冲。手机断开不终止 Codex 任务。
- **产物预览**　首版只展示 API 已返回并获准分享的差异、纯文本和净化后的 Markdown。图片和 PDF 只使用明确授权的资源 API 提供的内容。若只返回文件路径则显示“暂不可预览”。禁止浏览器提交任意本机路径，HTML/SVG 等主动内容不直接执行。
- **纯局域网通知**页面在前台时即时提示待审批、完成、失败和中断。锁屏或切后台后浏览器可能暂停连接，无法承诺系统通知。恢复时补发仍有缓存的事件，缓存失效后只能恢复已保存的历史。
- **可选后台推送**需要受信任 HTTPS、Service Worker 和用户授权。[iOS/iPadOS 16.4 起](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)需添加到主屏幕后由用户点击授权。标准 [Web Push](https://developer.mozilla.org/en-US/docs/Web/API/Push_API) 依赖浏览器厂商推送服务，苹果设备使用 APNs。只发“有任务需要处理”等通用提醒，不推送正文、审批链接或密钥。回到局域网后再取详情。

### 6. 随桌面应用启停

建议用 Swift 菜单栏助手，通过 [SMAppService](https://developer.apple.com/documentation/servicemanagement/smappservice) 注册用户登录项。监听[应用启动](https://developer.apple.com/documentation/appkit/nsworkspace/didlaunchapplicationnotification)和[退出](https://developer.apple.com/documentation/appkit/nsworkspace/didterminateapplicationnotification)，注册后立即核对 [NSWorkspace.runningApplications](https://developer.apple.com/documentation/appkit/nsworkspace/runningapplications)，按本机实测标识 `com.openai.codex` 匹配，避免依赖应用显示名称。

- 桌面进程存在且用户开启手机访问时，才启动网关的局域网监听。关闭窗口不等于应用退出。
- 桌面进程退出、崩溃或用户关闭分享时，立即关闭监听和手机连接，销毁待兑换票据。只管理自己创建的子进程，共用的 daemon 不停止。若自有任务仍在执行，保留无局域网监听的本地运行进程，等待完成或在电脑端处理。
- `SessionStart` 和 `SessionEnd` 对应会话，登录项对应用户登录。两者都不能单独作为桌面应用启停信号。

## 建议实施顺序

| 阶段 | 验收条件 |
| --- | --- |
| 保留原生输入框 | 任务在桌面输入框发起，验证手机扫码后查看 API 快照、预览授权差异和标注最后同步时间。已用本机网关验证原生会话只读快照。实体手机扫码待测 |
| 验证原生审批 | 隔离测试已通过。在用户安装并信任钩子后验证桌面新请求的前置提醒和超时回退。没有权威的审批通道时不展示批准按钮。若未来可连接原生服务，需通过同一线程的待审批重放和双端解除测试 |
| 验证安全和恢复 | 第二次兑换、撤销后重连、越权读会话、越权预览、跨站提交、重复审批一律失败。锁屏恢复不重复提交。桌面退出后手机端口关闭 |
| 验证延迟与通知 | 在同一 Wi-Fi 下分别测手机到网关往返、事件到渲染、点击到审批解除的中位数和 P95。与官方路径做同任务对照，模型生成耗时单列。最后再决定是否启用外部推送 |

## 值得对照的现成项目

- [Codex LAN Companion](https://github.com/dreamingboat/codex-lan-companion/blob/main/README.zh-CN.md) 最接近“操控已打开的 Mac 桌面会话”，包含扫码、审批卡片和图片视频预览。作者写明首版验证的是 `26.601.21317`，依赖私有 IPC 和本地存储。与本机版本不同，默认 HTTP 和启动期访问码也需重新评估。
- [Ike-li/codex-mobile](https://github.com/Ike-li/codex-mobile) 适合参考受控任务的移动 UI、审批、PWA 和协议兼容测试。其标准链路使用独立 stdio App Server，共用历史不能保证同一运行实例。
- [OpenAI Bits & Bolts](https://github.com/openai/mcp-extensions/tree/main/plugins/bits-and-bolts) 适合先验证内嵌面板。它是扩展示例，远控逻辑需要自行实现。

[原版 Companion](codex-lan-companion/README.zh-CN.md) 与[早期测试](research/native-desktop.md)仅作历史对照，当前方案不运行也不依赖它们。其他项目仅核对公开说明。

**[官方 Daemon 与 Remote Control 验证](research/daemon-remote-control.md)** 官方 Daemon 可以启动，但当前桌面仍使用独立 stdio。官方 Remote Control 连接云端安全中继，没有本地 LAN 传输入口。
