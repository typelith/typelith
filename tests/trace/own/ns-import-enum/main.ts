// A namespace import of a module that exports enums (const and regular): the namespace object has no enum members
// (enums write no runtime object); `K.Kind.View` folds to the member's constant.
import * as K from "./kinds.js";

const a = K.make(K.Kind.Icon, K.Color.Blue);
const b = K.make(K.Kind.View, K.Color.Red);
console.log(K.describe(a), K.describe(b), K.answer);
console.log(a.kind, b.kind, K.Kind.Text, K.Color.Red);
function weight(k: K.Kind): number {
  switch (k) {
    case K.Kind.View: return 1;
    case K.Kind.Text: return 10;
    default: return 100;
  }
}
console.log(weight(a.kind) + weight(b.kind) + weight(K.Kind.Text));

