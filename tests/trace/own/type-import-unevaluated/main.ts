// three.js: Object3D.ts mentions BufferGeometry.ts only through `import type`; BufferGeometry.ts value-imports Object3D and does
// `new Object3D()` at module top level. A type-only import is erased: a program importing only node.ts does not evaluate geometry.ts. A class mentioned in types is not an executable reference,
// does not enter the initialization order and does not run its module's top level (otherwise geometry.ts would run before node.ts and reading _id would throw ReferenceError).
import { Node } from "./node.js";

const a = new Node();
const b = new Node();
console.log(a.id, b.id, a.tag, a.geometry() === undefined);
