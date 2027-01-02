// Linux: the Secret Service (org.freedesktop.secrets) on the session bus: gnome-keyring, KWallet's ksecretd, KeePassXC.
// The classes come from ../gen/linux.gen.ts (`lith bindgen dbus` of bindgen/linux/org.freedesktop.secrets.xml) over `dbus`
// of lith:ffi; a secret travels over a `dh-ietf1024-sha256-aes128-cbc-pkcs7` session (the key exchange and AES-128-CBC cipher
// stay in Rust, lith:native:secret-service), `plain` only when the service refuses DH. Items live in the default collection
// (the `default` alias), identified by the attributes service + account, with the schema attribute libsecret tools list them
// under. The default service is the program's own (sandbox id, else program name).
import { dbus } from "lith:ffi";
import { start as startHandshake, type Cipher } from "lith:native:secret-service";
import type * as Contract from "../contract.ts";
import { ownBytes, PlatformError, type Bytes, type PlatformErrorCode } from "@lapisui/capability-types";
import { sessionBus } from "@typelith/bindgen-dbus/bus";
import { UNKNOWN_IS_FAULT, busError, dbusErrorName } from "@typelith/bindgen-dbus/errors";
import { programName, sandboxId } from "@typelith/bindgen-dbus/service";
import { checkItem, type Interaction } from "./desktop.js";
import { passwordOf, withPassword } from "./password.js";
import { Collection, DBus, Item, Prompt, Service, Session } from "../gen/linux.gen.js";

const NAME = "org.freedesktop.secrets";
const SERVICE_PATH = "/org/freedesktop/secrets";
const SCHEMA = "org.lapis.keychain.Password";
const NONE = "/";
const DH = "dh-ietf1024-sha256-aes128-cbc-pkcs7";
const PLAIN = "plain";

const ERRORS: Readonly<Record<string, PlatformErrorCode>> = {
  "org.freedesktop.Secret.Error.IsLocked": "LOCKED",
  ...UNKNOWN_IS_FAULT,
};

/** A failure of the service in the package's vocabulary: absent → UNSUPPORTED_OS, locked → LOCKED. */
const fail = (error: unknown): PlatformError => busError(error, ERRORS);

/** An open Secret Service session; closing wipes the AES key and sends `Session.Close` with noReply. */
class SecretSession implements Disposable {
  readonly path: string;
  readonly plain: boolean;
  readonly #bus: dbus.Bus;
  readonly #cipher: Cipher | undefined;
  #closed = false;
  constructor(bus: dbus.Bus, path: string, cipher: Cipher | undefined) {
    this.#bus = bus;
    this.path = path;
    this.#cipher = cipher;
    this.plain = cipher === undefined;
  }
  encrypt(bytes: Uint8Array): { readonly parameters: Uint8Array; readonly value: Uint8Array } {
    if (this.#cipher === undefined) return { parameters: new Uint8Array(0), value: bytes.slice() };
    const sealed = this.#cipher.encrypt(bytes);
    return { parameters: new Uint8Array(sealed.parameters), value: new Uint8Array(sealed.value) };
  }
  decrypt(parameters: Uint8Array, value: Uint8Array): Uint8Array {
    if (this.#cipher === undefined) return value.slice();
    return this.#cipher.decrypt(parameters, value);
  }
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#cipher !== undefined) this.#cipher.close();
    // Send Close without waiting: the caller is done whatever the service answers, and it ends with the connection at the latest.
    void new Session(this.#bus, NAME, this.path).close().catch(() => undefined);
  }
  [Symbol.dispose](): void { this.close(); }
}

async function openSession(bus: dbus.Bus, service: Service): Promise<SecretSession> {
  const handshake = startHandshake();
  try {
    const [output, path] = await service.openSession(DH, dbus.variant("ay", handshake.publicKey()));
    try {
      const cipher = handshake.finish(output.get("ay"));
      return new SecretSession(bus, path, cipher);
    } catch (error) {
      void new Session(bus, NAME, path).close().catch(() => undefined);
      throw error;
    }
  } catch (dh) {
    if (dbusErrorName(dh) !== "org.freedesktop.DBus.Error.NotSupported") throw dh;
    try {
      const [, path] = await service.openSession(PLAIN, dbus.variant("s", ""));
      return new SecretSession(bus, path, undefined);
    } catch {
      // no service that talks the Secret Service protocol answered
      throw new PlatformError("UNSUPPORTED_OS", dh);
    }
  } finally {
    handshake.close();
  }
}

/** Waits for a prompt of the service: dismissed → USER_CANCELLED; a deny-interaction caller never sees one. */
async function prompted(bus: dbus.Bus, path: string, interaction: Interaction): Promise<dbus.Variant | undefined> {
  if (path === NONE) return undefined;
  const prompt = new Prompt(bus, NAME, path);
  if (interaction === "deny") {
    await prompt.dismiss().catch(() => undefined);
    throw new PlatformError("PERMISSION_DENIED", "the keyring needs a prompt and interaction is denied");
  }
  type Answer = { dismissed: boolean; result: dbus.Variant };
  let done: (r: Answer | null) => void = () => {};
  const completed = new Promise<Answer | null>(resolve => { done = resolve; });
  // A replacement cannot complete a prompt made by the previous owner. Subscribe before Prompt
  // so even a service that exits immediately after replying cannot strand the caller.
  const daemon = new DBus(bus, "org.freedesktop.DBus", "/org/freedesktop/DBus");
  const owners = daemon.onNameOwnerChanged();
  const completions = prompt.onCompleted();
  try {
    void (async () => {
      try {
        for await (const [name, previous] of owners) {
          if (name === NAME && previous !== "") done(null);
        }
      } catch {
        done(null);
      }
    })();
    void (async () => {
      try {
        for await (const [dismissed, result] of completions) {
          done({ dismissed, result });
          break;
        }
      } catch {
        done(null);
      }
    })();
    const r = await Promise.race([completed, prompt.prompt("").then(() => completed)]);
    if (r === null) throw new PlatformError("UNSUPPORTED_OS");
    if (r.dismissed) throw new PlatformError("USER_CANCELLED");
    return r.result;
  } finally {
    completions[Symbol.dispose]();
    owners[Symbol.dispose]();
  }
}

/** The default collection path. Only a write can ask the service to create it. */
async function defaultCollection(bus: dbus.Bus, service: Service, interaction: Interaction, create: boolean): Promise<string | null> {
  let path = await service.readAlias("default");
  if (path === NONE) {
    if (!create) return null;
    const [collection, prompt] = await service.createCollection(new Map([["org.freedesktop.Secret.Collection.Label", dbus.variant("s", "Login")]]), "default");
    const result = await prompted(bus, prompt, interaction);
    path = collection !== NONE ? collection : result?.signature === "o" ? result.get("o") : NONE;
    if (path === NONE) throw new PlatformError("INTERNAL", "the Secret Service made no default collection");
  }
  return path;
}

async function unlock(bus: dbus.Bus, service: Service, collection: Collection, path: string, interaction: Interaction): Promise<void> {
  if (await collection.getLocked()) {
    if (interaction === "requireUnlocked") throw new PlatformError("LOCKED");
    const [, prompt] = await service.unlock([path]);
    await prompted(bus, prompt, interaction);
    if (await collection.getLocked()) throw new PlatformError("PERMISSION_DENIED", "the default keyring is locked");
  }
}

function attributes(account: string, opts: Contract.KeychainOptions | undefined): ReadonlyMap<string, string> {
  checkItem(account, opts);
  return new Map([["xdg:schema", SCHEMA], ["service", opts?.service ?? sandboxId() ?? programName()], ["account", account]]);
}

/** Runs with the default collection; null when there is none and it is not to be made. */
async function withVault<T>(interaction: Interaction, create: boolean,
  run: (bus: dbus.Bus, collection: Collection, session: SecretSession) => Promise<T>): Promise<T | null> {
  try {
    const bus = await sessionBus();
    const service = new Service(bus, NAME, SERVICE_PATH);
    using session = await openSession(bus, service);
    const path = await defaultCollection(bus, service, interaction, create);
    if (path === null) return null;
    const collection = new Collection(bus, NAME, path);
    await unlock(bus, service, collection, path, interaction);
    return await run(bus, collection, session);
  } catch (error) {
    throw fail(error);
  }
}

export async function readSecret(attrs: ReadonlyMap<string, string>, interaction: Interaction): Promise<Bytes | null> {
  return withVault(interaction, false, async (bus, collection, session) => {
    const [first] = await collection.searchItems(attrs);
    if (first === undefined) return null;
    const item = new Item(bus, NAME, first);
    const [sessionPath, parameters, value] = await item.getSecret(session.path);
    try {
      if (sessionPath !== session.path) throw new PlatformError("INTERNAL", "the Secret belongs to another session");
      return ownBytes(session.decrypt(parameters, value));
    } finally { if (session.plain) value.fill(0); }
  });
}

export async function writeSecret(attrs: ReadonlyMap<string, string>, interaction: Interaction, label: string,
  bytes: Uint8Array, contentType: string, replace: boolean): Promise<void> {
  await withVault(interaction, true, async (bus, collection, session) => {
    const props = new Map<string, dbus.Variant>([
      ["org.freedesktop.Secret.Item.Label", dbus.variant("s", label)],
      ["org.freedesktop.Secret.Item.Attributes", dbus.variant("a{ss}", attrs)],
    ]);
    const sealed = session.encrypt(bytes);
    try {
      const [, prompt] = await collection.createItem(props, [session.path, sealed.parameters, sealed.value, contentType], replace);
      await prompted(bus, prompt, interaction);
    } finally { if (session.plain) sealed.value.fill(0); }
  });
}

function write(account: string, bytes: Uint8Array, contentType: string, opts: Contract.KeychainOptions | undefined): Promise<void> {
  const label = opts?.service === undefined ? account : `${account} (${opts.service})`;
  return writeSecret(attributes(account, opts), opts?.interaction ?? "allow", label, bytes, contentType, true);
}

export const getPassword: typeof Contract.getPassword = async (account, opts) => passwordOf(await getBytes(account, opts));

export const getBytes: typeof Contract.getBytes = async (account, opts) => readSecret(attributes(account, opts), opts?.interaction ?? "allow");

export const setPassword: typeof Contract.setPassword = (account, password, opts) =>
  withPassword(password, bytes => write(account, bytes, "text/plain", opts));

export const setBytes: typeof Contract.setBytes = async (account, bytes, opts) =>
  write(account, bytes, "application/octet-stream", opts);

export async function removeSecret(attrs: ReadonlyMap<string, string>, interaction: Interaction): Promise<void> {
  await withVault(interaction, false, async (bus, collection) => {
    for (const path of await collection.searchItems(attrs)) {
      const item = new Item(bus, NAME, path);
      await prompted(bus, await item.dbusDelete(), interaction);
    }
  });
}
export const deleteItem: typeof Contract.deleteItem = async (account, opts) => removeSecret(attributes(account, opts), opts?.interaction ?? "allow");
