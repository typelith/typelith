// The native module of the handle ownership probe (packages/compiler/test/bindgen-swift-ownership.test.mjs).
public var live = 0
/** What a Thing does while it goes away. */
public var onDeinit: (() -> Void)?

public final class Thing {
  public let n: Swift.Int32
  public init(n: Swift.Int32) { self.n = n; live += 1 }
  deinit { live -= 1; onDeinit?() }
}
struct Refused: Error {}

public func pair(n: Swift.Int32) -> [Probe.Thing] { [Thing(n: n), Thing(n: n + 1)] }
public func sum(a: Probe.Thing, b: Probe.Thing) -> Swift.Int32 { a.n + b.n }
public func refuse(a: Probe.Thing) throws -> Swift.Int32 { throw Refused() }
public func later(n: Swift.Int32) async throws -> Probe.Thing { if n < 0 { throw Refused() }; return Thing(n: n) }
