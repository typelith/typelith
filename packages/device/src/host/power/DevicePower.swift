import Foundation
import IOKit.ps
import notify

// Neither observer tokens nor dispatch blocks cross the Swift boundary.
public final class PowerUpdates {
    private let observers: [NSObjectProtocol]
    private let source: Int32?

    public init(_ changed: @escaping () -> Void) {
        observers = [ProcessInfo.thermalStateDidChangeNotification, .NSProcessInfoPowerStateDidChange].map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { _ in changed() }
        }
        var token: Int32 = 0
        let result = notify_register_dispatch(kIOPSNotifyAnyPowerSource, &token, .main) { _ in changed() }
        source = result == NOTIFY_STATUS_OK ? token : nil
    }

    public var watchesSources: Bool { source != nil }

    deinit {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        if let source { notify_cancel(source) }
    }
}
