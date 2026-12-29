import LithFormal.EngineGc.Header

/-! CSR element types. The Rust host owns the buffers, their lengths and the borrows. -/
namespace LithFormal.EngineGc

rs_struct Ephemeron (table : UInt32, key : UInt32, value : UInt32)
rs_struct Finalizer (registry : UInt32, target : UInt32, held : UInt32, pending : Bool)

end LithFormal.EngineGc
