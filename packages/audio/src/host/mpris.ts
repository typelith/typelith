import { DBusTransport, Out, SESSION, type DBusExport } from "@typelith/bindgen-dbus";
import { programName } from "@typelith/bindgen-dbus/service";
import { type DBusValue, $write_DBusValue } from "@typelith/bindgen-dbus/codec";
import { Writer, writeMap, writeStr } from "@typelith/bindgen-runtime/bincode-le";
import { mkdtemp, rm, writeFile } from "lith:fs";
import { env, pid } from "lith:process";
import type { NowPlaying, PlaybackCommand } from "../contract.d.ts";

const root = "org.mpris.MediaPlayer2", iface = root + ".Player", path = "/org/mpris/MediaPlayer2";
const declaration = `interface org.mpris.MediaPlayer2.Player
method Play - -
method Pause - -
method PlayPause - -
method Next - -
method Previous - -
method Stop - -
property PlaybackStatus s r
property CanControl b r
property CanPlay b r
property CanPause b r
property CanGoNext b r
property CanGoPrevious b r
property CanSeek b r
property Metadata a{sv} r
property Position x r
property Volume d rw`;

export class Session {
  private readonly bus = new DBusTransport();
  private service: DBusExport | undefined;
  private dir = "";
  private serial = Promise.resolve();
  private track = 0;
  private state = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  async start(action: (name: string, value: number) => Promise<void>, button: (key: PlaybackCommand) => void,
    snapshot: () => number[], state: () => string) {
    try {
      await this.bus.connectSession();
      const service = this.bus.exportObjects(SESSION, {
        async call(c) {
          if (c.member === "Next" || c.member === "Previous") button(c.member === "Next" ? "next" : "previous");
          else await action(c.member === "Play" || (c.member === "PlayPause" && state() !== "playing") ? "play" : "pause", 0);
          return new Uint8Array();
        },
        setProperty(_path, _iface, name, _sig, value) {
          if (name === "Volume") void action("volume", value.f64()).catch(() => {});
        },
        ended: () => { void this.close(); },
      });
      this.service = service;
      service.register(path, `interface org.mpris.MediaPlayer2
property Identity s r
property CanQuit b r
property CanRaise b r
property HasTrackList b r`);
      service.register(path, declaration);
      const identity = new Out();
      identity.str(programName());
      service.setProperty(path, root, "Identity", "s", identity.finish());
      for (const prop of ["CanQuit", "CanRaise", "HasTrackList"]) service.setProperty(path, root, prop, "b", Uint8Array.of(0));
      for (const prop of ["CanControl", "CanPlay", "CanPause", "CanSeek", "CanGoNext", "CanGoPrevious"])
        service.setProperty(path, iface, prop, "b", Uint8Array.of(prop === "CanSeek" ? 0 : 1));
      const level = new Out();
      level.f64(1);
      service.setProperty(path, iface, "Volume", "d", level.finish());
      const update = () => {
        if (this.stopped) return;
        try {
          const s = state(), data = snapshot(), pos = new Out();
          pos.i64(BigInt(Math.round(data[0]! * 1e6)));
          service.setProperty(path, iface, "Position", "x", pos.finish());
          if (this.state !== s) {
            const status = new Out();
            status.str(s === "playing" ? "Playing" : s === "paused" ? "Paused" : "Stopped");
            service.setProperty(path, iface, "PlaybackStatus", "s", status.finish());
            this.state = s;
          }
          this.timer = setTimeout(update, 250);
        } catch { void this.close(); }
      };
      await this.set(null);
      update();
      const id = this.bus.uniqueName(SESSION).replace(/[^a-zA-Z0-9]/g, "_");
      if (!await this.bus.requestName(SESSION, root + ".Lapis.p" + pid + id)) await this.close();
    } catch { await this.close(); } // Session buses are optional.
  }
  advance(track: number) {
    if (track === this.track) return;
    this.track = track;
    void this.set(null).catch(() => {});
  }
  set(info: NowPlaying | null): Promise<void> {
    const work = this.serial.then(async () => {
      if (this.dir) await rm(this.dir, { recursive: true, force: true });
      this.dir = "";
      if (!this.service) return;
      const fields = new Map<string, DBusValue>();
      if (info) {
        fields.set("mpris:trackid", { kind: "objectPath", value: "/lapis/track/" + this.track });
        fields.set("xesam:title", { kind: "string", value: info.title });
        if (info.album) fields.set("xesam:album", { kind: "string", value: info.album });
        if (info.artist) fields.set("xesam:artist", { kind: "array", signature: "s", items: [{ kind: "string", value: info.artist }] });
        const runtime = env["XDG_RUNTIME_DIR"];
        if (info.artwork && runtime) {
          this.dir = await mkdtemp(runtime + "/lapis-art-");
          const file = this.dir + "/cover";
          await writeFile(file, info.artwork);
          fields.set("mpris:artUrl", { kind: "string", value: "file://" + file.split("/").map(part => encodeURIComponent(part)).join("/") });
        }
      }
      const w = new Writer();
      writeMap(w, fields, writeStr, $write_DBusValue);
      this.service?.setProperty(path, iface, "Metadata", "a{sv}", w.finish());
    });
    this.serial = work.catch(() => {});
    return work;
  }
  async close() {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.service?.close();
    this.service = undefined;
    await this.bus.close();
    await this.set(null).catch(() => {});
  }
}
