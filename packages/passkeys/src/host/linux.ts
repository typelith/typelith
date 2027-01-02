// Linux has no platform authenticator API a program can call: WebAuthn lives in the browser (and in desktop-environment
// credential managers that expose no D-Bus interface for it), so passkeys are UNSUPPORTED_OS here. The
// feature test answers false (no passkey can be made or used); creating or authenticating is the typed error.
import type * as Contract from "../contract.ts";
import { PlatformError } from "@lapisui/capability-types";

export const available: typeof Contract.available = async () => false;

export const create: typeof Contract.create = async () => { throw new PlatformError("UNSUPPORTED_OS"); };

export const authenticate: typeof Contract.authenticate = async () => { throw new PlatformError("UNSUPPORTED_OS"); };
