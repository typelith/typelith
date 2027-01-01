import AppKit

extension NSSavePanel {
    // The sender is Any?, which has no wire representation.
    @MainActor public func cancel() { cancel(nil) }
}
