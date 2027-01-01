# Codex Bridge 和手机网关

> 当前主路径是 [Codex LAN Companion 插件](../plugin/README.md)。本目录提供独立 Bridge 演示和插件构建所需的共享代码。

独立 Bridge 通过 Codex App Server 提供手机网页、SSE 事件和受限 POST 操作。它适合演示独立任务和诊断，桌面已有会话接入请使用插件的 macOS 桌面转发器。

## 本机演示

~~~sh
cd bridge
npm ci --ignore-scripts
npm run demo
~~~

打开终端打印的链接即可使用手机页面。演示会启动临时 Codex App Server 和模拟模型，不需要账号或模型额度。按回车生成新链接，按 Ctrl+C 清理临时环境。

## 局域网访问

手机和 Mac 连接同一局域网，并准备手机信任的证书。

~~~sh
npm run demo -- --host 192.168.1.20 --port 8787 \
  --cert "$HOME/.codex-lan/lan-cert.pem" \
  --key "$HOME/.codex-lan/lan-key.pem"
~~~

局域网默认要求 HTTPS。配对链接有效 90 秒，配对码有效 10 分钟。配对会授予当前设备控制权，请不要分享链接、二维码或配对码。

## 连接已有任务

Bridge 必须连接实际持有目标任务的 App Server。独立 App Server 可以这样启动：

~~~sh
mkdir -p -m 700 "$HOME/.codex-lan"
codex app-server --listen "unix://$HOME/.codex-lan/app.sock"
codex --remote "unix://$HOME/.codex-lan/app.sock"
~~~

然后在另一个终端指定已加载的线程：

~~~sh
npm start -- --socket "$HOME/.codex-lan/app.sock" \
  --thread "替换成已加载会话的 UUID"
~~~

桌面日常会话使用私有 stdio，独立 Bridge 不会自动接管它。实时共享请改用插件桌面转发器。

## 手机 API

主要接口如下。

| 方法 | 作用 |
| --- | --- |
| POST /api/pair | 兑换一次性票据或配对码 |
| GET /api/health | 查看上游连接 |
| GET /api/threads | 获取已授权会话 |
| GET /api/threads/:id | 获取快照和待审批 |
| GET /api/events?threadId=… | 接收 SSE 事件 |
| POST /api/threads/:id/messages | 发送消息 |
| POST /api/threads/:id/steer | 引导当前轮次 |
| POST /api/threads/:id/interrupt | 中断轮次 |
| POST /api/approvals/:requestId | 提交支持的审批决定 |

网关不接受任意 JSON-RPC、Shell 或本机路径读取。后台页面恢复后会重新拉取快照和待审批，未实现 Web Push。

## 复验

~~~sh
npm run check
npm test
npm run integration
npm run browser
~~~

手机界面见 [preview.png](preview.png)，插件安装说明见 [plugin/README.md](../plugin/README.md)。
