// Internal scalar brands.

// Machine types: used only in the runtime. i32 / f32 are subtypes of number (they widen implicitly where a
// number is needed; same value as in JS). number → i32 goes only through explicit operations (i32TruncSatF64S etc.) or an integer literal
// `5 as i32`. i64 is opaque and is produced and consumed only by the scalar operations of lith:internal:core and lith:internal:runtime. Machine values may be locals, parameters, returns, class fields, globals
// and closure captures, but not unknown, unions, arrays, object literals, generic arguments or function value signatures (TSS1040).
type i32 = number & { readonly __lith_i32: unique symbol };
type f32 = number & { readonly __lith_f32: unique symbol };
type f64 = number;
declare class i64 {
  private constructor();
  private readonly __lith_i64: void;
}
