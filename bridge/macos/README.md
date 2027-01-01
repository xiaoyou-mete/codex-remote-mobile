# Mac 菜单栏助手

> 当前主路径是 [Codex LAN Companion 插件](../../plugin/README.md) 和 macOS 桌面转发器。本文档只保留独立菜单栏助手的运行说明。

## 构建和启动

~~~sh
cd bridge
npm ci --ignore-scripts
npm run bundle:mac
open "Codex Bridge.app"
~~~

移动项目或更新源码后重新执行 npm run bundle:mac。这个助手适合独立只读快照和隔离实验，手机实时控制桌面已有会话请使用插件桌面转发器。

## 常用模式

| 模式 | 作用 |
| --- | --- |
| 默认 | 查看选定桌面会话的进度快照、命令输出和差异 |
| --queue | 在快照模式下允许排队追问 |
| --socket PATH | 连接已有共享 App Server，启用实时事件、发送、中断和支持的审批 |

局域网构建示例：

~~~sh
npm run bundle:mac -- --host 192.168.1.20 \
  --cert "$HOME/.codex-lan/lan-cert.pem" \
  --key "$HOME/.codex-lan/lan-key.pem" --queue
open "Codex Bridge.app"
~~~

完整桌面共享安装方式见 [插件说明](../../plugin/README.md)。
