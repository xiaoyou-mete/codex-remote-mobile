# 官方 Daemon 与 Remote Control 验证

环境是 macOS、桌面版 `26.1218.102019`、CLI `0.180.0-alpha.5.1`。所有实验使用 `/private/tmp/codex-lan-probe-XXXXXX` 临时目录和隐藏桌面窗口。日常 Codex 没有重启、改配置或发送任务。

## 官方 Daemon

官方命令可以在临时目录启动受管 App Server。

```text
状态 started
后端 pid
服务版本 0.180.0-alpha.5.1
控制套接字 /private/tmp/.../app-server-control/app-server-control.sock
```

Daemon 自己的 Unix 控制套接字可被独立 App Server 客户端连接。服务版本与 CLI 版本一致，停止后套接字被删除。

随后打开三个临时桌面窗口，分别使用普通配置、`CODEX_APP_SERVER_USE_LOCAL_DAEMON=1` 和显式 `CODEX_APP_SERVER_WS_URL`。

| 窗口 | 原生 CLI 进程 | Daemon 新连接数 | 结论 |
| --- | --- | ---: | --- |
| 普通 | 独立 `codex app-server --analytics-default-enabled ...` | 0 | 桌面使用自己的 stdio |
| `USE_LOCAL_DAEMON=1` | 独立 `codex app-server --analytics-default-enabled ...` | 0 | 没有切换到 Daemon |
| `WS_URL` | 未得到可用原生工具会话 | 0 | 不能作为日常集成入口 |

原生 CLI 进程的标准输入和输出都是本地管道或 Unix 类型连接，进程命令行没有 `--listen`。它仍然独立启动 App Server。桌面应用的代码只有在没有额外启动参数时才尝试使用本地 Daemon。当前桌面为启用内置插件工具而传入了额外的 App Server 参数，实际启动路径绕过了 Daemon。单独设置环境变量不足以改变这一点。

### 结论

官方 Daemon 是一个可供 CLI、终端或其他 App Server 客户端使用的共享服务。当前桌面应用没有把日常会话迁移到它。让插件接入 Daemon 只能得到另一个服务实例，不能读取原生窗口正在执行的会话。把日常桌面改成 Daemon 启动会改变原生启动路径，也可能影响内置工具，因此没有应用。

## 官方 Remote Control

在空白临时配置中运行：

```sh
HOME=/private/tmp/empty CODEX_HOME=/private/tmp/empty \
  codex remote-control --no-daemon --json
```

输出显示它尝试连接：

```text
wss://chatgpt.com/backend-api/wham/remote/control/server
```

没有 ChatGPT 登录时返回 `remote control requires ChatGPT authentication`。进程没有打开本地 TCP 或 Unix 监听端口。源码中的 URL 校验允许 localhost 只用于测试或本地后端配置，默认生产地址仍是 ChatGPT 云端基础地址。

Remote Control 的工作方式是 App Server 主动向云端安全中继发起出站 WebSocket。手机端通过同一账号、工作区和云端配对进入中继。它不是本机插件可以直接连接的 LAN API，也没有公开的第三方本地中继协议。

## 对插件方案的影响

插件可以让 Codex 管理二维码面板和后台服务。插件后台也可以连接已经存在的 Unix 或 WebSocket App Server，但当前日常桌面没有暴露可加入的第二个入口。插件无法通过 Daemon 或 Remote Control 自动获得原生会话的事件和审批。

可以安全采用的分层是：

```text
Codex 插件面板 ── 二维码、设备管理、连接状态
插件后台服务 ──── 手机 HTTPS/WSS 网关
原生 App Server ── 任务、事件、审批的唯一来源
```

最后一条连接仍需要 Codex 官方提供的本地第二客户端入口，或者官方桌面改为同时运行共享 App Server。当前版本没有发现可由插件开启的公开 API。Hooks 和 MCP Apps 不能补上这个缺口。MCP Apps 只负责内嵌界面，Hooks 只在生命周期或审批发生前得到部分回调，二者都不是 App Server 事件流。

## 验收结论

本阶段的两条官方路线均已在 Mac 上验证。

- 官方 Daemon 可启动，但日常桌面不会连接它。
- 官方 Remote Control 是云端安全中继，没有本地 LAN 传输入口。
- 因此暂时不能在不改变 Codex 启动路径的前提下，让插件直连日常原生 App Server。
- 没有把任何环境变量、Daemon、Remote Control 或插件安装到日常配置。
