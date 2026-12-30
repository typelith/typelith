// The package-owned Swift module of packages/bindgen-darwin/test/roundtrip.test.mjs: one of each shape that crosses.
import Foundation

public final class Thing {
  private static let lock = NSLock()
  private static var count: Int32 = 0
  static func counted(_ by: Int32) -> Int32 { lock.lock(); defer { lock.unlock() }; count += by; return count }
  public let n: Int32
  public init(n: Int32) { self.n = n; _ = Thing.counted(1) }
  deinit { _ = Thing.counted(-1) }
}
public struct Refused: Error, CustomStringConvertible { public var description: String { "refused by Probe" } }

public func live() -> Int32 { Thing.counted(0) }
public func twice(a: Thing) -> Int32 { a.n * 2 }
public func refuse() throws -> Int32 { throw Refused() }
public func later(n: Int32) async throws -> Thing {
  try await Task.sleep(nanoseconds: 1_000_000)
  return Thing(n: n + 1)
}
public func each(n: Int32, _ f: @escaping (Int32) -> Void) async {
  await withCheckedContinuation { done in
    DispatchQueue.global().async {
      for i in 0..<n { f(i) }
      done.resume()
    }
  }
}
public func reverse(d: Data) -> Data { Data(d.reversed()) }
public func startsWith(prefix: String) -> NSPredicate { NSPredicate(format: "SELF BEGINSWITH %@", prefix) }
public func matches(_ p: NSPredicate, _ s: String) -> Bool { p.evaluate(with: s) }
public func slow(a: Thing) async -> Int32 { a.n }
public struct Ticks: AsyncSequence {
  public typealias Element = Int
  public struct AsyncIterator: AsyncIteratorProtocol {
    var n = 0
    public mutating func next() async throws -> Int? {
      n += 1
      // never resumes and never looks at cancellation, as StoreKit's Transaction.updates does not
      if n > 1 { await withUnsafeContinuation { (_: UnsafeContinuation<Void, Never>) in } }
      return n
    }
  }
  public func makeAsyncIterator() -> AsyncIterator { AsyncIterator() }
}
public func ticks() -> Ticks { Ticks() }
@MainActor public func onMain() -> Int32 { Thread.isMainThread ? 1 : 0 }
