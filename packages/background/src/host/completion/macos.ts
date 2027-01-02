import { objc } from "lith:ffi";
import type * as Contract from "../../contract.d.ts";

// NSActivityUserInitiated | NSActivitySuddenTerminationDisabled | NSActivityIdleSystemSleepDisabled
const ACTIVITY_OPTIONS = 16777215n | 16384n | 1048576n;

const $NSProcessInfo = objc.find("NSProcessInfo");
const $processInfo = $NSProcessInfo.staticProperty("processInfo", "NSProcessInfo");
const $beginActivity = $NSProcessInfo.method("beginActivityWithOptions:reason:", { arguments: ["uint64", "NSString"], return: "id<NSObject>" });
const $endActivity = $NSProcessInfo.method("endActivity:", { arguments: ["id<NSObject>"], return: "void" });

export const begin: typeof Contract.begin = async name => {
  using info = $processInfo.get();
  const token = $beginActivity(info, ACTIVITY_OPTIONS, name);
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      using current = $processInfo.get();
      $endActivity(current, token);
    } finally {
      token.close();
    }
  };
  return { close, [Symbol.asyncDispose]: close };
};
