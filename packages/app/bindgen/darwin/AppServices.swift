import Foundation
import AppKit
import ServiceManagement
import StoreKit

public struct LocaleSettings {
  public let language: String
  public let timeZone: String
  public let hour24: Bool
  public let measurement: String
}

public enum Application {
  public static var identifier: String? { Bundle.main.bundleIdentifier }
  public static var bundled: Bool { Bundle.main.bundleURL.pathExtension.lowercased() == "app" }
  public static var temporaryDirectory: String { FileManager.default.temporaryDirectory.path }
  public static func supportDirectory() throws -> String {
    try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false).path
  }
  public static func cacheDirectory() throws -> String {
    try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: false).path
  }

  public static func currentLocale() -> LocaleSettings {
    let locale = Locale.autoupdatingCurrent
    let clock = locale.hourCycle
    return LocaleSettings(language: locale.identifier(.bcp47), timeZone: TimeZone.autoupdatingCurrent.identifier,
                          hour24: clock == .zeroToTwentyThree || clock == .oneToTwentyFour,
                          measurement: locale.measurementSystem.identifier)
  }
}

public final class LocaleObserver {
  private let tokens: [NSObjectProtocol]

  public init(_ changed: @escaping () -> Void) {
    tokens = [NSLocale.currentLocaleDidChangeNotification, NSNotification.Name.NSSystemTimeZoneDidChange].map { name in
      NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { _ in changed() }
    }
  }

  deinit {
    for token in tokens { NotificationCenter.default.removeObserver(token) }
  }
}

public final class Completion {
  private let token: NSObjectProtocol

  public init(_ name: String) {
    token = ProcessInfo.processInfo.beginActivity(
      options: [.userInitiated, .suddenTerminationDisabled, .idleSystemSleepDisabled], reason: name)
  }

  deinit { ProcessInfo.processInfo.endActivity(token) }
}

public enum LoginState {
  case notRegistered, enabled, requiresApproval, notFound
}

public enum LoginItem {
  public static func status() throws -> LoginState {
    switch SMAppService.mainApp.status {
    case .enabled: return .enabled
    case .notRegistered: return .notRegistered
    case .requiresApproval: return .requiresApproval
    case .notFound: return .notFound
    @unknown default: throw CocoaError(.featureUnsupported)
    }
  }

  public static func register() throws { try SMAppService.mainApp.register() }
  public static func unregister() async throws { try await SMAppService.mainApp.unregister() }
}

@MainActor public enum Desktop {
  public static func badge(_ label: String?) {
    NSApplication.shared.dockTile.badgeLabel = label
  }

  public static func reveal(_ path: String) {
    NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
  }

  public static func dialog(_ message: String, _ confirm: Bool) async -> Bool {
    let app = NSApplication.shared
    let alert = NSAlert()
    alert.messageText = message
    alert.addButton(withTitle: "OK")
    if confirm { alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}" }
    if let window = app.mainWindow ?? app.keyWindow ?? app.windows.first(where: { $0.canBecomeMain }) {
      return await alert.beginSheetModal(for: window) == .alertFirstButtonReturn
    }
    return alert.runModal() == .alertFirstButtonReturn
  }

  public static func review() -> Bool {
    guard let receipt = Bundle.main.appStoreReceiptURL, FileManager.default.fileExists(atPath: receipt.path) else { return false }
    SKStoreReviewController.requestReview()
    return true
  }
}

// The window host owns the delegate, including launches received before this package subscribes.
// The observer only wakes the reader. A synchronous take also orders a live subscription after its backlog.
public final class LaunchObserver {
  private let token: NSObjectProtocol

  public init(_ available: @escaping () -> Void) {
    token = NotificationCenter.default.addObserver(forName: Notification.Name("LapisLaunchAvailable"),
                                                    object: nil, queue: nil) { _ in available() }
  }

  public func take() throws -> [[String]] {
    let batches = NSMutableArray()
    NotificationCenter.default.post(name: Notification.Name("LapisTakeLaunches"), object: batches)
    guard let result = batches as? [[String]] else { throw CocoaError(.coderInvalidValue) }
    return result
  }

  deinit { NotificationCenter.default.removeObserver(token) }
}
