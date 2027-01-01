# 日常启动与故障隔离验证

后续的[双通道实验](dual-api.md)已在自编译版本中验证独立 API，并通过了下文的 31 字节故障场景。原生桌面工具兼容性仍有问题。

本机桌面版 `26.1218.102019`，CLI `0.180.0-alpha.5.1`。保留原应用、图标、启动参数和登录项。日常助手只建立独立只读连接。实时控制和强制终止实验限于临时环境。

## 日常打开 Codex

当前登录会话已打开[菜单栏助手](../bridge/macos/README.md)。它检测到了已运行的原生应用。检查时，助手、观察进程和独立读取进程共计零个 TCP 监听端口。未选择任何会话。未重启或终止日常 Codex，未对日常任务发起审批操作。

1. 助手通过 [NSWorkspace 启动通知](https://developer.apple.com/documentation/appkit/nsworkspace/didlaunchapplicationnotification)和进程核对识别 Codex。发现实例后启动独立的只读 App Server。
2. 在 Mac 手动分享一个会话后，浏览器才可配对并查看 API 快照。默认构建仅限本机，手机访问还需配置局域网地址和受信任的 HTTPS 证书。
3. 原生进程退出后，助手撤销分享，关闭网关和只读连接，等待下一次启动。只读连接丢失会触发一次延迟重连，不恢复分享。助手本身未注册为登录项。

[普通启动测试](../bridge/integration/ordinary-launch.mjs)用 macOS Launch Services 打开原应用，隔离用户目录并标记测试实例，不覆盖 CLI 或传输方式。测试观察到只读 API 完成初始化。强制结束读取进程后，桌面 PID 保持不变，新的读取进程成功连接。关闭测试实例后连接释放，全程没有模型请求。该测试未实际点击 Dock，也未重启日常登录实例。

## 同一 App Server 的崩溃测试

原生实例使用独占的 stdio 管道。当前版本的正常启动中没有找到可加入该实例的第二个本地 API 入口。启动通知到达时无法用它补设[进程启动环境](https://developer.apple.com/documentation/appkit/nsworkspace/openconfiguration/environment)。因此仅在[隔离实验](stdio-bridge.md)里预先指定转发程序。协议背景见 [App Server 文档](https://learn.chatgpt.com/docs/app-server#protocol)。

实验使用原生桌面、内置 CLI、本机模拟模型和 390 × 844 的 Chrome 窗口。浏览器在审批挂起后配对并取消测试轮次，重复提交被拒绝，随后追问收到流式回复。桌面工具列表前后均为 47 项，并用桌面工具实际回读线程。

| 故障注入 | 观测结果 |
| --- | --- |
| 输出期间强制结束[手机转发子进程](../bridge/src/isolated-relay.mjs) | 手机端口关闭。原生链路继续收到 6 个增量，轮次完成，桌面工具仍可调用。 |
| 两条完整消息之间强制结束主 stdio 转发器 | [备用进程](../bridge/integration/stdio-standby.mjs)接管管道，继续收到 6 个增量，同一 App Server 上的同一线程完成，桌面回读为空闲。 |
| [独立管道反例](../bridge/integration/fragment-crash.mjs)中读入前 31 字节后强制结束转发器 | 备用端只能拿到剩余字节，当前 JSON 无法解析，下一条完整消息可解析。此反例使用合成消息，未损坏真实会话。 |

备用进程能保留管道，但不能取回已经从管道读走且尚未转出的数据。因此不能保证任意崩溃时刻都不影响桌面，尤其无法保证审批请求或响应完整送达。保留原生直连，等桌面提供独立于主通道的同实例接口，再评估启用日常实时控制。

## 复现

在 `bridge` 目录安装项目依赖后运行。启动与崩溃测试会创建临时原生实例。最后一项通过表示成功复现消息丢失。

```sh
npm run test:launch
npm run test:crash
npm run test:fragment
```
