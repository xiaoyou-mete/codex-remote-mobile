# Codex Bridge 和手机网关

> 当前主安装路径是 [Codex LAN Companion 插件](../plugin/README.md)。本目录提供独立 Bridge 演示、网关 API 和插件构建所需的共享代码。需要在 Codex 桌面中接入已有会话时，请优先使用插件及其 macOS 桌面转发器。

手机浏览器通过 HTTPS 接收事件和提交操作。Mac 上的 Bridge 用一条 Unix WebSocket 连接任务所在的 Codex App Server。刷新网页不会另起 Codex 进程。实时任务和审批通过 App Server 协议传输，不依赖解析会话数据库或登录凭据。

[查看手机界面](preview.png) · [原生桌面接入记录](../research/desktop-attach.md) · [端到端测试](integration/real.test.mjs)

## 日常桌面接入

[双通道实验](../research/dual-api.md)验证了保留 stdio 并独立接入 API 的方案。测试版未通过原生工具兼容性检查，不能作为装机 CLI 的日常替代。

助手检测到 Codex 后会自动建立独立只读连接，等你选定会话才开启网关。原生桌面与该连接相互独立。见[普通启动、断线恢复与转发器崩溃测试](../research/launch-recovery.md)。

运行 `npm run bundle:mac` 生成并打开 Codex Bridge.app 即可启动本机菜单栏助手。使用 [Mac 助手说明](macos/README.md)配置局域网访问、选择会话和启用排队追问。日常桌面支持进度快照。下文的实时事件和审批需要任务所属的共享 App Server，演示会自动创建一个。

**[原生 stdio 接入新实验](../research/stdio-bridge.md)** 在隔离原生副本中，Bridge 与桌面共用同一条 App Server 协议连接。手机尺寸浏览器已验证流式追问和取消待审批。桌面工具列表前后均为 47 个，实际回读了测试会话状态。此实验需要在副本启动时接入，未部署到日常进程。

## 在 Mac 上试用

本机验证环境为 macOS、Node.js 26、npm 和 PATH 中的 Codex CLI `0.180.0-alpha.5.1`。使用了实验性 App Server 接口。

```sh
cd "/Volumes/FanXiangS500Pro/code_project/codex-romete-mobile/bridge"
npm ci --ignore-scripts
npm run demo
```

1. 在这台 Mac 的浏览器里打开终端打印的完整链接。默认只监听 `127.0.0.1:8787`，链接两分钟内可用一次。若端口冲突可用 `npm run demo -- --port 0`。
2. 默认演示在临时目录里启动真实的 Codex App Server，用本机模拟模型发起一条 `/usr/bin/true` 命令审批。等审批挂起后 Bridge 才加入。可以先刷新页面核对待办，然后选“取消本轮”或“允许一次”。
3. 发送追问，观察流式回复和最终状态。模拟模型返回预设文案，无需账号或模型额度。按回车生成新链接，按 Ctrl+C 关闭并清理临时环境。

## 用手机扫码

让手机和 Mac 连接能互访的同一局域网。示例 IP 换成 Mac 的具体内网 IPv4 地址。使用手机已经信任、证书 SAN 包含该 IP 的 PEM 证书链和对应私钥。私钥只留在 Mac 上，放在仓库以外。遇到证书警告请停下来检查证书。

```sh
npm run demo -- --host 192.168.1.20 --port 8787 \
  --cert "$HOME/.codex-lan/lan-cert.pem" \
  --key "$HOME/.codex-lan/lan-key.pem"
```

交互终端会本地生成二维码和同一个配对链接。支持指定的 `10.x.x.x`、`172.16.x.x` 至 `172.31.x.x` 和 `192.168.x.x` 地址。拒绝 `0.0.0.0` 和局域网明文 HTTP。只在可信网络使用，不要做公网端口转发。

**配对即授予控制权。** 当前设备能查看所有显式分享的会话、命令输出和差异，发送消息、中断任务并处理支持的审批。输出里可能有敏感信息。不要分享终端截图或把链接粘贴到对话中。

- 票据在 URL 的 `#pair=` 片段中，页面加载后清除片段并兑换。成功后使用有效期 8 小时的 HttpOnly、SameSite=Strict Cookie，HTTPS 下附带 Secure 和 `__Host-` 前缀。
- 生成新链接会作废旧票据。新浏览器兑换成功时，旧浏览器的会话和事件流失效。停止网关立即撤销全部配对。默认没有持久化设备或远程管理入口。
- 通知按钮尝试开启浏览器通知。页面需保持连接，只订阅当前选择的会话。后台挂起、锁屏或关闭网页时不保证送达。切回页面会更新快照，未实现 Web Push。

## 连接已有任务

**必须连接实际持有该任务的 App Server。** 这台 Mac 的日常桌面实例使用私有 stdio，尚未发现公开的第二客户端入口。另开服务无法接管原实例。临时原生窗口可指定共享服务，但该模式下部分桌面工具不可用。菜单栏助手不会修改或重启日常应用。退出绑定的桌面进程会关闭网关，助手本身保留以等待下次启动。

已有受信任的共享服务时，指定归当前用户所有的 Unix socket 绝对路径及该实例已经加载的会话 ID。建议套接字位于仅本人可访问的目录。`--thread` 可以重复指定。添加上面的 `--host`、`--cert` 和 `--key` 参数即可开启局域网入口。

```sh
npm start -- --socket "$HOME/.codex-lan/app.sock" --thread "替换成已加载会话的UUID"
```

若需单独试用共享服务，可用以下两个终端新建测试任务。CLI 会使用自身的登录和模型配置，可能产生模型费用。在 CLI 中通过 `/status` 确认会话 ID。随后在第三个终端运行上面的网关命令。

```sh
# 终端一
mkdir -p -m 700 "$HOME/.codex-lan"
codex app-server --listen "unix://$HOME/.codex-lan/app.sock"

# 终端二
codex --remote "unix://$HOME/.codex-lan/app.sock"
```

Bridge 通过 `thread/loaded/list` 和 `thread/read` 核对会话，再调用 `thread/resume` 订阅。会话未加载时拒绝接入。上游断开后清除审批并退出，需重新启动网关及配对。不会自动重发消息或审批。关闭网关会断开连接，已有的外部服务仍由原进程管理。

## 手机 API

除静态资源和 `POST /api/pair` 外都要求鉴权。网页用同源 Cookie，写操作使用 JSON 和同源 Origin。可选的本机自动化凭据为环境变量 `CODEX_BRIDGE_TOKEN`，支持 32–128 位字母、数字、下划线和连字符。请使用高强度随机值。启用后 `Authorization: Bearer …` 独立于浏览器配对，具有相同控制能力，替换配对设备不会撤销它。默认关闭。

| 方法和路径 | 请求或结果 |
| --- | --- |
| `POST /api/pair` | `{"ticket":"…"}` 兑换一次性票据 |
| `GET /api/health` | 上游连接状态 |
| `GET /api/threads` | 已授权且已加载的会话 |
| `POST /api/threads/:id/attach` | `{}` 加入会话，重复调用复用连接 |
| `GET /api/threads/:id` | 会话状态、最近 8 轮、待审批。历史命令输出保留最后 16000 个字符 |
| `GET /api/events?threadId=…` | SSE，先发 `ready`，后续 `bridge` 帧包含 `seq`、`type`、`at` 和事件字段 |
| `POST /api/threads/:id/messages` | `{"text":"继续"}` 开始新一轮 |
| `POST /api/threads/:id/steer` | `{"expectedTurnId":"…","text":"…"}` 引导当前轮次 |
| `POST /api/threads/:id/interrupt` | `{"turnId":"…"}` 中止指定轮次 |
| `GET /api/threads/:id/approvals` | 待办和各自允许的 `decisions` |
| `POST /api/approvals/:requestId` | `{"decision":"cancel"}`，必须使用当前待办的随机 ID 与允许的选项 |

事件包括 `message.delta`、`command.delta`、`item.started`、`item.completed`、`thread.status`、`turn.started`、`turn.completed` 和 `approval.pending/sent/resolved/expired`。序号按网关进程递增，跨线程可能不连续。SSE 重连后重新获取快照和待办，没有离线事件存档。

审批返回 `202` 只表示已向上游发送。收到 `serverRequest/resolved` 后撤卡，执行结果看 `item.completed`，任务结果看 `turn.completed`。过期或重复提交返回 `409`，不支持的决定返回 `400`。允许一次需要完整命令与工作目录，或能对应到文件和差异的普通修改。额外权限、特殊人工审核、用户问答及上下文不全的操作不能在手机放行。浏览器不能提交原始 JSON-RPC、任意命令执行请求或本地文件路径进行读取。

## 复验

```sh
npm run check
npm test
npm run integration
npm run browser
```

单元测试使用回环端口和 OpenSSL 临时证书。集成测试启动隔离的 Codex 服务，核对两端审批终态、流式追问、重复提交和原客户端先处理。浏览器测试使用已安装的 Chrome 和 390 × 844 的手机视口。尚未在实体手机、实际 Wi-Fi 和日常原生窗口之间完成端到端验证。
