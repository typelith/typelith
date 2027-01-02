import { dbus } from "lith:ffi";
import { programName } from "@typelith/bindgen-dbus/service";
import { mkdtemp, rm, writeFile } from "lith:fs";
import { env, pid } from "lith:process";
import type { NowPlaying, PlaybackCommand } from "../contract.d.ts";

const root = "org.mpris.MediaPlayer2", iface = root + ".Player", path = "/org/mpris/MediaPlayer2";

type PlayerExport = dbus.Exported<
  { readonly PlaybackStatus: string; readonly Metadata: ReadonlyMap<string, dbus.Variant>; readonly Position: bigint; readonly Volume: number },
  Record<string, never>
>;

export class Session {
  private bus: dbus.Bus | undefined;
  private rootExport: Disposable | undefined;
  private player: PlayerExport | undefined;
  private dir = "";
  private serial = Promise.resolve();
  private track = 0;
  private state = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  async start(action: (name: string, value: number) => Promise<void>, button: (key: PlaybackCommand) => void,
    snapshot: () => number[], state: () => string) {
    try {
      // MPRIS exports every player at the fixed path /org/mpris/MediaPlayer2 under a unique bus name, so each Session owns its own connection.
      const bus = await dbus.session();
      if (this.stopped) { bus.close(); return; }
      this.bus = bus;
      this.rootExport = bus.export(path, root, {
        properties: {
          Identity: { type: "s", value: programName() },
          CanQuit: { type: "b", value: false },
          CanRaise: { type: "b", value: false },
          HasTrackList: { type: "b", value: false },
        },
      });
      const player = bus.export(path, iface, {
        methods: {
          Play: { arguments: [], return: "", call: () => action("play", 0) },
          Pause: { arguments: [], return: "", call: () => action("pause", 0) },
          PlayPause: { arguments: [], return: "", call: () => action(state() !== "playing" ? "play" : "pause", 0) },
          Next: { arguments: [], return: "", call: () => { button("next"); } },
          Previous: { arguments: [], return: "", call: () => { button("previous"); } },
          Stop: { arguments: [], return: "", call: () => action("pause", 0) },
        },
        properties: {
          PlaybackStatus: { type: "s", value: "Stopped" },
          CanControl: { type: "b", value: true },
          CanPlay: { type: "b", value: true },
          CanPause: { type: "b", value: true },
          CanGoNext: { type: "b", value: true },
          CanGoPrevious: { type: "b", value: true },
          CanSeek: { type: "b", value: false },
          Metadata: { type: "a{sv}", value: new Map<string, dbus.Variant>() },
          Position: { type: "x", value: 0n },
          Volume: { type: "d", value: 1, write: value => { void action("volume", value).catch(() => {}); } },
        },
      });
      this.player = player;
      void player.closed.then(() => { void this.close(); });
      const update = () => {
        if (this.stopped) return;
        try {
          const s = state(), data = snapshot();
          player.set("Position", BigInt(Math.round(data[0]! * 1e6)));
          if (this.state !== s) {
            player.set("PlaybackStatus", s === "playing" ? "Playing" : s === "paused" ? "Paused" : "Stopped");
            this.state = s;
          }
          this.timer = setTimeout(update, 250);
        } catch { void this.close(); }
      };
      await this.set(null);
      update();
      const id = bus.uniqueName.replace(/[^a-zA-Z0-9]/g, "_");
      await bus.requestName(root + ".Lapis.p" + pid + id);
      if (this.stopped) await this.close();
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
      if (!this.player) return;
      const fields = new Map<string, dbus.Variant>();
      if (info) {
        fields.set("mpris:trackid", dbus.variant("o", "/lapis/track/" + this.track));
        fields.set("xesam:title", dbus.variant("s", info.title));
        if (info.album) fields.set("xesam:album", dbus.variant("s", info.album));
        if (info.artist) fields.set("xesam:artist", dbus.variant("as", [info.artist]));
        const runtime = env["XDG_RUNTIME_DIR"];
        if (info.artwork && runtime) {
          this.dir = await mkdtemp(runtime + "/lapis-art-");
          const file = this.dir + "/cover";
          await writeFile(file, info.artwork);
          fields.set("mpris:artUrl", dbus.variant("s", "file://" + file.split("/").map(part => encodeURIComponent(part)).join("/")));
        }
      }
      this.player?.set("Metadata", fields);
    });
    this.serial = work.catch(() => {});
    return work;
  }
  async close() {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    if (this.player !== undefined) this.player[Symbol.dispose]();
    if (this.rootExport !== undefined) this.rootExport[Symbol.dispose]();
    this.player = undefined;
    this.rootExport = undefined;
    this.bus?.close();
    this.bus = undefined;
    await this.set(null).catch(() => {});
  }
}
