import type * as Contract from "../../contract.d.ts";
import { PlatformError, unsupported, webError } from "@lapisui/capability-types";

async function manager() {
  const registration = await globalThis.navigator?.serviceWorker?.getRegistration();
  if (!registration?.active || !registration.pushManager) unsupported();
  return registration.pushManager;
}

export async function register(options?: { applicationServerKey?: Uint8Array }): Promise<Contract.PushRegistration> {
  try {
    const push = await manager();
    const settings: PushSubscriptionOptionsInit = { userVisibleOnly: true };
    if (options?.applicationServerKey) settings.applicationServerKey = new Uint8Array(options.applicationServerKey);
    const subscription = await push.subscribe(settings);
    const { keys } = subscription.toJSON();
    if (!keys?.auth || !keys.p256dh) throw new PlatformError("INTERNAL");
    return { provider: "web", endpoint: subscription.endpoint, keys };
  } catch (error) { throw webError(error); }
}

export async function unregister() {
  try {
    const subscription = await (await manager()).getSubscription();
    if (subscription && !await subscription.unsubscribe()) throw new PlatformError("INTERNAL");
  } catch (error) { throw webError(error); }
}

register satisfies typeof Contract.register;
unregister satisfies typeof Contract.unregister;
