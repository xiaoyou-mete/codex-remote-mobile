# Codex 局域网手机伴侣

Codex LAN Companion 是一个本地 Codex 插件。它在 Codex 中提供全局侧栏和会话面板，通过局域网让手机查看和操作 Codex 任务。

当前主路径是 `plugin/`。插件按需启动 MCP Server，MCP Server 管理独立 LAN Bridge。Bridge 负责手机网关、配对、事件和 App Server 连接。

## 功能

- 二维码和六位配对码配对，支持设备撤销。
- 手机查看会话、实时事件、命令输出、文件差异、图片和视频。
- 手机发送消息、排队追问、引导当前轮次、中断任务。
- 处理支持的命令审批和文件修改审批。
- macOS 可选接入桌面正在使用的 App Server。
- 没有桌面转发器时，自动使用插件自有 App Server，手机可创建和控制独立任务。

## 架构

```text
Codex 桌面
  ├─ MCP App 侧栏和会话面板
  ├─ MCP Server（stdio）
  │    └─ IPC + 心跳租约
  │         └─ LAN Bridge
  │              ├─ 手机网关
  │              └─ 独立 App Server 或桌面共享 App Server
  └─ macOS 可选 cli-shim → observer → 桌面 App Server
```

## 安装

### 从源码安装

需要 Node.js 和 Codex CLI。

```sh
cd bridge
npm ci --ignore-scripts
cd ../plugin
npm run build
codex plugin marketplace add "/绝对路径/codex-romete-mobile/plugin"
codex plugin add codex-lan-companion@codex-lan-companion-marketplace
```

手机页面源文件位于 `bridge/public`。`npm run build` 会生成 `plugin/plugins/codex-lan-companion/public`、插件适配版 `lib/bridge.mjs` 和二维码 vendor bundle。这些生成目录和文件不纳入 Git 追踪。制作 Release 压缩包前需要先执行构建，`npm run install:package` 会直接使用压缩包中的构建产物。

修改插件后刷新本地缓存：

```sh
cd plugin
npm run install:local
```

### 从 GitHub Release 安装

从 [Releases](https://github.com/xiaoyou-mete/codex-remote-mobile/releases) 下载压缩包并解压，然后在包含 `package.json` 的目录运行：

```sh
npm run install:package
```

压缩包已经包含构建产物，不需要 `bridge/node_modules`。Windows 建议使用 ZIP，macOS 和 Linux 可以使用 ZIP 或 TAR.GZ。

把下面的提示词复制给 Codex，可以让它自动完成下载、校验和安装：

```text
请从 https://github.com/xiaoyou-mete/codex-remote-mobile/releases/latest 下载最新的 Codex LAN Companion 压缩包，校验 SHA256SUMS 后解压到用户目录，在解压出的、包含 package.json 的目录运行 npm run install:package。如果找不到 Node.js 或 Codex CLI，请先报告缺少的路径。安装完成后告诉我完全退出并重新打开 Codex，不要执行源码构建，也不要修改 ~/.codex/config.toml。
```

安装或更新后请完全退出并重新打开 Codex。

### 接入 macOS 桌面已有会话

```sh
cd plugin
npm run desktop:install
npm run desktop:status
```

重启 Codex 后，`desktop:status` 中应出现 `host: true` 的 observer。卸载执行 `npm run desktop:uninstall`。这条路径使用 `CODEX_CLI_PATH` shim，不修改 `~/.codex/config.toml`。

## 配置

默认配置文件是 `~/.codex-lan/companion.json`。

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

| 字段 | 作用 |
| --- | --- |
| `host` | 监听地址。默认 `127.0.0.1`，手机访问时填写 Mac 内网地址 |
| `port` | 默认 `8787`，填写 `0` 可使用随机端口 |
| `cert`、`key` | 局域网 HTTPS 证书和私钥。私钥权限要求为 `0600` |
| `allowHttp` | 默认 `false`。设为 `true` 才允许局域网明文 HTTP |
| `cwd` | 手机新建任务的工作目录 |
| `codex` | Codex CLI 绝对路径，省略时搜索 `PATH` |

手机需要信任证书，证书 SAN 需要包含配置中的 IP。不要把端口暴露到公网。

## 使用

1. 在 Codex 侧栏打开 **Codex LAN Companion**。
2. 用手机扫描二维码或输入六位配对码。
3. 在手机任务列表选择会话。
4. 发送消息、查看事件、处理中断和支持的审批。
5. 在面板撤销设备或退出 Bridge。

二维码链接有效 90 秒，配对码有效 10 分钟。会话面板生成的配对只允许访问选定任务。

## 安全和限制

- 配对密钥和配对码只在 Mac 面板生成，服务端只保存摘要。
- 手机使用 HttpOnly、SameSite=Strict Cookie，设备可随时撤销。
- 网关不接受任意 RPC、Shell 或本机路径读取。
- 网关默认要求 HTTPS，明文 HTTP 需要显式开启。
- 浏览器没有 Service Worker 或 Web Push，锁屏和后台时不保证通知送达。
- Windows 目前支持独立 App Server 理论路径，桌面共享转发器仍只实现了 macOS。Windows 需要 Node.js 在 `PATH` 中，并运行 `npm run check:windows`。
- 实体手机、真实 Wi-Fi 和真实模型任务需要在目标环境复验。

## 检查

```sh
cd plugin
npm run check
npm test
npm run browser
npm run check:windows
```

相关文档见 [插件说明](plugin/README.md) 和 [独立 Bridge](bridge/README.md)。
