import AppKit
import CoreImage
import Foundation

let workspace = NSWorkspace.shared
let center = workspace.notificationCenter
let expected = URL(fileURLWithPath: "/Applications/ChatGPT.app").standardizedFileURL.path
let parent = getppid()
let control = CommandLine.arguments.contains("--control")
let queue = CommandLine.arguments.contains("--queue")
let interactive = control || queue || CommandLine.arguments.contains("--menu")
var previous: [pid_t]?

func emit(_ text: String) {
    print(text)
    fflush(stdout)
}

final class Menu: NSObject {
    private var icon: NSStatusItem?
    private var panel: NSWindow?
    private var active = false
    private var standby = false
    private var timer: Timer?
    private var link: String?

    func update() {
        if previous?.isEmpty != false {
            if let item = icon { NSStatusBar.system.removeStatusItem(item) }
            icon = nil
            clear()
            return
        }
        if icon == nil {
            icon = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        }
        icon?.button?.image = NSImage(systemSymbolName: active ? "iphone.radiowaves.left.and.right" : "iphone", accessibilityDescription: "Codex Bridge")
        icon?.button?.toolTip = "Codex Bridge"
        let menu = NSMenu()
        func add(_ title: String, _ action: Selector?) {
            let entry = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
            entry.target = self
        }
        let controlTitle = active ? "Codex Bridge · 可控制" : standby ? "控制 API 已就绪 · 未分享会话" : "控制 API 未连接"
        add(control ? controlTitle : queue ? "Codex Bridge · 可排队追问" : standby ? "只读 API 已就绪 · 未分享会话" : "Codex Bridge · 只读", nil)
        add("分享剪贴板中的会话链接…", #selector(share))
        if active {
            add("生成新配对链接", #selector(pair))
            add("停止分享并撤销配对", #selector(stop))
        }
        menu.addItem(.separator())
        add("退出助手", #selector(quit))
        icon?.menu = menu
    }

    func clear() {
        panel?.orderOut(nil)
        panel = nil
        timer?.invalidate()
        link = nil
    }

    @objc func quit() { exit(0) }
    @objc func stop() { emit("stop") }
    @objc func pair() { emit("pair") }
    @objc func copyLink() {
        guard let url = link else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url, forType: .string)
    }

    @objc func share() {
        let text = NSPasteboard.general.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let prefix = "codex://threads/"
        let id = text.hasPrefix(prefix) ? String(text.dropFirst(prefix.count)) : text
        guard let uuid = UUID(uuidString: id) else {
            show("请先复制一条 Codex 会话链接", "接受 codex://threads/UUID 或会话 UUID。")
            return
        }
        let alert = NSAlert()
        let mode = control ? "可查看消息、发消息、中断和审批" : queue ? "可查看进度和排队发消息，执行时会使用模型额度" : "只读查看消息、命令输出和差异"
        alert.messageText = "分享这条会话？"
        alert.informativeText = "\(id)\n\n配对设备\(mode)。原配对将失效。"
        alert.addButton(withTitle: "分享")
        alert.addButton(withTitle: "取消")
        NSApp.activate(ignoringOtherApps: true)
        if alert.runModal() == .alertFirstButtonReturn { emit("share " + uuid.uuidString.lowercased()) }
    }

    func show(_ title: String, _ description: String, url: String? = nil) {
        clear()
        link = url
        let stack = NSStackView()
        stack.orientation = .vertical
        stack.spacing = 14
        let heading = NSTextField(labelWithString: title)
        heading.font = .boldSystemFont(ofSize: 17)
        stack.addArrangedSubview(heading)
        if let url = url {
            if url.hasPrefix("https://"), let filter = CIFilter(name: "CIQRCodeGenerator") {
                filter.setValue(Data(url.utf8), forKey: "inputMessage")
                if let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 6,y: 6)) {
                    let image = NSImage(size: output.extent.size)
                    image.addRepresentation(NSCIImageRep(ciImage: output))
                    let view = NSImageView(image: image)
                    view.wantsLayer = true
                    view.layer?.backgroundColor = NSColor.white.cgColor
                    stack.addArrangedSubview(view)
                }
            }
            stack.addArrangedSubview(NSButton(title: "复制配对链接",target: self,action: #selector(copyLink)))
            timer = Timer.scheduledTimer(withTimeInterval: 120,repeats: false) { [weak self] _ in self?.clear() }
        }
        stack.addArrangedSubview(NSTextField(labelWithString: description))
        let size = stack.fittingSize
        let win = NSWindow(contentRect: NSMakeRect(0,0,size.width+64,size.height+64), styleMask:[.titled,.closable], backing:.buffered,defer:false)
        win.isReleasedWhenClosed = false
        win.title = "Codex Bridge"
        win.contentView?.addSubview(stack)
        stack.frame = NSRect(origin:NSPoint(x:32,y:32),size:size)
        win.center()
        win.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        panel = win
    }

    func receive(_ line: String) {
        guard let msg = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String:Any] else { return }
        active = msg["state"] as? String == "ready"
        standby = msg["state"] as? String == "standby"
        update()
        if previous?.isEmpty != false { return }
        if let url = msg["link"] as? String {
            let local = url.hasPrefix("http://127.") || url.hasPrefix("https://127.")
            show(local ? "仅此 Mac 可用" : "手机扫码配对", "链接仅可使用一次，两分钟后过期。",url:url)
        } else if msg["state"] as? String == "error" {
            show("未能分享会话", "请核对会话、服务地址和网关端口。")
        } else { clear() }
    }
}

let menu = interactive ? Menu() : nil
// Reconcile full snapshots after wake and on a timer as well as notifications.
func refresh() {
    if getppid() != parent { exit(0) }
    let running = NSRunningApplication.runningApplications(withBundleIdentifier: "com.openai.codex")
        .filter { !$0.isTerminated && $0.bundleURL?.standardizedFileURL.path == expected }
        .map { $0.processIdentifier }.sorted()
    if previous != running {
        previous = running
        emit(String(describing:running))
        menu?.update()
    }
}
if interactive {
    NSApplication.shared.setActivationPolicy(.accessory)
    DispatchQueue.global().async {
        while let line = readLine() {
            DispatchQueue.main.async { menu?.receive(line) }
        }
        exit(0)
    }
}
for name in [NSWorkspace.didLaunchApplicationNotification,
             NSWorkspace.didTerminateApplicationNotification,
             NSWorkspace.didWakeNotification] {
    _ = center.addObserver(forName: name, object: nil, queue: .main) { _ in refresh() }
}
let timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in refresh() }
refresh()
if interactive { NSApp.run() }
else if !CommandLine.arguments.contains("--once") { RunLoop.main.run() }
