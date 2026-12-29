// The Swift half of the shared Bincode-LE vectors. tests/bindgen/bincode-vectors.jsonl is written by Rust
// bincode 1.x (crates/lith-bindgen-conformance/tests/vectors.rs; the TS half is packages/compiler/test/
// bindgen-bincode.test.mjs). For every vector this checks the cursor of LithBindgen.swift — the very file `lith bindgen
// swift` ships beside each .gen.swift — with the combinators a .gen.swift composes (opt / arr / map / tag / fixed-width):
//   1. LithReader decodes Rust's bytes to the vector's value and consumes all of them;
//   2. LithWriter writes Rust's bytes back, byte for byte — except where the value holds a map of two or more entries:
//      a Swift Dictionary iterates in its own order, so there the bytes must decode back to the value and have Rust's length.
// Build and run on a Mac (not run on Linux: no Swift toolchain there), from the repository root:
//   swiftc -O packages/compiler/src/bindgen/LithBindgen.swift tests/bindgen/apple/vectors/main.swift -o /tmp/lith-vectors
//   /tmp/lith-vectors tests/bindgen/bincode-vectors.jsonl
import Foundation

indirect enum VSchema {
  case bool, u8, u16, u32, u64, i8, i16, i32, i64, f32, f64, str, bytes
  case opt(VSchema), arr(VSchema), map(VSchema, VSchema), tuple([VSchema]), enumeration([[VSchema]])
}

/** A vector's value; floats by bit pattern (NaN == NaN, 0.0 != -0.0: the bytes are what must match). */
indirect enum VValue: Hashable {
  case bool(Bool), u(UInt64), i(Int64), f32(UInt32), f64(UInt64), str(String), bytes([UInt8])
  case opt(VValue?), seq([VValue]), map([VValue: VValue]), tag(UInt32, [VValue])
}

struct VectorError: Error, CustomStringConvertible { let description: String }
func fail(_ message: String) -> VectorError { VectorError(description: message) }

func unhex(_ text: String) throws -> [UInt8] {
  let cs = Array(text.utf8)
  guard cs.count % 2 == 0 else { throw fail("odd hex length") }
  return try stride(from: 0, to: cs.count, by: 2).map { i -> UInt8 in
    guard let b = UInt8(String(decoding: cs[i..<(i + 2)], as: UTF8.self), radix: 16) else { throw fail("bad hex") }
    return b
  }
}
func hex(_ bytes: [UInt8]) -> String { bytes.map { String(format: "%02x", $0) }.joined() }

func schema(_ j: Any) throws -> VSchema {
  if let s = j as? String {
    switch s {
    case "bool": return .bool
    case "u8": return .u8
    case "u16": return .u16
    case "u32": return .u32
    case "u64": return .u64
    case "i8": return .i8
    case "i16": return .i16
    case "i32": return .i32
    case "i64": return .i64
    case "f32": return .f32
    case "f64": return .f64
    case "str": return .str
    case "bytes": return .bytes
    default: throw fail("unknown schema \(s)")
    }
  }
  guard let a = j as? [Any], let kind = a.first as? String, a.count >= 2 else { throw fail("bad schema") }
  switch kind {
  case "opt": return .opt(try schema(a[1]))
  case "arr": return .arr(try schema(a[1]))
  case "map":
    guard a.count == 3 else { throw fail("bad map schema") }
    return .map(try schema(a[1]), try schema(a[2]))
  case "tuple":
    guard let fs = a[1] as? [Any] else { throw fail("bad tuple schema") }
    return .tuple(try fs.map { try schema($0) })
  case "enum":
    guard let vs = a[1] as? [[Any]] else { throw fail("bad enum schema") }
    return .enumeration(try vs.map { fs in try fs.map { try schema($0) } })
  default: throw fail("unknown schema \(kind)")
  }
}

/** The JSON form of tests/vectors.rs: 8- to 64-bit integers decimal strings, floats "f32:<bits>", bytes hex. */
func value(_ s: VSchema, _ j: Any) throws -> VValue {
  switch s {
  case .bool:
    guard let b = j as? Bool else { throw fail("not a bool") }
    return .bool(b)
  case .u8, .u16, .u32, .u64:
    guard let t = j as? String, let u = UInt64(t) else { throw fail("not an unsigned integer") }
    return .u(u)
  case .i8, .i16, .i32, .i64:
    guard let t = j as? String, let i = Int64(t) else { throw fail("not a signed integer") }
    return .i(i)
  case .f32:
    guard let t = j as? String, t.hasPrefix("f32:"), let b = UInt32(t.dropFirst(4), radix: 16) else { throw fail("not an f32") }
    return .f32(b)
  case .f64:
    guard let t = j as? String, t.hasPrefix("f64:"), let b = UInt64(t.dropFirst(4), radix: 16) else { throw fail("not an f64") }
    return .f64(b)
  case .str:
    guard let t = j as? String else { throw fail("not a string") }
    return .str(t)
  case .bytes:
    guard let t = j as? String else { throw fail("not bytes") }
    return .bytes(try unhex(t))
  case .opt(let inner): return j is NSNull ? .opt(nil) : .opt(try value(inner, j))
  case .arr(let e):
    guard let xs = j as? [Any] else { throw fail("not an array") }
    return .seq(try xs.map { try value(e, $0) })
  case .map(let k, let v):
    guard let xs = j as? [[Any]] else { throw fail("not a map") }
    var d: [VValue: VValue] = [:]
    for p in xs {
      guard p.count == 2 else { throw fail("not a map entry") }
      let key = try value(k, p[0])
      d[key] = try value(v, p[1])
    }
    return .map(d)
  case .tuple(let fs):
    guard let xs = j as? [Any], xs.count == fs.count else { throw fail("not a tuple") }
    return .seq(try zip(fs, xs).map { try value($0.0, $0.1) })
  case .enumeration(let vs):
    guard let o = j as? [String: Any], let t = o["t"] as? Int, t >= 0, t < vs.count, let xs = o["f"] as? [Any], xs.count == vs[t].count
    else { throw fail("not an enum value") }
    return .tag(UInt32(t), try zip(vs[t], xs).map { try value($0.0, $0.1) })
  }
}

/** The least wire bytes of a value of `s` (the bound LithReader checks a count against, as bindgen computes it). */
func minWire(_ s: VSchema) -> Int {
  switch s {
  case .bool, .u8, .i8, .opt: return 1
  case .u16, .i16: return 2
  case .u32, .i32, .f32: return 4
  case .u64, .i64, .f64, .str, .bytes, .arr, .map: return 8
  case .tuple(let fs): return fs.reduce(0) { $0 + minWire($1) }
  case .enumeration(let vs): return 4 + (vs.map { fs in fs.reduce(0) { $0 + minWire($1) } }.min() ?? 0)
  }
}

func encode(_ w: LithWriter, _ s: VSchema, _ v: VValue) throws {
  switch (s, v) {
  case (.bool, .bool(let b)): w.bool(b)
  case (.u8, .u(let u)): w.fixed(UInt8(truncatingIfNeeded: u))
  case (.u16, .u(let u)): w.fixed(UInt16(truncatingIfNeeded: u))
  case (.u32, .u(let u)): w.fixed(UInt32(truncatingIfNeeded: u))
  case (.u64, .u(let u)): w.fixed(u)
  case (.i8, .i(let i)): w.fixed(Int8(truncatingIfNeeded: i))
  case (.i16, .i(let i)): w.fixed(Int16(truncatingIfNeeded: i))
  case (.i32, .i(let i)): w.fixed(Int32(truncatingIfNeeded: i))
  case (.i64, .i(let i)): w.fixed(i)
  case (.f32, .f32(let b)): w.f32(Float(bitPattern: b))
  case (.f64, .f64(let b)): w.f64(Double(bitPattern: b))
  case (.str, .str(let t)): w.str(t)
  case (.bytes, .bytes(let b)): w.bytesInline(b)
  case (.opt(let inner), .opt(let x)): try w.opt(x) { w, y in try encode(w, inner, y) }
  case (.arr(let e), .seq(let xs)): try w.arr(xs) { w, y in try encode(w, e, y) }
  case (.map(let k, let vs), .map(let d)): try w.map(d, { w, x in try encode(w, k, x) }, { w, x in try encode(w, vs, x) })
  case (.tuple(let fs), .seq(let xs)) where fs.count == xs.count:
    for (f, x) in zip(fs, xs) { try encode(w, f, x) }
  case (.enumeration(let vs), .tag(let t, let xs)) where Int(t) < vs.count && vs[Int(t)].count == xs.count:
    w.tag(t)
    for (f, x) in zip(vs[Int(t)], xs) { try encode(w, f, x) }
  default: throw fail("the value does not match its schema")
  }
}

func decode(_ r: LithReader, _ s: VSchema) throws -> VValue {
  switch s {
  case .bool: return .bool(try r.bool())
  case .u8: return .u(UInt64(try r.fixed(UInt8.self)))
  case .u16: return .u(UInt64(try r.fixed(UInt16.self)))
  case .u32: return .u(UInt64(try r.fixed(UInt32.self)))
  case .u64: return .u(try r.fixed(UInt64.self))
  case .i8: return .i(Int64(try r.fixed(Int8.self)))
  case .i16: return .i(Int64(try r.fixed(Int16.self)))
  case .i32: return .i(Int64(try r.fixed(Int32.self)))
  case .i64: return .i(try r.fixed(Int64.self))
  case .f32: return .f32(try r.f32().bitPattern)
  case .f64: return .f64(try r.f64().bitPattern)
  case .str: return .str(try r.str())
  case .bytes: return .bytes(try r.bytesInline())
  case .opt(let inner): return .opt(try r.opt { r in try decode(r, inner) })
  case .arr(let e): return .seq(try r.arr(minWire(e)) { r in try decode(r, e) })
  case .map(let k, let v): return .map(try r.map(minWire(k) + minWire(v), { r in try decode(r, k) }, { r in try decode(r, v) }))
  case .tuple(let fs): return .seq(try fs.map { try decode(r, $0) })
  case .enumeration(let vs):
    let t = try r.tag()
    guard Int(t) < vs.count else { throw fail("invalid enum tag \(t)") }
    return .tag(t, try vs[Int(t)].map { try decode(r, $0) })
  }
}

/** The value holds a map of two or more entries (whose Swift iteration order need not be the vector's). */
func hasUnorderedMap(_ v: VValue) -> Bool {
  switch v {
  case .map(let d): return d.count > 1 || d.contains { hasUnorderedMap($0.key) || hasUnorderedMap($0.value) }
  case .opt(let x): return x.map(hasUnorderedMap) ?? false
  case .seq(let xs), .tag(_, let xs): return xs.contains(where: hasUnorderedMap)
  default: return false
  }
}

let args = CommandLine.arguments
guard args.count == 2 else {
  FileHandle.standardError.write(Data("usage: lith-vectors <tests/bindgen/bincode-vectors.jsonl>\n".utf8))
  exit(2)
}
let text = try String(contentsOfFile: args[1], encoding: .utf8)
var checked = 0
var failures = 0
for (i, line) in text.split(separator: "\n").enumerated() {
  do {
    guard let o = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any], let sj = o["s"], let vj = o["v"],
      let bh = o["b"] as? String else { throw fail("not a vector line") }
    let s = try schema(sj)
    let expected = try value(s, vj)
    let rust = try unhex(bh)
    let r = LithReader(rust, [])
    let back = try decode(r, s)
    try r.end()
    guard back == expected else { throw fail("LithReader decodes Rust's bytes to another value") }
    let w = LithWriter()
    try encode(w, s, expected)
    if hasUnorderedMap(expected) {
      let again = LithReader(w.bytes, [])
      let decoded = try decode(again, s)
      try again.end()
      guard decoded == expected, w.bytes.count == rust.count else { throw fail("LithWriter's bytes \(hex(w.bytes)) do not decode back to the value") }
    } else if w.bytes != rust {
      throw fail("LithWriter writes \(hex(w.bytes)), Rust bincode \(bh)")
    }
    checked += 1
  } catch {
    failures += 1
    print("vector \(i): \(error)")
  }
}
print("\(checked) vectors OK, \(failures) failed")
exit(failures == 0 && checked > 0 ? 0 : 1)
