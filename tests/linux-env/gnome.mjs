// A private headless GNOME Shell: its own home, runtime directory and settings, and the session's private bus also in place of the system
// bus. An extension of ours in that home is the user: it runs inside the shell, because nothing outside may minimize windows or move the pointer.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NAME = "dev.typelith.TestDesktop", UUID = "desktop@lith.test";
const EXTENSION = `
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
const xml = '<node><interface name="${NAME}"><method name="Active"><arg type="s" direction="out"/></method><method name="Leave"><arg type="s" direction="out"/></method>'
  + '<method name="Click"><arg type="s" direction="out"/></method><method name="Attention"><arg type="b" direction="out"/></method></interface></node>';
const window = title => global.get_window_actors().map(a => a.meta_window).find(w => w.title === title);
export default class extends Extension {
  // Leave and Click answer what they still wait for, and an empty text once it is done.
  enable() {
    // GNOME 46 has no context on the stage.
    const backend = global.stage.context ? global.stage.context.get_backend() : Clutter.get_default_backend();
    const seat = backend.get_default_seat();
    this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    this.dbus = Gio.DBusExportedObject.wrapJSObject(xml, {
      Active: () => global.display.focus_window?.title ?? '',
      Leave: () => {
        const app = window('app'), other = window('other');
        Main.overview.hide(); // where a session without windows starts; it keeps the pointer to itself
        if (!app || !other || Main.overview.visible) return 'the windows';
        app.minimize();
        other.activate(global.get_current_time());
        return app.minimized ? '' : 'app to be minimized';
      },
      // A real press: only that gives the token of the notice a time that the window manager accepts.
      Click: () => {
        const tray = Main.messageTray;
        if (tray._notificationState === 2 && tray._notification.title !== 'done') tray._notification.destroy(); // the shell's own ("app is ready"), which waits for a user
        if (tray._notification?.title !== 'done' || tray._notificationState !== 2) // 2: shown, not moving any more
          return 'the notice: ' + [tray._notification?.title, tray._notificationState, tray.queueCount, tray._bannerBlocked].join();
        const now = () => GLib.get_monotonic_time();
        if (!tray._pointerInNotification) {
          const [x, y] = tray._banner.get_transformed_position(), [width, height] = tray._banner.get_transformed_size();
          // To and fro: a notice that appears under a resting pointer does not count it. The shell unfolds the notice before the next call.
          this.over = !this.over;
          this.pointer.notify_absolute_motion(now(), this.over ? x + width / 2 : 1, this.over ? y + height / 2 : 700);
          return 'the pointer';
        }
        for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) this.pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, state);
        return '';
      },
      Attention: () => window('app').demands_attention,
    });
    this.dbus.export(Gio.DBus.session, '/');
    this.name = Gio.bus_own_name(Gio.BusType.SESSION, '${NAME}', 0, null, null, null);
  }
  disable() { this.dbus.unexport(); Gio.bus_unown_name(this.name); }
}`;

/** The command that hands the notices of other applications to the shell, as its service file names it: some distributions start it
 *  through gjs, which is then needed too. */
export function noticeService(shell) {
  const service = readFileSync(join(realpathSync(shell), "../../share/dbus-1/services/org.gnome.Shell.Notifications.service"), "utf8");
  return /^Exec=(.*)$/m.exec(service)[1].split(" ");
}

/** Starts gnome-shell in `session` (its bus runs) and sets WAYLAND_DISPLAY. The result is what packages/window/test/linux-activate.test.mjs needs of a desktop. */
export async function startGnome(session, shell) {
  const { env } = session;
  const extension = join(env.XDG_DATA_HOME, "gnome-shell/extensions", UUID), settings = join(env.XDG_CONFIG_HOME, "glib-2.0/settings");
  mkdirSync(extension, { recursive: true });
  mkdirSync(settings, { recursive: true });
  const version = /\d+/.exec(session.run(shell, ["--version"]).stdout)[0];
  writeFileSync(join(extension, "metadata.json"), JSON.stringify({ uuid: UUID, name: "Test desktop", description: "Test desktop", "shell-version": [version] }));
  writeFileSync(join(extension, "extension.js"), EXTENSION);
  writeFileSync(join(settings, "keyfile"), `[org/gnome/shell]\nenabled-extensions=['${UUID}']\ndisable-user-extensions=false\nwelcome-dialog-last-shown-version='999'\n`);
  writeFileSync(join(env.XDG_DATA_HOME, "gnome-shell/lock-warning-shown"), ""); // no notice that locking the screen needs GDM
  Object.assign(env, { GSETTINGS_BACKEND: "keyfile", DBUS_SYSTEM_BUS_ADDRESS: env.DBUS_SESSION_BUS_ADDRESS, XDG_CURRENT_DESKTOP: "GNOME", XDG_SESSION_TYPE: "wayland" });
  session.start(shell, ["--headless", "--no-x11", "--wayland-display", "wayland-lith", "--virtual-monitor", "1024x768"]);
  await session.waitName(NAME, 60000);
  // The bus would start it on demand: this program takes the notices of other applications and hands them to the shell.
  const [command, ...args] = noticeService(shell);
  session.start(command, args);
  await session.waitName("org.freedesktop.Notifications");
  env.WAYLAND_DISPLAY = "wayland-lith";
  const call = (method) => {
    const { status, stdout, stderr } = session.busctl("--json=short", "call", NAME, "/", NAME, method);
    if (status !== 0) throw new Error(`${method}: ${stderr}`);
    return JSON.parse(stdout).data[0];
  };
  const done = async (method) => {
    const end = Date.now() + 20000;
    for (let missing; (missing = call(method)) !== "";) {
      if (Date.now() > end) throw new Error(`GNOME Shell: ${method} still waits for ${missing}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  return {
    active: () => call("Active"), attention: () => call("Attention"),
    leave: () => done("Leave"), click: () => done("Click"),
  };
}
