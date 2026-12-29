// Brand types: a primitive (or one of its literals) intersected with object types that add nothing its values could carry at run time.
// A brand is written as the primitive itself. An object member of a brand has no call, construct or index signatures, and each of its
// properties is either one that the primitive does not have (reading it is TSS1080), or one that it has with an assignable type
// (`string & { length: number }` is `string`). Any other object type next to a primitive is TSS1081; an intersection that the checker
// reduces to never (two brands with the same key and different names) is TSS1083.
import {
  apparentType, bigintType, booleanType, indexInfosOf, indexTypeOf, isArrayType, isAssignable, isTuple, numberType, propertiesOf, propertyOf, signatureCount, stringType, symbolName, typeFlags, typeMembers, typeOfSymbol,
  type Checker, type Type,
} from "./checker.gen.ts";
import { TF_BigIntLike, TF_BooleanLike, TF_EnumLike, TF_Intersection, TF_NumberLike, TF_Object, TF_StringLike } from "./flags.gen.ts";
import { ADMITS_BIGINT, ADMITS_BOOLEAN, ADMITS_NUMBER, ADMITS_STRING } from "./nodes.ts";

const PRIMITIVE = TF_StringLike | TF_NumberLike | TF_BigIntLike | TF_BooleanLike;

/** The one primitive member and the object members of an intersection; undefined when it has another kind of member or not exactly one primitive. */
export function brandParts(c: Checker, t: Type): { readonly primitive: Type; readonly objects: readonly Type[] } | undefined {
  if (!(typeFlags(t) & TF_Intersection)) return undefined;
  let primitive = 0 as Type;
  const objects: Type[] = [];
  for (const m of typeMembers(t)) {
    const f = typeFlags(m);
    if (f & PRIMITIVE && !(f & TF_EnumLike)) {
      if (primitive) return undefined;
      primitive = m;
    } else if (f & TF_Object && !isArrayType(c, m) && !isTuple(m)) objects.push(m);
    else return undefined;
  }
  return primitive && objects.length > 0 ? { primitive, objects } : undefined;
}

/** The type of a member that a primitive has; 0 without one. The numeric index signature of a string covers canonical nonnegative integers only. */
export function primitiveMember(c: Checker, primitive: Type, name: string): Type {
  const apparent = apparentType(c, primitive), own = propertyOf(c, apparent, name);
  if (own) return typeOfSymbol(c, own);
  if (typeFlags(primitive) & TF_StringLike && /^(?:0|[1-9]\d{0,15})$/.test(name) && Number(name) < 2 ** 53) return indexTypeOf(c, apparent, numberType(c));
  return 0 as Type;
}

const addsOnlyBrands = (c: Checker, primitive: Type, object: Type): boolean =>
  signatureCount(c, object, 0) === 0 && signatureCount(c, object, 1) === 0 && indexInfosOf(c, object).length === 0
  && propertiesOf(c, object).every((p) => { const own = primitiveMember(c, primitive, symbolName(p)); return !own || isAssignable(c, own, typeOfSymbol(c, p)); });

/** The primitive that a brand is written as; 0 when `t` is not a brand. */
export function brandPrimitive(c: Checker, t: Type): Type {
  const parts = brandParts(c, t);
  return parts !== undefined && parts.objects.every((o) => addsOnlyBrands(c, parts.primitive, o)) ? parts.primitive : 0 as Type;
}

/** The primitives assignable to `t`, by the checker's own rules (weak types included): an object of this type may hold them at run time. */
export const primitiveAdmissions = (c: Checker, t: Type): number =>
  (isAssignable(c, stringType(c), t) ? ADMITS_STRING : 0) | (isAssignable(c, numberType(c), t) ? ADMITS_NUMBER : 0)
  | (isAssignable(c, booleanType(c), t) ? ADMITS_BOOLEAN : 0) | (isAssignable(c, bigintType(c), t) ? ADMITS_BIGINT : 0);
