// WebAuthn displays modal UI and blocks the calling thread until the user responds.
import type * as Contract from "../contract.ts";
import { PlatformError, type PlatformErrorCode } from "@lapisui/capability-types";
import { Worker } from "lith:worker";

export type Operation =
  | { kind: "supported" }
  | { kind: "create"; request: Contract.PublicKeyCreationOptions }
  | { kind: "authenticate"; request: Contract.PublicKeyRequestOptions };

async function run<T>(operation: Operation): Promise<T> {
  const done = Promise.withResolvers<T>();
  const worker = new Worker(new URL("./windows-thread.ts", import.meta.url), { workerData: operation });
  worker.on("message", (message: unknown) => {
    const result = message as { value: T } | { error: PlatformErrorCode; detail: string };
    if ("error" in result) done.reject(new PlatformError(result.error, result.detail));
    else done.resolve(result.value);
  });
  worker.on("error", (error: unknown) => { done.reject(new PlatformError("INTERNAL", error)); });
  worker.on("exit", () => { done.reject(new PlatformError("INTERNAL", "WebAuthn worker exited without a reply")); });
  return done.promise;
}

export const isPasskeySupported: typeof Contract.isPasskeySupported = () => run<boolean>({ kind: "supported" });
export const createPasskey: typeof Contract.createPasskey = request => run<Contract.RegistrationCredential>({ kind: "create", request });
export const authenticatePasskey: typeof Contract.authenticatePasskey = request => run<Contract.AuthenticationCredential>({ kind: "authenticate", request });
