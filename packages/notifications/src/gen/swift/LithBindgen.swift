// SPDX-License-Identifier: MIT
// The Swift runtime of `lith bindgen swift`, shipped verbatim beside every generated `.gen.swift` (copied by
// the driver's bindgen command from the toolchain's compiler sources, like runtime/bincode-le.ts and transport.ts for the
// `.gen.ts` side). It is the Swift half of the one wire contract:
//   - Bincode-LE, byte for byte Rust `bincode` 1.x's default (bincode-le.ts is the TS half; both are checked against Rust
//     bincode by crates/lith-bindgen-conformance): bool / option tag u8 (0 | 1), fixed-width little-endian integers and
//     floats, str / bytes / seq / map = u64 count + items, enum = u32 case index + fields, structs = fields in order;
//     attachments = u32 index into the (pointer, length) table beside the stream. A reader refuses a count whose minimum
//     wire size exceeds what is left, nesting deeper than 64, bad tags, invalid UTF-8, truncated input, trailing bytes.
//   - the reply envelope of transport.ts: u8 0 + result, or u8 1 + str code + str message (a PlatformError).
//   - handles: retained native objects (boxed struct values, AsyncSequence iterators) the TS side holds as Leases, by u64 id.
//   - callbacks: TS functions the native side calls by u64 id through the module's installed `invoke`.
// Requests are copied into the reader when an entry is called (so asynchronous work may outlive the caller's buffers).
import Foundation

public typealias LithReplyFn = @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<UInt8>?, Int,
  UnsafePointer<UnsafeRawPointer?>?, UnsafePointer<Int>?, Int) -> Void
public typealias LithInvokeFn = @convention(c) (UInt64, UnsafePointer<UInt8>?, Int, UnsafePointer<UnsafeRawPointer?>?,
  UnsafePointer<Int>?, Int, Bool, UnsafeMutableRawPointer?, LithReplyFn) -> Void
public typealias LithDropFn = @convention(c) (UInt64) -> Void

struct LithBincodeError: Error { let message: String; init(_ message: String) { self.message = message } }
public struct LithPlatformError: Error { public let code: String; public let message: String }

let lithMaxDepth = 64

final class LithWriter {
  var bytes: [UInt8] = []
  var attachments: [Data] = []
  var depth = 0
  /// Told by a generated asynchronous method once it holds the objects its handles name (LithHandles.settle).
  var settle: () -> Void = {}
  func u8(_ v: UInt8) { bytes.append(v) }
  func fixed<T: FixedWidthInteger>(_ v: T) { withUnsafeBytes(of: v.littleEndian) { bytes.append(contentsOf: $0) } }
  func bool(_ v: Bool) { u8(v ? 1 : 0) }
  func f32(_ v: Float) { fixed(v.bitPattern) }
  func f64(_ v: Double) { fixed(v.bitPattern) }
  func tag(_ v: UInt32) { fixed(v) }
  func bytesInline(_ v: [UInt8]) { fixed(UInt64(v.count)); bytes.append(contentsOf: v) }
  func str(_ v: String) { bytesInline(Array(v.utf8)) }
  func attach(_ v: Data) { fixed(UInt32(attachments.count)); attachments.append(v) }
  /** The handles made for this message: the writer's until the message is delivered, the receiver's from then on. */
  private var made: [UInt64] = []
  func delivered() { made = [] }
  deinit { for id in made { LithHandles.remove(id) } }
  /** A handle result / argument, made for this message: u8 0 + u64 id. */
  func handle(_ id: UInt64) { made.append(id); u8(0); fixed(id) }
  func nest(_ f: () throws -> Void) throws {
    depth += 1
    defer { depth -= 1 }
    if depth > lithMaxDepth { throw LithBincodeError("bincode: nesting deeper than \(lithMaxDepth)") }
    try f()
  }
  func opt<T>(_ v: T?, _ f: (LithWriter, T) throws -> Void) throws {
    guard let v = v else { u8(0); return }
    u8(1)
    try nest { try f(self, v) }
  }
  func arr<C: Collection>(_ v: C, _ f: (LithWriter, C.Element) throws -> Void) throws {
    fixed(UInt64(v.count))
    try nest { for x in v { try f(self, x) } }
  }
  func map<K, V>(_ v: [K: V], _ fk: (LithWriter, K) throws -> Void, _ fv: (LithWriter, V) throws -> Void) throws {
    fixed(UInt64(v.count))
    try nest { for (k, x) in v { try fk(self, k); try fv(self, x) } }
  }
}

final class LithReader {
  let bytes: [UInt8]
  let attachments: [Data]
  var at = 0
  var depth = 0
  init(_ bytes: [UInt8], _ attachments: [Data]) { self.bytes = bytes; self.attachments = attachments }
  convenience init(_ p: UnsafePointer<UInt8>?, _ n: Int, _ bases: UnsafePointer<UnsafeRawPointer?>?, _ lengths: UnsafePointer<Int>?, _ count: Int) {
    let bytes = p.map { Array(UnsafeBufferPointer(start: $0, count: n)) } ?? []
    var atts: [Data] = []
    for i in 0..<count {
      let base = bases?[i]
      let len = lengths?[i] ?? 0
      atts.append(base.map { Data(bytes: $0, count: len) } ?? Data())
    }
    self.init(bytes, atts)
  }
  func need(_ n: Int) throws -> Int {
    guard n <= bytes.count - at else { throw LithBincodeError("bincode: unexpected end of input") }
    defer { at += n }
    return at
  }
  func fixed<T: FixedWidthInteger>(_: T.Type) throws -> T {
    let size = MemoryLayout<T>.size
    let o = try need(size)
    var v = T.zero
    withUnsafeMutableBytes(of: &v) { $0.copyBytes(from: bytes[o..<(o + size)]) }
    return T(littleEndian: v)
  }
  func u8() throws -> UInt8 { try fixed(UInt8.self) }
  func flag(_ what: String) throws -> Bool {
    let b = try u8()
    guard b <= 1 else { throw LithBincodeError("bincode: invalid \(what) tag \(b)") }
    return b == 1
  }
  func bool() throws -> Bool { try flag("bool") }
  func f32() throws -> Float { Float(bitPattern: try fixed(UInt32.self)) }
  func f64() throws -> Double { Double(bitPattern: try fixed(UInt64.self)) }
  func tag() throws -> UInt32 { try fixed(UInt32.self) }
  /** A count of items at least `min` (>= 1) wire bytes each that fit in what is left (checked before allocating). */
  func count(_ min: Int) throws -> Int {
    let n = try fixed(UInt64.self)
    guard min >= 1 else { throw LithBincodeError("bincode: zero-size elements have no count bound") }
    guard n <= UInt64(bytes.count - at) / UInt64(min) else { throw LithBincodeError("bincode: count \(n) exceeds the input") }
    return Int(n)
  }
  func bytesInline() throws -> [UInt8] { let n = try count(1); let o = try need(n); return Array(bytes[o..<(o + n)]) }
  func str() throws -> String {
    let n = try count(1)
    let o = try need(n)
    guard let s = String(bytes: bytes[o..<(o + n)], encoding: .utf8) else { throw LithBincodeError("bincode: invalid UTF-8") }
    return s
  }
  func attach() throws -> Data {
    let i = Int(try fixed(UInt32.self))
    guard i < attachments.count else { throw LithBincodeError("bincode: no attachment \(i)") }
    return attachments[i]
  }
  /** A handle argument: u8 0 + u64 id, or (in a batch program) u8 1 + u32 index of an earlier operation's result. */
  func handle(_ slots: [UInt64?]?) throws -> UInt64 {
    switch try u8() {
    case 0: return try fixed(UInt64.self)
    case 1:
      let i = Int(try fixed(UInt32.self))
      guard let slots = slots, i < slots.count, let h = slots[i] else { throw LithBincodeError("bindgen: invalid batch slot \(i)") }
      return h
    case let t: throw LithBincodeError("bindgen: invalid handle tag \(t)")
    }
  }
  func nest<T>(_ f: () throws -> T) throws -> T {
    depth += 1
    defer { depth -= 1 }
    if depth > lithMaxDepth { throw LithBincodeError("bincode: nesting deeper than \(lithMaxDepth)") }
    return try f()
  }
  func opt<T>(_ f: (LithReader) throws -> T) throws -> T? { try flag("option") ? try nest { try f(self) } : nil }
  func arr<T>(_ min: Int, _ f: (LithReader) throws -> T) throws -> [T] {
    let n = try count(min)
    return try nest { var out: [T] = []; out.reserveCapacity(n); for _ in 0..<n { out.append(try f(self)) }; return out }
  }
  func map<K: Hashable, V>(_ min: Int, _ fk: (LithReader) throws -> K, _ fv: (LithReader) throws -> V) throws -> [K: V] {
    let n = try count(min)
    return try nest { var out: [K: V] = [:]; for _ in 0..<n { let k = try fk(self); out[k] = try fv(self) }; return out }
  }
  func end() throws { guard at == bytes.count else { throw LithBincodeError("bincode: trailing bytes") } }
}

/** A struct value behind a handle (mutating methods and setters change the boxed copy). */
final class LithBox<T> { var value: T; init(_ value: T) { self.value = value } }

/**
 * An AsyncSequence's iterator behind a handle: the pull cursor TS iterates with next(). One next() at a time
 * (a second concurrent one is refused, not raced); releasing the handle ends a pending next() and drops the
 * iterator — and with it the sequence's listener. A framework's iterator may sit out a cancellation (StoreKit's
 * Transaction.updates does), so the wait is ours and its next() runs in a task of its own.
 */
final class LithCursor<I: AsyncIteratorProtocol>: LithCancellable, @unchecked Sendable {
  private let lock = NSLock()
  private var iterator: I?
  private var stop: (() -> Void)?
  private var cancelled = false
  init(_ iterator: I) { self.iterator = iterator }
  private func take() throws -> I {
    lock.lock(); defer { lock.unlock() }
    guard let it = iterator else { throw LithPlatformError(code: "INTERNAL", message: "a cursor's next() is already pending") }
    iterator = nil
    return it
  }
  private func put(_ it: I) { lock.lock(); iterator = it; lock.unlock() }
  func next() async throws -> I.Element? {
    let taken = LithSendable(try take())
    let (results, answer) = AsyncStream.makeStream(of: LithSendable<Result<I.Element?, Error>>.self)
    let pull = Task {
      var it = taken.value
      let result: Result<I.Element?, Error>
      do { result = .success(try await it.next()) } catch { result = .failure(error) }
      self.put(it)
      answer.yield(LithSendable(result))
      answer.finish()
    }
    whenCancelled {
      pull.cancel()
      answer.yield(LithSendable(.failure(CancellationError())))
      answer.finish()
    }
    for await result in results { return try result.value.get() }
    throw CancellationError()
  }
  private func whenCancelled(_ body: @escaping () -> Void) {
    lock.lock(); defer { lock.unlock() }
    if cancelled { body() } else { stop = body }
  }
  func cancel() {
    lock.lock(); defer { lock.unlock() }
    cancelled = true
    stop?()
    stop = nil
  }
}

protocol LithCancellable: AnyObject { func cancel() }

enum LithHandles {
  private static let lock = NSLock()
  private static var table: [UInt64: AnyObject] = [:]
  private static var next: UInt64 = 1
  static func put(_ object: AnyObject) -> UInt64 {
    lock.lock(); defer { lock.unlock() }
    let id = next
    next += 1
    table[id] = object
    return id
  }
  static func object(_ id: UInt64) throws -> AnyObject {
    lock.lock(); defer { lock.unlock() }
    guard let o = table[id] else { throw LithPlatformError(code: "INTERNAL", message: "the native object is closed") }
    return o
  }
  static func get<T>(_ id: UInt64, as: T.Type) throws -> T {
    let found = try object(id)
    guard let o = found as? T else { throw LithPlatformError(code: "INTERNAL", message: "handle \(id) is a \(type(of: found)), not a \(T.self)") }
    return o
  }
  static func box<T>(_ id: UInt64, as: T.Type) throws -> LithBox<T> { try get(id, as: LithBox<T>.self) }
  /** An Objective-C method declared non-null can still answer nil (the notification center does, outside a GUI session):
   *  Swift then holds a null reference and dies at its first use. Not inlined, so the check is not optimised away. */
  @inline(never) @_optimize(none) static func present(_ object: AnyObject) throws {
    if unsafeBitCast(object, to: UInt.self) == 0 { throw LithPlatformError(code: "INTERNAL", message: "the framework answered nil where its interface promises an object") }
  }
  // A release runs in a Task of its own and may overtake a call that was issued before it and has not looked its
  // handles up yet. So a call takes a ticket when it is issued and gives it back once it holds its objects (or ends),
  // and a release waits for the tickets that were out when it ran.
  private static var ticket: UInt64 = 0
  private static var unsettled: Set<UInt64> = []
  private static var released: [(after: UInt64, id: UInt64)] = []
  static func begin() -> UInt64 {
    lock.lock(); defer { lock.unlock() }
    ticket += 1
    unsettled.insert(ticket)
    return ticket
  }
  static func settle(_ t: UInt64) {
    lock.lock()
    var objects: [AnyObject] = []
    if unsettled.remove(t) != nil {
      let oldest = unsettled.min() ?? UInt64.max
      released.removeAll { r in
        if r.after >= oldest { return false }
        if let o = table.removeValue(forKey: r.id) { objects.append(o) }
        return true
      }
    }
    lock.unlock()
    for o in objects { (o as? LithCancellable)?.cancel() }
  }
  /** The object goes away after the unlock: its deinit may use the table. */
  static func remove(_ id: UInt64) {
    lock.lock()
    var object: AnyObject?
    if unsettled.isEmpty { object = table.removeValue(forKey: id) } else { released.append((ticket, id)) }
    lock.unlock()
    (object as? LithCancellable)?.cancel()
  }
}

/** A TS callback; the TS side is told to drop it when the last Swift closure holding it goes away. */
final class LithCallback {
  let id: UInt64
  let invokeFn: LithInvokeFn?
  let dropFn: LithDropFn?
  init(_ id: UInt64, _ invoke: LithInvokeFn?, _ drop: LithDropFn?) { self.id = id; invokeFn = invoke; dropFn = drop }
  deinit { dropFn?(id) }
  // The provider can unlink its file as soon as this closure returns. Transfer
  // ownership of a new directory entry to the receiver, never buffer the file.
  func capture(_ source: URL?) {
    guard invokeFn != nil else { return }
    let w = LithWriter()
    if let source = source, source.isFileURL {
      // Hard links cannot cross volumes. A writable provider directory on
      // another volume can still keep the inode alive under a fresh name.
      for dir in [FileManager.default.temporaryDirectory, source.absoluteURL.deletingLastPathComponent()] {
        let staged = dir.appendingPathComponent(UUID().uuidString)
        do { try FileManager.default.linkItem(at: source, to: staged) } catch { continue }
        w.u8(1)
        w.str(staged.absoluteString)
        invoke(w, sync: false)
        return
      }
    }
    w.u8(0)
    invoke(w, sync: false)
  }
  /** Calls the TS function with the arguments in `w`; a "native-sync" callback is answered before this returns. */
  func invoke(_ w: LithWriter, sync: Bool) {
    guard let invokeFn = invokeFn else { return }
    LithBindgen.pinned(w) { bytes, len, bases, lengths, count in invokeFn(id, bytes, len, bases, lengths, count, sync, nil, lithIgnoreReply) }
    w.delivered()
  }
}
private let lithIgnoreReply: LithReplyFn = { _, _, _, _, _, _ in }

enum LithBindgen {
  static func unsupported(_ what: String, _ needs: String) -> LithPlatformError {
    LithPlatformError(code: "UNSUPPORTED_OS", message: "\(what) needs \(needs)")
  }
  static func url(_ s: String) throws -> URL {
    guard let u = URL(string: s) else { throw LithPlatformError(code: "INTERNAL", message: "not a URL: \(s)") }
    return u
  }
  static func uuid(_ s: String) throws -> UUID {
    guard let u = UUID(uuidString: s) else { throw LithPlatformError(code: "INTERNAL", message: "not a UUID: \(s)") }
    return u
  }
  static func decimal(_ s: String) throws -> Decimal {
    guard let d = Decimal(string: s, locale: Locale(identifier: "en_US_POSIX")) else { throw LithPlatformError(code: "INTERNAL", message: "not a decimal: \(s)") }
    return d
  }
  static func decimalString(_ d: Decimal) -> String { NSDecimalNumber(decimal: d).description(withLocale: Locale(identifier: "en_US_POSIX")) }

  /** The bytes and attachments of `w`, pinned for the duration of `body`. */
  static func pinned(_ w: LithWriter, _ body: (UnsafePointer<UInt8>?, Int, UnsafePointer<UnsafeRawPointer?>?, UnsafePointer<Int>?, Int) -> Void) {
    func pin(_ i: Int, _ bases: [UnsafeRawPointer?]) {
      if i == w.attachments.count {
        let lengths = w.attachments.map { $0.count }
        w.bytes.withUnsafeBufferPointer { b in
          bases.withUnsafeBufferPointer { bp in lengths.withUnsafeBufferPointer { lp in body(b.baseAddress, b.count, bp.baseAddress, lp.baseAddress, bases.count) } }
        }
        return
      }
      w.attachments[i].withUnsafeBytes { pin(i + 1, bases + [$0.baseAddress]) }
    }
    pin(0, [])
  }
  static func errorReply(_ error: Error) -> LithWriter {
    let f = LithWriter()
    f.u8(1)
    switch error {
    case let e as LithPlatformError: f.str(e.code); f.str(e.message)
    case let e as LithBincodeError: f.str("INTERNAL"); f.str(e.message)
    case is CancellationError: f.str("USER_CANCELLED"); f.str("cancelled")
    default: f.str("INTERNAL"); f.str(String(describing: error))
    }
    return f
  }
  static func send(_ fn: LithReplyFn, _ ctx: UnsafeMutableRawPointer?, _ w: LithWriter) {
    pinned(w) { bytes, len, bases, lengths, count in fn(ctx, bytes, len, bases, lengths, count) }
    w.delivered()
  }
  /** A synchronous entry: the reply is delivered before this returns. */
  static func reply(_ fn: LithReplyFn, _ ctx: UnsafeMutableRawPointer?, _ body: (LithWriter) throws -> Void) {
    let w = LithWriter()
    w.u8(0)
    do { try body(w) } catch { send(fn, ctx, errorReply(error)); return }
    send(fn, ctx, w)
  }
  /** An asynchronous entry: the work runs on the main actor when `main`, else on the cooperative pool; one reply. */
  static func run(_ main: Bool, _ fn: LithReplyFn, _ ctx: UnsafeMutableRawPointer?, _ body: @escaping (LithWriter) async throws -> Void) {
    let box = LithSendable(ctx)
    let ticket = LithHandles.begin()
    let work: () async -> Void = {
      let w = LithWriter()
      w.settle = { LithHandles.settle(ticket) }
      defer { w.settle() }
      w.u8(0)
      do { try await body(w) } catch { send(fn, box.value, errorReply(error)); return }
      send(fn, box.value, w)
    }
    if main { Task { @MainActor in await work() } } else { Task { await work() } }
  }
  /** A release: on the main actor when `main`, and it takes no ticket of its own. */
  static func release(_ main: Bool, _ fn: LithReplyFn, _ ctx: UnsafeMutableRawPointer?, _ handle: UInt64) {
    let box = LithSendable(ctx)
    let work: () async -> Void = {
      LithHandles.remove(handle)
      let w = LithWriter()
      w.u8(0)
      send(fn, box.value, w)
    }
    if main { Task { @MainActor in await work() } } else { Task { await work() } }
  }
  static func dropped(_ error: Error) {
    FileHandle.standardError.write(Data("lith: a callback's argument could not be encoded, the call is dropped: \(error)\n".utf8))
  }
}

/** The reply context crosses into a Task unchanged (the TS side owns what it points to until the reply). */
struct LithSendable<T>: @unchecked Sendable { let value: T; init(_ value: T) { self.value = value } }
