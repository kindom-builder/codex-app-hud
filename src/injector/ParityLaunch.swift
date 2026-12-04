import AppKit
import Darwin
import Foundation

final class WorkspaceSnapshots {
    private var published: [pid_t]?

    func emit(_ pids: [pid_t]) {
        guard pids != published else { return }
        published = pids
        let values = pids.map(String.init).joined(separator: ",")
        FileHandle.standardOutput.write(Data("[\(values)]\n".utf8))
    }
}

let parentPID = getppid()
guard parentPID > 1 else { exit(1) }
let parentExit = DispatchSource.makeProcessSource(identifier: parentPID, eventMask: .exit, queue: .main)
parentExit.setEventHandler { exit(0) }
parentExit.resume()
guard getppid() == parentPID else { exit(1) }

let snapshots = WorkspaceSnapshots()
let observation = NSWorkspace.shared.observe(\.runningApplications, options: [.initial, .new]) { workspace, change in
    let applications = change.newValue ?? workspace.runningApplications
    let pids = applications.filter { app in
        app.bundleIdentifier == "com.openai.codex" &&
        app.bundleURL?.path == "/Applications/ChatGPT.app" &&
        app.processIdentifier > 0
    }.map(\.processIdentifier).sorted()

    DispatchQueue.main.async { snapshots.emit(pids) }
}

withExtendedLifetime((observation, parentExit)) {
    RunLoop.main.run()
}
