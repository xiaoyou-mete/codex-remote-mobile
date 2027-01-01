# 真实环境验证记录

验证对象是隔离目录 `research/external-bridge-probe`。所有 Desktop 验证均使用 `/private/tmp` 下的应用副本、临时 `CODEX_HOME` 和临时用户数据目录；没有安装到日常 Codex，没有修改 `~/.codex`，没有触碰 `/Applications/ChatGPT.app`，没有创建模型任务或发送模型请求。验证结束后应用副本、登录状态副本、临时配置和 Bridge 状态均已删除。

## 已通过

- macOS 原生 Unix Socket 多请求控制协议
- 真实 ChatGPT 应用包内 Codex CLI `0.180.0-alpha.5.1` 的 `app-server --stdio` 初始化
- MCP Server 启动外部 Bridge 并完成健康握手
- MCP `lan_gateway_start` 启动真实 App Server 和本机 HTTP 网关
- MCP `lan_gateway_stop` 关闭本机网关
- 回环网关完成一次配对兑换、本机六位确认和设备登记
- 强制杀掉 Bridge 后，控制器通过健康握手拉起新实例
- 强制杀掉 MCP 控制器后，Bridge 在心跳租约超时后清理状态文件并退出
- 真实 App Server 的 `mcpServerStatus/list` 显示插件已连接，15 个工具和 2 个 MCP App 资源可用
- 通过真实 App Server 的 `mcpServer/tool/call` 调用 `lan_status` 自动拉起 Bridge
- 通过真实 App Server 的 `mcpServer/resource/read` 读取 46 KB 配对面板 HTML，包含二维码和 Bridge 控制按钮
- 真实 Codex Desktop 隔离副本中打开全局 MCP App 入口并完成面板交互（见下一节）
- 局域网地址 + TLS 下的配对、Secure Cookie、手机 API 和设备撤销（见“局域网 HTTPS 验证”）

## 真实 Desktop MCP App 面板验证

隔离副本使用临时目录中的 ChatGPT 应用，Bundle ID 改为 `com.openai.codex.externalbridge.probe` 并做临时 ad-hoc 签名。用临时 `CODEX_HOME` 安装探针插件，复制当前登录状态到临时 `CODEX_HOME`，用户数据目录、插件 runtime 和配置都放在 `/private/tmp`。

实际启动方式：直接执行副本的 `Contents/MacOS/ChatGPT`，参数为 `--no-sandbox --user-data-dir=<临时目录> --remote-debugging-port=0`。沙箱内 Chromium 子进程无法初始化 sandbox，因此只在隔离副本上使用 `--no-sandbox`。通过同机回环 `http://127.0.0.1:<DevTools 端口>` 连接 CDP，用真实鼠标事件点击侧栏“更多”菜单中的 `lan_companion_panel` 入口。

验证结果：

- 全局入口 `lan_companion_panel` 出现在“更多”菜单中，`lan_companion_thread` 为会话入口。
- 面板在真实 Desktop 的 MCP App sandbox webview 中渲染；宿主日志显示 `sandbox_document_committed`、`widget_frame_committed`、`initializeMcpApp`，`initId` 一致。
- 启动时出现的一次 `mcp_app_sandbox.attach_unmatched` 对应预热的购买额度 webview（`about:blank?toUrl=/codex/purchase/credits`），不是配对面板；打开面板时没有出现该日志。
- 面板初始显示“手机访问已关闭”和“Bridge 已连接 · PID 56862”，随后实际点击交互：
  - **开启手机访问**：网关监听 `http://127.0.0.1:51532`；Bridge 子进程启动了独立的真实 `codex app-server --listen stdio://`（PID 59270，父进程为 Bridge PID 58883）。
  - **生成配对二维码**：面板出现二维码（552 个模块矩形）和一次性链接。
  - **配对确认**：模拟手机（curl，iPhone Safari User-Agent）兑换链接后，面板显示待确认项“iPhone · Safari · 请求控制和审批”和六位配对码输入框；在面板输入手机返回的配对码确认后，设备列表显示“iPhone · Safari · 控制和审批 · 全部手机任务”，手机再次兑换拿到 Cookie 并成功读取 `/api/threads`（200）。
  - **撤销设备**：点击面板“撤销”后设备列表清空，原手机 Cookie 请求 `/api/threads` 返回 401。
  - **重启 Bridge**：旧 Bridge 与它的 App Server 子进程退出，新 Bridge 进程和实例 ID 生效，面板刷新为“手机访问已关闭”；修复后重新测试，从点击到面板反映新 PID 约 422 ms。修复前同一操作约需 5 秒。
  - **退出 Bridge**：面板显示“Bridge 已停止”并隐藏重启/退出按钮；Bridge 进程退出，`bridge.json`、`bridge.sock`、`bridge.lock` 被清理，`control.json` 保留。
  - **关闭 Desktop**：插件 MCP Server 在 1 秒内退出；Bridge 和 App Server 子进程在约 22 秒后退出（该 Bridge 启动后约 8 秒关闭桌面，等到 30 秒心跳租约窗口结束后清理），状态文件已清理。
- 通过 Desktop 宿主加载插件时，启动 Desktop 时设置的 `CODEX_LAN_CONFIG`、`CODEX_EXTERNAL_BRIDGE_RUNTIME` 和 `CODEX_EXTERNAL_BRIDGE_HEARTBEAT_TIMEOUT_MS` 没有生效，插件实际读取 `~/.codex-lan/companion.json` 和 `~/.codex-lan/external-bridge`。测试期间创建了临时 `~/.codex-lan/companion.json` 和 runtime，验证后已删除。

## 局域网 HTTPS 验证

在 `/private/tmp` 生成仅用于测试的自签证书（CN 和 SAN 均为本机局域网地址 `192.168.3.42`，私钥权限 0600），以假 App Server 作为后端启动探针，配置 `host=192.168.3.42`、`port=0`、`cert`、`key`，网关实际监听 `https://192.168.3.42:51977`。

使用本机 Chrome（Playwright，`ignoreHTTPSErrors: true`，iPhone Safari User-Agent）模拟手机：

- 打开 HTTPS 手机页面并自动兑换配对链接，页面显示配对码 `971490`，等待确认。
- 在 Mac 侧确认后获得 Cookie `__Host-codexLan`，属性为 `Secure; HttpOnly; SameSite=Strict; Path=/`。
- 手机页面请求 `/api/threads` 返回 200；设备撤销后返回 401；页面无 JS 错误。

自签证书未被系统信任，所以这里只验证了 HTTPS 传输、Secure Cookie 和配对流程，不代表实体手机已信任证书。

## 期间修复

真实 Unix Socket 和真实 Desktop 验证发现的问题已修复：

1. Unix Socket 已经由 `createConnection` 自动连接，控制器又调用一次 `connect` 会触发 `EISCONN`。现在统一使用首次连接事件发送请求。
2. Bridge 被 `SIGKILL` 后会留下 Socket 路径。新实例取得单实例锁后会清理这个陈旧路径，再绑定同一 endpoint。
3. 配对工具缺少摘要和权限校验函数。已补齐并通过真实回环配对流程。
4. 状态文件被外部删除时，心跳基准改为内存时间，Bridge 仍能按超时退出。
5. Codex `0.180.0-alpha.5.1` 的现代 MCP 握手要求 `resultType`、`supportedVersions`、`ttlMs`、`cacheScope` 和 serverInfo 元数据。已补齐，并让 `server/discover` 完成连接初始化。
6. 首次连接和重启时，`waitForBridge` 在 endpoint 无监听（`ENOENT`/`ECONNREFUSED`）时仍重试 5 秒才拉起新 Bridge。现在无监听立即拉起；只有端点接受连接但不响应时才等待宽限期。重启还会先等待旧实例退出，实测原生传输重启从约 5 秒降到约 0.1 秒。
7. Bridge 处理 `shutdown` 时未回复 RPC 就退出，导致控制器等待 1.5 秒超时。现在先回复再清理进程。

控制器以健康握手作为实例有效性的依据。PID 只用于诊断和处理明显残留，避免分离进程在受管理执行环境中被 PID 探测误判。

## 尚未验证

- Windows Named Pipe、Windows 托盘程序和 Windows 单实例锁
- 实体手机扫码和手机系统对自签/内网证书的信任
- 真实模型任务、消息流、命令审批和中断通知（本轮没有发送模型请求或真实任务消息）
- Bridge 菜单栏或 Windows 系统托盘壳层
