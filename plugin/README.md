# Codex LAN Companion 插件

[返回项目说明](../README.md)

本插件为 Codex 提供全局侧栏和会话面板。MCP Server 管理独立 LAN Bridge，Bridge 负责手机网关、配对和 App Server。

## 运行模式

- **桌面共享模式**　macOS 安装桌面转发器后，Bridge 通过 observer 加入桌面正在使用的 App Server。手机可以查看和继续桌面会话。
- **独立模式**　没有 observer 时，Bridge 启动自己的 `codex app-server --stdio`。手机可以创建和控制独立任务。

MCP Server 与 Bridge 通过本机 IPC 和心跳租约连接。MCP Server 退出后，Bridge、网关和它启动的 App Server 会在租约到期后清理。

## 功能

手机端支持会话历史、实时事件、命令输出、文件差异、图片和视频预览、消息、排队追问、引导、中断，以及符合策略的命令和文件修改审批。

全局面板生成的配对可以访问已分享会话。会话面板生成的配对只允许访问选定任务。配对设备默认拥有控制和支持的审批权限。

## 安装

### 源码安装

```sh
cd bridge
npm ci --ignore-scripts
cd ../plugin
npm run build
codex plugin marketplace add "/绝对路径/codex-romete-mobile/plugin"
codex plugin add codex-lan-companion@codex-lan-companion-marketplace
```

手机页面源文件位于 `bridge/public`。构建脚本还会生成 `plugins/codex-lan-companion/lib/bridge.mjs` 和 `ui/vendor/qrcode.js`。这些生成文件不纳入 Git 追踪。制作 Release 压缩包前先执行 `npm run build`，`npm run install:package` 会直接使用压缩包里的构建产物。

修改插件后刷新缓存：

```sh
cd plugin
npm run install:local
```

### Release 安装

下载并解压 GitHub Release，在包含 `package.json` 的目录运行：

```sh
npm run install:package
```

这个命令跳过构建，清理对应插件缓存并重新安装压缩包中的版本。

复制下面的提示词交给 Codex：

```text
请从 https://github.com/xiaoyou-mete/codex-remote-mobile/releases/latest 下载最新的 Codex LAN Companion 压缩包，校验 SHA256SUMS 后解压到用户目录，在解压出的、包含 package.json 的目录运行 npm run install:package。如果找不到 Node.js 或 Codex CLI，请先报告缺少的路径。安装完成后告诉我完全退出并重新打开 Codex，不要执行源码构建，也不要修改 ~/.codex/config.toml。
```

### macOS 桌面共享

```sh
cd plugin
npm run desktop:install
npm run desktop:status
```

完全退出并重开 Codex。确认 `observers` 中出现 `host: true`。卸载执行：

```sh
npm run desktop:uninstall
```

桌面转发器使用 `CODEX_CLI_PATH` shim，不修改 Codex 配置文件。桌面未通过 shim 启动时自动回退到独立模式。

## 配置

默认文件是 `~/.codex-lan/companion.json`。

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

- `host` 默认 `127.0.0.1`，手机访问时填写 Mac 内网地址。
- `port` 默认 `8787`。
- `cert` 和 `key` 用于 HTTPS，私钥权限必须是 `0600`。
- `allowHttp` 默认关闭，启用后允许局域网明文 HTTP。
- `cwd` 是手机新建任务的工作目录。
- `codex` 是 Codex CLI 路径，省略时搜索 `PATH`。

## 使用

打开 Codex 侧栏的 **Codex LAN Companion**。面板会自动启动 Bridge 和网关，并显示二维码和六位配对码。手机配对后选择会话即可使用。

二维码链接有效 90 秒，配对码有效 10 分钟。退出 Bridge 会关闭网关并清理配对，正在运行的 Codex 任务继续由 App Server 管理。

## 安全和限制

- 服务端只保存配对密钥和配对码的 SHA-256 摘要。
- 设备 Cookie 可撤销，网关不接受任意 RPC、Shell 或本机路径。
- 局域网默认要求 HTTPS，明文 HTTP 需要显式开启 `allowHttp`。
- 浏览器没有 Service Worker 或 Web Push，后台通知不保证送达。
- Windows 独立 App Server 需要 Node.js 在 `PATH` 中，运行 `npm run check:windows` 验证。桌面共享转发器仍只支持 macOS。

## 检查

```sh
cd plugin
npm run check
npm test
npm run browser
npm run check:windows
```
