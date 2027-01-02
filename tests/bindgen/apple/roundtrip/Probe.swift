// The package-owned Swift module of packages/compiler/test/e2e-bindgen-swift.test.mjs: one of each shape that crosses.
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

public func words(_ n: Int) -> AsyncStream<Int> {
  AsyncStream { all in for i in 0..<n { all.yield(i) }; all.finish() }
}
public enum Level { case low, middle, high }
public struct Limits {
  public let least: Int
  public let most: Int
  public init(least: Int, most: Int) { self.least = least; self.most = most }
}
public enum Shape { case circle(radius: Double), box(Limits), named(String, at: Level), nothing }
public enum Trouble: Error { case lost, broken(Level, why: String), below(URLError) }
public func next(_ level: Level) -> Level { level == .low ? .middle : .low }
public func area(_ shape: Shape) -> String {
  switch shape {
  case .circle(let r): return "r\(r)"
  case .box(let l): return "b\(l.most - l.least)"
  case .named(let n, let at): return "\(n)@\(at)"
  case .nothing: return "-"
  }
}
public func unit(_ name: String) -> Shape? { name == "box" ? .box(Limits(least: 0, most: 1)) : nil }
public func tighten(_ l: Limits) -> Limits { Limits(least: l.least + 1, most: l.most) }
public func half(_ n: Int32?) -> Int32? { n.flatMap { $0 % 2 == 0 ? $0 / 2 : nil } }
public func table(_ all: [String: Double?]) -> [String: [Double]?] { all.mapValues { $0.map { [$0, $0] } } }
public func sizes(_ all: [Int?]) -> [Bool] { all.map { $0 != nil } }
public func lateRefusal(_ which: Int32) async throws {
  switch which {
  case 0: throw Trouble.lost
  case 1: throw Trouble.broken(.high, why: "rust")
  default: throw Trouble.below(URLError(.timedOut))
  }
}
public func overload(_ url: URL) -> String { url.absoluteString }
@available(macOS 99.0, *) public func onlyLater() {}
