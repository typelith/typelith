import type { TaskContext } from "@lapisui/background";
import { writeFile } from "lith:fs";
import { logLine } from "../../../bindgen-android/test-support/log.js";

export default async (context: TaskContext): Promise<void> => {
  // An unrelated live timer must not hold the service open after settlement.
  setInterval(() => logLine("leaked timer"), 30000);
  await writeFile("/data/user/0/dev.typelith.e2ebg/task.txt", context.id);
  logLine("wrote " + context.id);
};
