// Contract values ↔ org.freedesktop.Notifications (Desktop Notifications Specification 1.2); no bus, unit-tested.
import type { DBusValue } from "@typelith/bindgen-dbus/codec";
import type { Channel, Notice } from "../contract.d.ts";
import { buttonId, buttonKey } from "./actions.js";

const DEFAULT_ACTION = "default";

/** Channel importance → the `urgency` hint: 0 low, 1 normal, 2 critical. */
export function urgencyOf(importance: Channel["importance"]): number {
  return importance === "low" ? 0 : importance === "high" ? 2 : 1;
}

/** The hints of a notice: `value` is the progress in percent, which servers draw as a bar (an indeterminate one has no equivalent). */
export function hintsOf(notice: Notice, importance: Channel["importance"]): Map<string, DBusValue> {
  const hints = new Map<string, DBusValue>([["urgency", { kind: "byte", value: urgencyOf(importance) }]]);
  if (typeof notice.progress === "number") hints.set("value", { kind: "int32", value: Math.round(notice.progress * 100) });
  if (notice.ongoing === true) hints.set("resident", { kind: "bool", value: true });
  return hints;
}

/** The server renders body markup when it lists the "body-markup" capability: then the text must be escaped. */
export function bodyFor(body: string, capabilities: readonly string[]): string {
  const text = body.toWellFormed(); // D-Bus is UTF-8: half a surrogate pair shows as U+FFFD, not as a refused notice
  if (!capabilities.includes("body-markup")) return text;
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * The flat [key, label, …] list of Notify. "default" (an empty label, not shown as a button) is the click on the notice
 * itself. A reply placeholder has no spec equivalent. Its button sends an interaction with a null reply.
 */
export function actionList(actions: Notice["actions"]): string[] {
  const list = [DEFAULT_ACTION, ""];
  for (const a of actions ?? []) list.push(buttonKey(a.id, [DEFAULT_ACTION]), a.title.toWellFormed());
  return list;
}

/** ActionInvoked key → Interaction.actionId: the default action is the notice itself (null). */
export function actionIdOf(key: string): string | null {
  return key === DEFAULT_ACTION ? null : buttonId(key);
}
