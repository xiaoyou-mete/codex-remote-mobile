# 在原生桌面的 stdio 连接上验证 Bridge

后续的[启动与故障隔离测试](launch-recovery.md)覆盖手机网关和主转发进程分别崩溃的场景，记录了主转发进程丢失半条消息的反例。

## 结论

本机桌面版 `26.1218.102019`、CLI `0.180.0-alpha.5.1`。隔离桌面副本保留了 stdio 和桌面提供的工具绑定。在同一个 App Server 进程、同一条测试会话内，手机尺寸 Chrome 在审批挂起后配对并取消本轮，随后追问并看到流式回复。整个流程不依赖本地会话文件。

**日常应用仍按原方式运行。** 本实验需要在启动临时副本时接入转发器。它无法接入已经建立好的匿名 stdio 管道。原生应用、登录项、用户配置和菜单栏助手的默认模式均未修改。

## 结构与边界

```text
隔离原生窗口 ─ stdio ─ JSON-RPC 转发器 ─ stdio ─ 随应用提供的 Codex CLI
                          │
                      Codex Bridge
                          │
                      本机手机网关
                          │
                      Chrome 390 × 844
```

[同版本启动实现](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server/src/lib.rs#L814-L894)只选一个本地传输。[宿主工具绑定](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/app-server/src/message_processor.rs#L442-L447)在 stdio 分支中加载。因此本实验共用一次 [App Server 协议](https://learn.chatgpt.com/docs/app-server)握手和已有的订阅，没有让原服务额外开放网络端口，也没有第二个独立协议会话。

1. [启动器](../bridge/integration/desktop-stdio.mjs)创建私有临时目录、模拟模型和隐藏桌面副本。仅为该副本提供 `CODEX_CLI_PATH`，将启动检查直接交给原版 CLI。这个入口是当前构建的实现细节，尚未找到长期兼容承诺。
2. [临时进程启动代码](../bridge/integration/stdio-launch.c)为这次新启动创建两组管道，在原有进程位置执行随应用提供的 CLI。转发器仅接收标准流、测试目录和最小 PATH。未更改安装包、宿主绑定或审批策略。模拟任务使用临时目录的只读沙箱和人工审核。
3. [stdio 客户端](../bridge/src/stdio-client.mjs)保留原生 JSON 行的字节。Bridge 自己发起的 API 调用使用随机前缀关联响应。其他原生响应照常转发。只为明确选择的会话分发事件，避免第二次 `initialize` 和 `thread/resume`。桌面先回答就使手机待办失效。
4. [隔离会话验证](../bridge/integration/stdio-host.mjs)在检查进程归属及桌面工具后启动合成任务。先有待审批，再开启回环网关并配对 Chrome。测试只取消精确匹配的 `/usr/bin/true` 审批。配对票据通过测试目录内的控制通道传给测试浏览器，终端不打印链接。
5. [网关](../bridge/src/gateway.mjs)和原来的浏览器页面直接复用。测试结束后只关闭临时浏览器、匹配到的临时副本及其资源。

## 实测

| 检查 | 观察 |
| --- | --- |
| 多进程选择 | 启动时可能先后出现多个服务。只让一个通过原生副本进程树核对、已提供 `read_thread` 的进程执行任务 |
| 工具可用性 | 前后 `codex_app` 均为 `connected`，两次工具名集合相同，共 47 个。实际调用了 `read_thread` 四次，均匹配测试会话 |
| 审批前 | `thread/read` 返回 `active` 和 `waitingOnApproval`，桌面工具独立回读也看到等待状态 |
| 浏览器 | 配对后刷新仍显示待办。点击“取消本轮”，首次提交返回 202，重复提交返回 409 |
| 审批后 | 收到 `serverRequest/resolved`，对应的命令为 `declined`，本轮为 `interrupted`。桌面工具回读恢复 `idle` |
| 浏览器追问 | 页面先渲染部分文字，再显示完整回复。测试模型产生 10 段文本，首段早于该轮结束约 0.9 秒。此数字由模拟输出节奏决定，不能用作局域网延迟 |
| 协议单测 | 分片 UTF-8、原始字节、返回 ID 分离、超时后的迟到响应、电脑先处理、观察代码抛错后撤销手机权限并继续转发 |

## 复现

需要安装当前桌面版本、Xcode 命令行工具、Node 26 和 Chrome。在 `bridge` 目录执行以下命令。原生集成测试需要可运行图形应用的 macOS 桌面环境。

```sh
npm ci --ignore-scripts
npm test
npm run test:stdio
```

启动时工具清单可能暂时为空。曾有一轮固定等待后未列出工具，模型请求数为 0。现在等待桌面提供 `read_thread`，超时会报错。不会改为另一条会话执行。

## 尚未验证

- 测试的首条消息由测试程序通过同一 stdio API 发起，未手动点击原生输入框。桌面 API 状态已核对，未目视核实原生卡片是否消失。
- 观察器在审批发出前已选择测试会话。手机可以后加入。尚不能找回 Bridge 开始观察之前已经发出的 stdio 请求。
- 仅验证了手机尺寸 Chrome 和回环网络。没有使用实体手机，也没有通过日常账号执行真实任务。
- 转发器会经过原生协议流。应用层观察回调错误已覆盖，转发进程本身崩溃或阻塞仍可能中断桌面连接。覆盖 CLI 路径也可能影响 Git 集成、插件与应用更新。47 个工具中只实际调用了一个。
- 本次没有向日常桌面部署转发器。日常实例可继续用[菜单栏助手](../bridge/macos/README.md)读进度。要保证完全沿用现有启动方式且隔离转发器崩溃，仍需要原生应用提供额外受支持的本地客户端入口。
