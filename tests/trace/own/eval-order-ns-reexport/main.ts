// barrel.ts requests log.ts first, then `import * as N from "./target.js"; export { N }`; main.ts requests only barrel.ts.
// ES InnerModuleEvaluation: main's only module request is barrel; barrel requests log and target in turn, so the side effect order is log → target → barrel → main
// (measured on Node 26.12.1). The checker resolves `import { N }` to a namespace import of target.ts; registering target before barrel would make main's evaluation requests
// [target, barrel], reversing the side effect order to target → log even without a cycle.
import { N } from "./barrel.js";

console.log("main evaluated", N.v);
