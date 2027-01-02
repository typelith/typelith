import type * as Contract from "../contract.d.ts";
import * as App from "../gen/macos.gen.js";

const ACTIVITY_OPTIONS = App.NSActivityUserInitiated | App.NSActivitySuddenTerminationDisabled | App.NSActivityIdleSystemSleepDisabled;

export const beginCompletion: typeof Contract.beginCompletion = async name => {
  using info = App.NSProcessInfo.processInfo;
  const token = info.beginActivityWithOptionsReason(ACTIVITY_OPTIONS, name);
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      using current = App.NSProcessInfo.processInfo;
      current.endActivity(token);
    } finally {
      token.close();
    }
  };
  return { close, [Symbol.asyncDispose]: close };
};
