// Linux: org.freedesktop.Notifications on the session bus. The class comes from ../gen/linux.gen.ts (`lith
// bindgen dbus` of bindgen/linux/org.freedesktop.Notifications.xml). The specification has no
// permission model (always "granted" while a server is there; no server → UNSUPPORTED_OS), no channels (a channel is
// its importance → the urgency hint), and no durable cold-start journal: an Interaction is delivered to the live feed
// and `ack` only ends it. Inline replies have no spec equivalent: such an action is a plain button (reply null).
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { type EventFeed, queuedFeed } from "@lapisui/capability-types/feed";
import { listen as listenSignals, sessionBus } from "@typelith/bindgen-dbus/bus";
import { busError } from "@typelith/bindgen-dbus/errors";
import { programName } from "@typelith/bindgen-dbus/service";
import { Notifications } from "../gen/linux.gen.js";
import { iconUrl } from "./icon-file.js";
import { shownActions } from "./actions.js";
import { clicked, hasWindow, manual, watchWindow } from "./click.js";
import { actionIdOf, actionList, bodyFor, hintsOf } from "./linux-map.js";

const DEST = "org.freedesktop.Notifications";
const PATH = "/org/freedesktop/Notifications";

const channels = new Map<string, Contract.Channel>();
/** notice id ↔ the server's notification id (replaces_id of a repeated show; the owner of an ActionInvoked). */
const serverIds = new Map<string, number>();
const noticeIds = new Map<number, string>();
let delivery = 0;
let inFlightShows = 0;

async function server(): Promise<Notifications> {
  return new Notifications(await sessionBus(), DEST, PATH);
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw busError(error);
  }
}

export async function getPermission(): Promise<Contract.NotificationPermission> {
  await guarded(async () => (await server()).getServerInformation());
  return "granted";
}
getPermission satisfies typeof Contract.getPermission;

export async function requestPermission(): Promise<Contract.NotificationPermission> {
  return getPermission();
}
requestPermission satisfies typeof Contract.requestPermission;

export async function createChannel(channel: Contract.Channel): Promise<void> {
  if (channel.id === "") throw new PlatformError("UNSUPPORTED_OPTION");
  channels.set(channel.id, channel);
}
createChannel satisfies typeof Contract.createChannel;

/** What is under way for a notice: a show must know the id the one before it got, and a cancel what to close. */
const turns = new Map<string, Promise<unknown>>();
function inTurn(id: string, work: () => Promise<void>): Promise<void> {
  const done = (turns.get(id) ?? Promise.resolve()).then(work);
  const rest: Promise<unknown> = done.catch(() => {}).then(() => { if (turns.get(id) === rest) turns.delete(id); });
  turns.set(id, rest);
  return done;
}

export function show(notice: Contract.Notice): Promise<void> {
  return inTurn(notice.id, () => present(notice));
}

async function present(notice: Contract.Notice): Promise<void> {
  let importance: Contract.Channel["importance"] = "default";
  if (notice.channelId !== undefined) {
    const channel = channels.get(notice.channelId);
    if (channel === undefined) throw new PlatformError("UNSUPPORTED_OPTION", `unknown channel ${notice.channelId}`);
    importance = channel.importance;
  }
  const actions = shownActions(notice, false);
  const icon = notice.icon === undefined ? "" : await iconUrl(notice.icon);
  await guarded(async () => {
    watchWindow(() => { void release(); });
    inFlightShows++;
    try {
      if (hasWindow()) await listen();
      const proxy = await server();
      const capabilities = await proxy.getCapabilities();
      const id = await proxy.notify(
        programName(), serverIds.get(notice.id) ?? 0, icon, notice.title.toWellFormed(), bodyFor(notice.body ?? "", capabilities),
        actionList(actions), hintsOf(notice, importance), notice.ongoing === true ? 0 : -1, // 0: never expires
      );
      serverIds.set(notice.id, id);
      noticeIds.set(id, notice.id);
    } finally {
      if (--inFlightShows === 0 && noticeIds.size === 0) void release();
    }
  });
}

export function cancel(id: string): Promise<void> {
  return inTurn(id, () => withdraw(id));
}

async function withdraw(id: string): Promise<void> {
  const shown = serverIds.get(id);
  if (shown === undefined) return;
  serverIds.delete(id);
  // Until the server has done it, a button may have been pressed.
  try { await guarded(async () => (await server()).closeNotification(shown)); } finally {
    noticeIds.delete(shown);
    if (noticeIds.size === 0) void release();
  }
}

/** What the server reports, as long as somebody needs it: a feed, or a window that a click brings to the front. An open match keeps the program running. */
class Clicks {
  readonly feeds = new Set<EventFeed<Contract.Interaction>>();
  readonly #tokens = new Map<number, string>();
  readonly #stop = new AbortController();
  #closed = false;

  async open(): Promise<void> {
    const proxy = await server();
    await proxy.getServerInformation(); // no server (AddMatch would still succeed): UNSUPPORTED_OS
    if (this.#closed) return;
    const signal = this.#stop.signal;
    // The server sends the token first, and only if it has one.
    void listenSignals(proxy.onActivationToken({ signal }), ([id, token]) => {
      if (noticeIds.has(id)) this.#tokens.set(id, token);
    });
    void listenSignals(proxy.onActionInvoked({ signal }), ([id, key]) => {
      this.#invoked(id, key);
    });
    // A closed notification's id names nothing any more; after a restart of the server it may name another application's.
    void listenSignals(proxy.onNotificationClosed({ signal }), ([id]) => {
      const notice = noticeIds.get(id);
      if (notice === undefined) return;
      noticeIds.delete(id);
      this.#tokens.delete(id);
      if (serverIds.get(notice) === id) serverIds.delete(notice);
      if (noticeIds.size === 0) void release();
    });
  }
  #invoked(id: number, key: string): void {
    const notificationId = noticeIds.get(id);
    if (notificationId === undefined || this.#closed) return; // another application's notification
    const activationToken = this.#tokens.get(id);
    this.#tokens.delete(id);
    const userAction = activationToken === undefined ? {} : { activationToken };
    const actionId = actionIdOf(key);
    clicked(actionId, userAction);
    const deliveryId = `${id}:${delivery++}`;
    for (const feed of this.feeds) feed.push({ deliveryId, notificationId, actionId, reply: null, userAction, ack: async () => {} });
  }
  async close(): Promise<void> {
    this.#closed = true;
    this.#stop.abort();
  }
}
let clicks: { readonly it: Clicks; readonly ready: Promise<void> } | undefined;

async function listen(feed?: EventFeed<Contract.Interaction>): Promise<void> {
  if (clicks === undefined) {
    const it = new Clicks();
    clicks = { it, ready: it.open() };
  }
  const current = clicks;
  if (feed) current.it.feeds.add(feed);
  try {
    await current.ready;
  } catch (error) {
    if (clicks === current) clicks = undefined;
    await current.it.close();
    throw error;
  }
}
/** Ends the matches once neither a feed nor a window with active notices needs them. */
async function release(): Promise<void> {
  if (clicks === undefined || clicks.it.feeds.size > 0 || inFlightShows > 0 || (hasWindow() && noticeIds.size > 0)) return;
  const { it } = clicks;
  clicks = undefined;
  await it.close();
}

export async function interactions(options: Contract.InteractionOptions = {}): Promise<Feed<Contract.Interaction>> {
  const feed: EventFeed<Contract.Interaction> = queuedFeed<Contract.Interaction>(async () => {
    manual.delete(feed);
    clicks?.it.feeds.delete(feed);
    await release();
  }, { discardOnClose: true });
  if (options.activateWindow === false) manual.add(feed);
  try {
    await guarded(() => listen(feed));
  } catch (error) {
    manual.delete(feed);
    throw error;
  }
  return feed;
}
interactions satisfies typeof Contract.interactions;

/**
 * The specification does not mention locked sessions, has no hint for such a button and no capability to ask for. GNOME and KDE show no
 * buttons on the lock screen, but a notification server of its own (dunst) can draw over an X11 locker (i3lock).
 */
export async function canRequireAuthentication(): Promise<boolean> {
  return false;
}
canRequireAuthentication satisfies typeof Contract.canRequireAuthentication;
