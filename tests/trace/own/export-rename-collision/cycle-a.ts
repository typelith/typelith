import { report } from "./cycle-b";
const inner = 1;
const outer = 2;
export { inner as outer, outer as inner };
report("after");
