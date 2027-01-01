# Mac 菜单栏助手

[当前主路径](../../plugin/README.md)使用 Codex LAN Companion 插件和 macOS 桌面转发器。本文档描述独立菜单栏助手，适合只读快照和隔离实验，不是当前桌面共享安装流程。

[返回手机网关](../README.md) · [原生接入实验](../../research/desktop-attach.md)

## 启动方式

默认助手会在检测到 Codex 时自动连接独立的只读 API。菜单显示“只读 API 已就绪 · 未分享会话”时，没有选择会话或打开网关。只读连接意外断开后，助手会撤销分享并在约 1.5 秒后尝试重连一次。需重新选择会话并配对。助手本身退出后需要重新打开。详见[本机故障验证](../../research/launch-recovery.md)。

在 Finder 打开项目 `bridge` 目录的 `Codex Bridge.app`。这个本机启动器使用构建时的 Node 路径和工作区代码，项目所在的外置卷需已挂载。更换 Node 版本、移动项目或更新源码后，先在 `bridge` 目录运行 `npm run bundle:mac` 重新生成。首次构建需要 Node、npm、Swift 和 `npm ci --ignore-scripts`。

- 照常打开 Codex。助手用 macOS 的 [NSWorkspace 启动事件](https://developer.apple.com/documentation/appkit/nsworkspace/didlaunchapplicationnotification)和[退出事件](https://developer.apple.com/documentation/appkit/nsworkspace/didterminateapplicationnotification)检测 `/Applications/ChatGPT.app`，同时核对标识 `com.openai.codex`。它在启动时、系统唤醒后和每两秒核对运行实例。菜单栏的手机图标随 Codex 出现或隐藏。
- 在 Mac 复制需要分享的 `codex://threads/UUID` 链接或会话 UUID。点击手机图标，选择“分享剪贴板中的会话链接…”，确认 ID 和权限。只在点击时读取一次剪贴板。默认不会枚举或分享所有会话。
- 默认包只支持这台 Mac 上的浏览器。使用“复制配对链接”后，两分钟内在本机打开。局域网版可直接扫描二维码。停止分享、切换会话或原进程退出时，配对和网关失效。关闭桌面窗口但保留进程时，分享仍在继续。
- 助手本身在后台等待下一次 Codex 启动。重开 Codex 后不会继承上一次的配对。菜单里的“退出助手”会结束观察。未安装系统登录项。需要跨重启运行时可按 [Apple 登录项说明](https://support.apple.com/guide/mac-help/open-items-automatically-when-you-log-in-mh15189/mac)将本机启动器加入“登录时打开”。

## 连接模式

显式指定 `--socket` 时，助手在发现 Codex 后尝试初始化该连接。菜单会显示控制 API 是否就绪。连接成功后仍需选择会话才会打开网关。此参数需要已有可用的共享服务，不会给原应用添加监听入口。见[双通道实验](../../research/dual-api.md)。

| 模式 | 可用功能 | 限制 |
| --- | --- | --- |
| 默认 | 原生会话进度快照、命令输出和差异 | 独立只读 API，每次最多取最近 36 个条目，过滤后可能更少。页面可见时约 3 秒刷新。无逐字推送、审批、中断和完成通知 |
| `--queue` | 上述功能和排队追问 | 需要在 Mac 明确启用。入队不保证及时执行，可能在未来恢复该会话后执行并产生模型费用。关闭分享不撤回已经入队的消息 |
| `--socket` | 同一共享实例内的实时事件、发送、引导、中断和受支持的审批 | 需事先有持有目标任务的共享服务。仅用菜单栏模式 `npm run mac -- --socket /absolute/path/app.sock` 指定。由操作者核对服务归属，助手只验证所有者和线程是否加载 |

桌面快照由单独的 `codex app-server --stdio` 提供。它通过 `thread/read` 和 `thread/items/list` 读取已选择会话的可见记录，不调用 `thread/resume`。它可能把正在运行的原生任务报告为中断，因而网页隐藏推测的轮次状态，只显示最后同步时间。快照模式依靠浏览器刷新数据，不提供 SSE。该模式的写接口默认全部关闭，只有启用排队后才额外接受 `POST /api/threads/:id/queue` 和 `{"text":"…"}`，使用 `thread/queue/add`。出现超时先在 Mac 核实，避免重复提交。

## 构建局域网版

先退出已运行的助手。在 `bridge` 目录执行以下命令，用实际内网地址和手机信任的对应 IP 证书替换示例。私钥放在项目外。构建只保存路径。省略 `--queue` 即为只读。默认端口为 8787。

```sh
npm run bundle:mac -- --host 192.168.1.20 \
  --cert "$HOME/.codex-lan/lan-cert.pem" \
  --key "$HOME/.codex-lan/lan-key.pem" --queue
open "Codex Bridge.app"
```

需要在当前终端运行时可改用 `npm run mac -- …`。仅此启动方式额外支持 `--thread UUID`，在观察到桌面启动时为固定会话尝试开启新分享。不要将控制模式的 `--socket` 用于来源不明的服务。网关不会关闭已有外部 App Server。

## 本机复验

```sh
npm run bundle:mac
node integration/mac-launcher.mjs
npm run test:mac
node integration/mac-desktop.mjs --daemon
npm run test:queue
```

第一项测试要求测试前已退出菜单助手，临时启动并关闭默认本机版。窗口测试使用独立临时副本、临时配置和本机模拟模型。`--daemon` 是诊断命令，检查额外的桌面连接数，退出码 0 仅表示实验执行完毕。`npm run test:queue` 使用两个临时服务和无头 Chrome。仅在 Codex 的当前任务中可另行运行 `node integration/mac-read.mjs`，通过环境中的当前会话 ID 进行两次只读抽样。该检查只打印类型和条目计数。
