import AppKit

@MainActor
final class ComposerLauncher: NSObject, NSApplicationDelegate {
    private var helper: Process?

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let script = Bundle.main.url(
            forResource: "start-hud", withExtension: "command", subdirectory: "hud/scripts"
        ) else {
            showStartupError()
            return
        }

        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/bash")
        process.arguments = [script.path, "--dialog", "--parity"]
        process.terminationHandler = { _ in
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
        do {
            try process.run()
            helper = process
        } catch {
            showStartupError()
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: "com.openai.codex")
        let installedPaths = ["/Applications/ChatGPT.app", "/Applications/Codex.app"]
        if apps.count == 1, let path = apps[0].bundleURL?.path, installedPaths.contains(path) {
            apps[0].activate(options: [])
        }
        return false
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let helper, helper.isRunning { helper.terminate() }
    }

    private func showStartupError() {
        let alert = NSAlert()
        alert.messageText = "Codex 会话统计未能启动"
        alert.informativeText = "启动器的本地文件缺失或无法运行。请重新生成启动器。"
        alert.runModal()
        NSApp.terminate(nil)
    }
}

@main
enum LauncherApplication {
    @MainActor
    static func main() {
        let app = NSApplication.shared
        let launcher = ComposerLauncher()
        app.delegate = launcher
        withExtendedLifetime(launcher) { app.run() }
    }
}
