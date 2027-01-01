# Codex LAN Companion 插件

[返回设计文档](../README.md) · [插件与开源方案对照](../research/plugin-and-open-source-review.md)

按设计文档“在 Codex 里显示配对和任务面板”一节实现的 MCP 扩展。它以本地插件的形式安装到 Codex，提供两个面板入口；默认优先接入桌面应用正在使用的 App Server（桌面会话会直接出现在手机任务列表里），拿不到桌面转发连接时回退到插件自有 App Server。手机网关和 App Server 托管在独立的外挂 Bridge 进程里，由插件 MCP 进程通过本机 IPC 控制和持有心跳租约。

```text
Codex 桌面应用
  ├─ 全局侧栏 / 会话面板（MCP App，只调用 app-only 工具）
  ├─ 本地 MCP Server（stdio，由 Codex 在创建会话时启动）
  │    └─ 本机 IPC 心跳租约（Unix Socket / Windows Named Pipe）
  │         └─ 外挂 LAN Bridge（独立进程，单实例）
  │              ├─ 手机网关（默认不监听，用户在面板开启后才启动）
  │              └─ 桌面共享会话（lib/shared-app-server.mjs，watch 授权与事件转发）
  │                   └─ observer-<pid>.sock（0600，仅当前用户）
  └─ 桌面启动的 codex app-server（经 cli-shim → stdio-launch → desktop/observer.mjs）
       └─ 透传桌面 ↔ 真实 codex CLI 的 stdio，旁路记录并转发已授权线程的通知与审批
```

不经过 `npm run desktop:install` 时，桌面仍按原样启动自己的 App Server，Bridge 找不到 `observer-*.sock` 时回退到自有 `codex app-server --stdio`，功能与 `0.2.x` 相同（只能看到插件为手机创建的任务）。

面板显示 Bridge 状态，并提供“重启 Bridge”和“退出 Bridge”。Bridge 与 MCP 进程分离：MCP 进程退出（例如关闭 Codex）后，心跳租约到期，Bridge 和 App Server 自动退出并清理状态；在面板显式“退出 Bridge”后 Bridge 停止，再次开启手机访问会重新拉起。状态文件位于 `~/.codex-lan/external-bridge`（`bridge.json`、`bridge.sock`、`bridge.lock`、`control.json`）。

## 能做到什么，做不到什么

| 目标 | 结果 |
| --- | --- |
| 手机在局域网查看任务、发送消息、中断、处理命令审批 | 已实现。流式事件和审批走 App Server 协议 |
| 在 Codex 里打开配对二维码和配对码、撤销设备 | 已实现两个面板：全局侧栏和会话面板 |
| 插件进程结束后关闭监听并清空配对 | 已实现。关闭 stdin 时网关和 App Server 一并退出 |
| 接管桌面窗口里正在进行的原生会话 | 已实现（macOS，需安装桌面转发器）。桌面启动时经 `cli-shim` → `desktop/observer.mjs` 连接真实 App Server；Bridge 通过 `~/.codex-lan/desktop-bridge/observer-<pid>.sock` 加入同一会话，按线程 `watch` 授权转发通知和审批。不使用私有 IPC、不复制登录态、不解析会话文件 |
| 桌面未安装转发器或转发连接不可用 | 自动回退到插件自有 App Server（与 `0.2.x` 相同，只能看到手机创建的任务），面板显示“当前未接入桌面会话（使用独立 App Server）” |

桌面面板只列出为手机创建的“手机任务”；桌面共享模式下，**手机端**任务列表来自桌面 App Server 的完整历史（`thread/list`，按更新时间倒序、按 ID 去重），加上尚未落盘的新建线程；空“新聊天”等 `ephemeral` 临时线程不会列出。桌面已加载的线程会自动 `watch` 以接收实时事件和审批；未加载的历史线程在手机选中时才经 `thread/resume` 懒加载并 `watch`，不会一次性全部载入。手机发的消息、审批决定经 observer 转发到桌面正在用的同一个实例，桌面窗口里也会看到。

## 安装

本机验证环境为 macOS、Node.js 26、Codex CLI `0.180.0-alpha.5.1`。

1. 先构建一次共享文件。插件目录必须是自包含的，因为 ChatGPT 会把插件复制到 `~/.codex/plugins/cache/` 再加载。

   ```sh
   cd bridge && npm ci --ignore-scripts && cd ..
   cd plugin && npm run build
   ```

2. 注册本地 marketplace 并安装插件。`plugin/` 目录本身就是 marketplace 根目录。

   ```sh
   codex plugin marketplace add "/绝对路径/codex-romete-mobile/plugin"
   codex plugin add codex-lan-companion@codex-lan-companion-marketplace
   ```

   如果 `codex` 不在 `PATH` 上，可以用 `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`。也可以重启 ChatGPT 桌面应用后在插件目录的本地来源中安装并启用 **Codex LAN Companion**。

3. （macOS，可选但推荐）安装桌面转发器，让 Bridge 能接入桌面正在使用的 App Server。安装器会用系统 `clang` 编译一个小的 `stdio-launch` 启动器，把 `observer.mjs` 和 `cli-shim` 复制到 `~/.codex-lan/desktop-bridge/`（0700），并写入用户级 LaunchAgent `~/Library/LaunchAgents/com.codex-lan.desktop-bridge.plist` 执行 `launchctl setenv CODEX_CLI_PATH <shim>`，使从 Finder/Dock 启动的 Codex 也通过 `cli-shim` 启动 `app-server`。

   ```sh
   cd plugin
   npm run desktop:install     # 需要 Node 与 Xcode 命令行工具（clang）
   npm run desktop:status      # 查看 shim、LaunchAgent 与当前 observer 连接
   ```

   安装或卸载后需要**完全退出并重新打开 Codex**；之后 `npm run desktop:status` 应有 `launchctlCliPath` 指向 shim、`agentInstalled: true`，打开一个会话后 `observers` 中应出现 `host: true`、`tools: 61` 左右的条目。卸载用 `npm run desktop:uninstall`，会删除 LaunchAgent 并恢复/清除 `CODEX_CLI_PATH`。修改 `observer.mjs` 或 `stdio-launch.c` 后需重新执行 `npm run desktop:install`；升级 ChatGPT 应用后 CLI 路径如变化也需重装。桌面更新可能覆盖或重置环境变量，发现面板显示“使用独立 App Server”时重跑安装并重启桌面。

4. 修改插件文件后，需要重新安装或刷新本地插件并重启桌面应用。如果修改了 `ui/panel.html`，请同时提高 `plugin.json` 的版本号（当前 `0.3.4`），否则真实桌面可能继续使用宿主按版本缓存的旧面板资源。真实配置文件默认是 `~/.codex-lan/companion.json`。

MCP 进程由 Codex 在创建或恢复会话时按需启动，不会随应用图标点击立即运行。这一点已在[本机探针](../research/plugin-and-open-source-review.md)中确认。

## 配置

桌面应用启动插件时使用的是启动环境而不是 shell 配置，因此配置以文件为准：`~/.codex-lan/companion.json`。环境变量 `CODEX_LAN_*` 只用于测试和命令行。

```json
{
  "host": "192.168.1.20",
  "port": 8787,
  "cert": "/Users/you/.codex-lan/lan-cert.pem",
  "key": "/Users/you/.codex-lan/lan-key.pem",
  "cwd": "/Users/you/projects/demo",
  "codex": "/opt/homebrew/bin/codex"
}
```

| 字段 | 说明 |
| --- | --- |
| `host` | 绑定的 IPv4 地址。默认 `127.0.0.1`，只允许本机访问。手机访问需要具体的内网地址，拒绝 `0.0.0.0` |
| `port` | 默认 `8787` |
| `cert`、`key` | 局域网访问必须提供手机信任的证书。私钥须属于当前用户且权限为 `0600`。申请方式见设计文档第 4 节 |
| `allowHttp` | 仅局域网明文 HTTP。默认 `false`；设为 `true` 时允许内网地址不配置证书，会话 Cookie 退化为非 Secure 的 `codexLan`。同网段设备可截获会话，仅建议在可信 Wi-Fi 使用 |
| `cwd` | 新建手机任务的工作目录。未设置时不能新建任务。手机不能提交路径 |
| `codex` | Codex CLI 路径。未设置时依次查找 `PATH` 和 ChatGPT 应用包内的 CLI。显式路径无效时直接报错，不会改用其他程序 |

## 使用

1. 在 Codex 中打开全局侧栏 **Codex LAN Companion**，点击“开启手机访问”。插件才会启动网关和 App Server。
2. 点击“生成配对二维码”。配对设备默认拥有控制和审批权限，不再区分只读和控制。
3. 用手机扫码或打开复制的链接，手机页面直接完成配对并进入任务页。Mac 面板同时显示六位配对码（10 分钟内有效）。
4. 如果二维码或链接已经失效，在手机配对页输入 Mac 面板显示的六位配对码即可完成配对。
5. 面板会显示当前模式：已接入桌面会话时列出桌面已打开的会话与手机创建的任务（“桌面会话与手机任务”）；否则只显示手机任务。在会话面板中输入任务名称，点击“新建手机任务”，再点击“在手机上继续”。这样生成的配对只对这一个任务有效。

关闭手机访问会关闭监听并撤销全部设备，正在运行的任务继续执行。也可以在面板中单独撤销某台设备，撤销后该设备的事件流立即中断。桌面转发器退出或桌面关闭时，正在运行的 Bridge 记为 `APP_SERVER_DISCONNECTED` 并停止网关，重新打开桌面和手机访问即可恢复。

## 安全模型

- **配对链接密钥和配对码只在 Mac 面板里生成。** 面板用浏览器加密随机数生成 32 字节链接密钥和六位配对码，只把两者的 SHA-256 摘要登记给服务端。二维码、链接和配对码由面板在本地展示，不经过任何工具结果、日志或对话。服务端只保留摘要：链接票据 90 秒有效，配对码 10 分钟内有效，任意一种方式配对成功后整张票据作废。
- **扫码直接配对，配对码作为备用。** 手机打开链接或输入正确的六位配对码即获得会话，不再要求桌面端二次确认。链接和配对码等同于控制权，面板会提示不要粘贴到对话或截图；配对码连续 5 次输错即作废，同一来源的失败尝试也会被限速。
- **工具只面向面板。** 全部工具标记为 `visibility: ["app"]`。按 MCP Apps 规范，宿主不得把它们列入模型工具表，并应拒绝模型调用。这是宿主的职责，所以授权不只依靠它，还依靠上面的密钥隔离和本机撤销。
- **按设备和任务授权。** 每台设备有独立的随机会话，Cookie 有效期 30 天（活跃时每 24 小时自动滚动续期）并持久化在 `~/.codex-lan/external-bridge/devices.json`（`0600`），重启 Bridge 或桌面应用后无需重复配对；随时可在桌面面板一键撤销，撤销后立即断流并从磁盘移除。配对设备默认拥有控制和审批权限，不区分只读模式；会话面板生成的配对只能访问指定任务。
- **缩小接口。** 网关只接受配对、会话列表、消息、中断和审批这几类接口，不接受任意 RPC、Shell 或本机路径。写操作校验 `Origin`，页面资源同源且不依赖 CDN。
- **默认不监听。** 只有用户在面板开启时才打开端口。App Server 由插件启动，并在插件进程结束时随之退出。
- **桌面会话按线程授权转发。** observer 与 Bridge 之间的 `observer-<pid>.sock` 位于权限 `0700` 的用户目录，socket 权限 `0600`，只接受本机当前用户连接。Bridge 只对用户已在手机侧授权/可见的线程执行 `watch`；未 watch 线程的通知和审批请求不会下发给 Bridge。审批回答先到桌面即广播 `hostAnswer` 撤掉手机卡片，手机重复提交返回冲突。observer 只转发桌面 ↔ CLI 的原始 JSON-RPC 行，不修改桌面原生请求，不读写会话文件或登录凭据。
- **桌面转发器可随时卸载。** `npm run desktop:uninstall` 删除 shim、LaunchAgent 并恢复原有 `CODEX_CLI_PATH`，桌面恢复原生启动。Bridge 的共享模式不要求改动 `~/.codex/config.toml` 或其他 Codex 配置。
- **局域网默认要求 HTTPS。** 只有显式配置 `"allowHttp": true` 才会允许内网地址走明文 HTTP；此时没有传输加密，只适合可信局域网。

## 与设计文档的差异

- 没有包含 Hooks。设计文档第 3 节的 Hooks 用于接收**桌面原生会话**的提醒。共享模式下插件直接通过桌面 App Server 的同一连接（observer 转发）拿到事件与审批，不需要这一层。
- 没有实现 Service Worker 和 Web Push。锁屏后不保证送达，页面恢复时补发缓存中的事件。
- 桌面共享通过启动期环境变量 `CODEX_CLI_PATH` 指向 `cli-shim` 实现（由 `desktop/install.mjs` 写入 LaunchAgent 并在当前会话 `launchctl setenv`）。这也是桌面构建的启动实现细节，不是官方文档承诺的配置项；不使用 `CODEX_APP_SERVER_WS_URL` 或 Unix WebSocket，也不使用私有 IPC。桌面未经过 shim 启动时自动回退到插件自有 App Server。
- 会话面板打开时参数为 `{}`，宿主不提供当前线程 ID。面板列出的是当前已授权可见的会话（共享模式下含桌面已加载的持久会话），由用户勾选后再配对。
- 桌面 App Server 的 `ephemeral` 临时线程（例如空白“新聊天”）不支持 `thread/turns/list`，也不会出现在手机列表中；关闭该临时聊天转为持久线程后才会同步。
- 二维码编码器取自 `bridge` 依赖的 `qrcode-terminal`（Apache-2.0，源自 Kazuhiko Arasu 的 qrcode.js，MIT），构建时内联到面板，因此面板不加载外部脚本。

## 复验

```sh
cd plugin
npm run check
npm test
npm run browser
```

- `npm test` 用假的 App Server 走 stdio 运行真实的 MCP Server、外挂 Bridge 和网关，覆盖外挂 Bridge 生命周期（单实例拉起、崩溃重启、显式退出后重启、心跳租约清理）、两个入口的工具元数据、`ui://` 资源、扫码直配、链接过期后配对码配对、错误次数限制、任务范围、流式事件、命令审批、撤销，以及进程退出后的清理。`test/shared.test.mjs` 额外验证：真实 `observer.mjs` 经 `stdio-launch` 接假 CLI 透传初始化/线程查询、`SharedAppServer` 的 `thread/start` 对桌面可见、关闭 stdin 后 observer 正常退出；以及用假桌面 observer 启动真实 `server.mjs`，确认 `appMode: "desktop"`、`sharedPid`、`sharedTools`、仅列出持久线程（隐藏 `ephemeral`）、快照、发消息、审批卡与 `respond` 转发、受限配对拒绝临时线程、observer 断开后 `APP_SERVER_DISCONNECTED`。
- `npm run browser` 用已安装的 Chrome 渲染面板和手机页面，并模拟宿主一方的 MCP Apps 桥。它验证面板开关、二维码与桌面配对码显示、扫码直配、配对码配对、手机页未配对/链接失效表单、撤销和新建任务的完整点击流程，并确认面板没有外部网络请求、配对密钥和配对码没有出现在任何工具参数或输出中。
- **已在真实 Codex 桌面应用中验证（macOS，2026-12-31）**：通过 `codex plugin marketplace add` / `codex plugin add` 安装（当前 `0.3.4`）后，从侧栏“更多”打开 `lan_companion_panel`；面板显示外挂 Bridge 已连接。`0.2.1` 验证二维码和桌面配对码同时显示（无等待确认列表），链接直配与配对码配对成功、撤销后 401；`0.2.2` 验证面板无“手机权限”下拉和“只读查看”按钮，设备列表不显示权限文本，`/api/threads` 返回 `{"data":[]}`（无 `readOnly`）。`0.3.0` 用 `CODEX_CLI_PATH=~/.codex-lan/desktop-bridge/cli-shim` 启动调试桌面（`--remote-debugging-port=9222 --no-sandbox`）验证：observer PID 9903 就绪且 `host: true`、`tools: 61`；面板显示“已接入桌面会话：桌面已打开的会话会出现在手机列表中。”，在桌面侧边栏打开会话后在“桌面会话与手机任务”下列出该会话（空临时聊天已隐藏）；`appMode: "desktop"`、`sharedPid: 9903`、`sharedTools: 61`；真实网关 `http://192.168.3.42:8787` 上链接直配 200，`/api/threads` 返回该桌面会话（`status: {type:"idle"}`），快照 GET 200（8 turns、215 items），`POST /attach` 200；手机尺寸无头 Chrome 打开配对链接后显示“在线”、选择列表含该桌面会话，URL 清理为 `http://192.168.3.42:8787/`。`0.3.1` 修复手机页面在打开时暂无共享会话（或页面从后台恢复）不会自动重新拉取线程列表的问题：无会话时每 3 秒重试 `reload()`，页面回到前台即刷新，已用 `npm test`（16 项，修正共享测试的短 socket 路径）与真实网关浏览器检查确认。`0.3.4` 桌面面板只显示手机任务（`status.threads` 仅含 `threads` 中为手机创建的线程，真实桌面面板实测 0 个、手机 `/api/threads` 仍返回 11 个）；`0.3.3` 改为列出桌面全部历史会话（真实桌面实测 11 个会话，含未加载历史会话），选择历史会话时懒加载并可读取快照（快照 200）；`0.3.2` 修复手机页面自动滚到最新消息后会话列表选择器滚出屏幕的问题：`.switch` 改为固定在顶栏下方的 sticky 区域，标签改为“会话列表”，截图确认滚到底部时控件仍在可视区（y=64）。
- **桌面转发器的日常启动安装尚未在本机完成**：`~/Library/LaunchAgents/com.codex-lan.desktop-bridge.plist` 写入与 `launchctl setenv` 在当前受沙箱限制的会话中被拒绝（`agentInstalled: false`、`launchctlCliPath: ""`），因此普通点击图标启动的桌面当前仍是原生启动、未接入 observer。请在普通终端执行 `cd plugin && npm run desktop:install`（会写 LaunchAgent 并调用 `launchctl setenv`），完全退出并重开 Codex 后用 `npm run desktop:status` 确认 `observers` 出现 `host: true`，再在面板点“开启手机访问”确认显示“已接入桌面会话”。
- **尚未验证**：实体手机扫码、真实 Wi-Fi、真实模型任务端到端执行，以及经 LaunchAgent 自动启动的普通桌面（见上）。测试使用回环地址或本机局域网地址、假 App Server 和模拟模型。命令行测试或临时调试可用 `CODEX_LAN_BRIDGE_RUNTIME`、`CODEX_LAN_BRIDGE_TRANSPORT`、`CODEX_LAN_DESKTOP_BRIDGE_DIR`、`CODEX_LAN_BRIDGE_HEARTBEAT_TIMEOUT_MS` 覆盖默认值。

## 目录

```text
plugin/
  .agents/plugins/marketplace.json
  scripts/build.mjs          从 bridge 同享代码并打包二维码编码器
  test/                      单元测试、浏览器测试、假 App Server
  plugins/codex-lan-companion/
    plugin.json, mcp.json   插件清单和 MCP 服务声明
    scripts/node            查找 Node.js 运行时
    server.mjs              MCP Server、工具、资源、外挂 Bridge 监管和心跳租约
    bridge-process.mjs      外挂 Bridge 进程（单实例锁），托管网关、App Server、桌面共享与配对状态
    desktop/
      install.mjs           macOS 桌面转发器安装/状态/卸载（cli-shim、LaunchAgent）
      stdio-launch.c        C 启动器：在桌面与 CLI 之间建立两组管道并启动 observer
      observer.mjs          透传桌面 ↔ CLI 原始 JSON-RPC，按 watch 授权转发通知和审批
      stdio-client.mjs      observer 使用的 stdio JSON-RPC 客户端（带调用前缀）
    lib/                    连接、配置、网关、共享桌面客户端（shared-app-server.mjs），以及从 bridge 同步的 bridge.mjs 和手机页面
    ui/panel.html           全局侧栏和会话面板
```
