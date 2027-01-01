# Codex 局域网手机伴侣

这是一个安装在 Codex 桌面应用中的本地插件。它在 Codex 里提供全局侧栏和会话面板，配对手机后可以通过局域网查看和操作 Codex 任务。

当前落地方案是 `plugin/` 中的 **Codex LAN Companion**。插件按需启动本机 MCP Server，MCP Server 监管独立的 LAN Bridge。Bridge 负责手机网关、配对状态和 Codex App Server 连接。手机页面与 Bridge 通过同源 HTTP(S)、SSE 和受限的 POST 接口通信。

`bridge/` 保存可独立运行的 Bridge 实现和演示入口，也作为插件构建时同步的共享代码。 `research/` 保存协议探针和历史验证记录，日常安装以插件文档为准。

## 当前功能

- 在 Codex 侧栏打开全局面板，生成手机配对二维码和六位配对码，查看并撤销已配对设备。
- 在会话面板中选择任务，生成只允许访问指定任务的配对链接。
- 手机查看会话历史、实时事件、终端输出、文件差异、图片和视频预览。
- 手机发送新消息、引导当前轮次、排队追问和中断轮次。
- 处理符合网关策略的命令审批和普通文件修改审批。请求上下文不足或不支持的审批继续留在桌面端。
- Bridge 进程崩溃后自动重启。MCP 进程退出后，心跳租约到期，Bridge、手机网关和它启动的 App Server 一起退出。
- macOS 可选安装桌面转发器，让 Bridge 旁路加入 Codex 桌面正在使用的 App Server。没有转发器时自动回退到插件自有的 App Server。

## 架构

```text
Codex 桌面应用
  ├─ MCP App 全局侧栏 / 会话面板
  ├─ 本地 MCP Server（stdio，按需启动）
  │    └─ 本机 IPC + 心跳租约
  │         └─ 外挂 LAN Bridge（单实例）
  │              ├─ 手机网关
  │              └─ App Server 客户端
  └─ macOS 可选桌面转发器
       cli-shim → stdio-launch → observer
       └─ 透传桌面与真实 codex app-server 的 stdio
```

安装桌面转发器后，Bridge 通过当前用户目录中的 `observer-<pid>.sock` 加入同一个 App Server。桌面会话会出现在手机任务列表中，手机消息、审批决定和实时事件都会回到桌面正在使用的实例。转发器只旁路透传 JSON-RPC，不修改桌面请求，也不使用私有桌面 IPC。

没有安装转发器，或桌面 App Server 没有通过转发器启动时，Bridge 启动自己的 `codex app-server --stdio`。这种模式可以从手机创建和控制任务，手机不会看到桌面已有的会话。

## 安装

本机验证环境是 macOS、Node.js 26 和 ChatGPT 应用内的 Codex CLI。

### 1. 构建插件

插件目录需要自包含的 Bridge 代码和二维码编码器，因此首次安装先构建一次。

```sh
cd bridge
npm ci --ignore-scripts
cd ../plugin
npm run build
```

### 2. 注册并安装本地插件

`plugin/` 目录就是本地 marketplace 根目录。

```sh
codex plugin marketplace add "/绝对路径/codex-romete-mobile/plugin"
codex plugin add codex-lan-companion@codex-lan-companion-marketplace
```

如果 `codex` 不在 `PATH`，可以使用 ChatGPT 应用包内的 CLI。也可以重启 Codex 桌面应用后，从插件的本地来源安装并启用 **Codex LAN Companion**。

后续修改插件后，可以使用仓库脚本刷新 Codex 的本地插件缓存并重新安装。

```sh
cd plugin
npm run install:local
```

脚本不会结束正在运行的 Codex 进程。安装完成后请完全退出并重开 Codex。

### 从 GitHub Release 安装

GitHub Actions 会在手动触发或推送 `v*` 标签时生成 `.zip`、`.tar.gz` 和 `SHA256SUMS`。压缩包里已经包含构建产物，安装时不需要 `bridge/node_modules`。

下载并解压后，在包含 `package.json` 的目录执行：

```sh
npm run install:package
```

这个命令会跳过构建，只刷新 Codex 的插件缓存并安装压缩包内的版本。Windows 建议使用 `.zip`，macOS 和 Linux 可以使用任意一种压缩包。

也可以把下面这句话直接交给 Codex，让它完成下载、解压和安装：

> 请从 `https://github.com/xiaoyou-mete/codex-remote-mobile/releases/latest` 下载最新的 Codex LAN Companion 压缩包，校验 `SHA256SUMS` 后解压到用户目录，在解压出的、包含 `package.json` 的目录运行 `npm run install:package`。如果找不到 Node.js 或 Codex CLI，请先报告缺少的路径。安装完成后告诉我完全退出并重新打开 Codex，不要执行源码构建，也不要修改 `~/.codex/config.toml`。

### 3. 接入桌面已有会话

这一步只适用于 macOS。安装器会编译 `stdio-launch`，复制 `observer.mjs` 和 `cli-shim` 到 `~/.codex-lan/desktop-bridge/`，再写入用户级 LaunchAgent，让 Codex 通过 shim 启动 `app-server`。

```sh
cd plugin
npm run desktop:install
npm run desktop:status
```

安装完成后完全退出并重新打开 Codex。 `desktop:status` 应显示 `agentInstalled: true`，打开一个会话后 `observers` 中应出现 `host: true` 的 observer。卸载时执行下面的命令，随后重新打开 Codex。

```sh
npm run desktop:uninstall
```

桌面转发器是可选组件。它不会修改 `~/.codex/config.toml`，也不会替换桌面自身的 App Server 协议。

## 配置

桌面应用启动插件时使用启动环境，所以配置文件是可靠入口。默认路径为 `~/.codex-lan/companion.json`。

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
| `host` | 绑定的 IPv4 地址。默认 `127.0.0.1`。手机访问时填写 Mac 的内网地址 |
| `port` | 默认 `8787`，可以填写 `0` 让系统选择可用端口 |
| `cert`、`key` | 局域网 HTTPS 证书和私钥。两者必须同时配置，私钥必须属于当前用户且权限为 `0600` |
| `allowHttp` | 默认 `false`。设为 `true` 后允许内网明文 HTTP，只适合可信 Wi-Fi |
| `cwd` | 手机新建任务使用的工作目录。没有设置时仍可查看和操作已有任务，不能新建手机任务 |
| `codex` | Codex CLI 的绝对路径。省略时依次查找 `PATH` 和 macOS ChatGPT 应用包内的 CLI |

配置局域网访问时，手机必须信任证书，证书的 SAN 需要包含配置中的 IP。请使用本机或私有网段地址，不要把端口转发到公网。

## 使用流程

1. 在 Codex 侧栏打开 **Codex LAN Companion**。MCP 进程会按需启动 Bridge 和手机网关。
2. 面板会自动显示二维码和六位配对码。手机扫码或打开复制的链接即可直接配对。二维码链接有效 90 秒，配对码有效 10 分钟。
3. 在手机任务列表中选择会话。桌面共享模式会列出桌面历史会话，未加载的历史会话在手机选择后懒加载。独立模式只列出手机创建的任务。
4. 在会话页发送消息、排队追问、引导当前轮次或中断任务。收到审批时，手机卡片会显示命令、工作目录、理由和可用决定。
5. 在 Mac 面板撤销设备，或点击 **退出** 停止 Bridge。退出会关闭网关并清理当前配对，正在运行的 Codex 任务由其 App Server 继续管理。

全局面板生成的配对默认可访问所有已分享会话。会话面板生成的配对只允许访问选定任务。当前设备默认同时拥有查看、控制和支持的审批权限，没有单独的只读设备类型。

## 安全边界

- 配对链接密钥和六位配对码在 Mac 面板本地生成。服务端只保存 SHA-256 摘要，密钥不会进入 MCP 工具参数、对话或日志。
- 配对成功后使用 HttpOnly、SameSite=Strict Cookie。HTTPS 下使用 `Secure` 和 `__Host-` 前缀。设备会话最长 30 天，活跃时滚动续期，可在面板立即撤销。
- 网关只开放配对、会话、消息、轮次控制、审批、事件和受限媒体接口，不接受任意 JSON-RPC、Shell 或本机路径读取请求。
- 桌面 observer 和 Bridge socket 位于仅当前用户可访问的目录，Bridge 按线程授权转发事件和审批。
- 手机任务和审批通过 App Server 协议传输。网关会读取少量本地 rollout 信息用于上下文窗口和用量展示，实时会话控制不依赖解析会话文件或数据库。
- 页面资源内置在插件中，不依赖外部 CDN。局域网默认要求 HTTPS，明文 HTTP 需要显式设置 `allowHttp: true`。

配对链接和配对码等同于控制权，请避免把它们粘贴到对话、截图或公开日志中。

## 已知限制

- 桌面共享依赖 Codex 启动时使用 `CODEX_CLI_PATH` shim。Codex 或 ChatGPT 应用升级后，如果面板显示未接入桌面会话，需要重新执行 `npm run desktop:install` 并重启 Codex。
- Windows 独立 App Server 路径使用 `mcp.json` 中的跨平台 `node` 命令，Bridge 监管代码包含 Windows Named Pipe 分支。桌面共享转发器和 observer 仍只实现了 macOS。Windows 需要把 Node.js 加入 `PATH`，再运行 `npm run check:windows` 验证 Codex CLI、Named Pipe 和独立 App Server。
- 浏览器前台页面使用 SSE 接收事件。项目没有实现 Service Worker 或 Web Push，锁屏、切后台和关闭页面时不保证系统通知送达，恢复页面后会重新获取快照和待审批。
- 手机上只显示 Bridge 能从 App Server 获得且已授权的内容。特殊人工审核、用户问答和上下文不完整的审批不会显示允许按钮。
- 实体手机、不同 Wi-Fi、真实模型任务和经 LaunchAgent 自动启动的普通桌面仍需在目标环境复验。

## 复验

```sh
cd plugin
npm run check
npm test
npm run browser
npm run desktop:status
# Windows 上运行
npm run check:windows
```

测试覆盖 MCP Server、外挂 Bridge 生命周期、心跳租约、自动重启、配对和撤销、任务范围、流式事件、审批、桌面 observer 透传以及手机尺寸浏览器流程。

## 相关文档

- [插件安装、配置和复验](plugin/README.md)
- [独立 Bridge 演示和手机 API](bridge/README.md)
- [macOS 桌面转发器实现](plugin/plugins/codex-lan-companion/desktop/install.mjs)
- [插件与开源方案对照](research/plugin-and-open-source-review.md)
- [历史协议和启动实验](research/)
