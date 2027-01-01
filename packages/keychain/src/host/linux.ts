// Linux: the Secret Service (org.freedesktop.secrets) on the session bus: gnome-keyring, KWallet's ksecretd, KeePassXC.
// The proxies come from ../gen/linux.gen.ts (`lith bindgen dbus` of bindgen/linux/org.freedesktop.secrets.xml) and run through
// @typelith/bindgen-dbus; a secret travels over a `dh-ietf1024-sha256-aes128-cbc-pkcs7` session (the key stays in Rust, lith-core's
// platform::secret_service), `plain` only when the service refuses DH. Items live in the default collection (the `default`
// alias), identified by the attributes service + account, with the schema attribute libsecret tools list them under. The default
// service is the program's own (sandbox id, else program name).
import type * as Contract from "../contract.ts";
import { ownBytes, PlatformError, type Bytes, type PlatformErrorCode } from "@lapisui/capability-types";
import { DBusTransport, SECRET_PLAIN, dbusErrorName, dbusServiceAbsent, platformCode, type SecretSession } from "@typelith/bindgen-dbus";
import { programName, sandboxId } from "@typelith/bindgen-dbus/service";
import { DBUS_MEMBERS } from "../gen/linux.dbus.gen.js";
import { checkItem, type Interaction } from "./desktop.js";
import { passwordOf, withPassword } from "./password.js";
import { DBus, Collection, Item, Prompt, Service, installTransport, type DBusValue } from "../gen/linux.gen.js";

const NAME = "org.freedesktop.secrets";
const SERVICE_PATH = "/org/freedesktop/secrets";
const BUS = { kind: "session" } as const;
const SCHEMA = "org.lapis.keychain.Password";
const NONE = "/";

const transport = new DBusTransport(DBUS_MEMBERS);
installTransport(transport);

/** A failure of the service in the package's vocabulary: absent → UNSUPPORTED_OS, the generated module's own codes kept. */
function fail(error: unknown): PlatformError {
  if (dbusErrorName(error) === "org.freedesktop.Secret.Error.IsLocked") return new PlatformError("LOCKED");
  if (error instanceof PlatformError && error.code !== "INTERNAL") return error;
  if (dbusServiceAbsent(error)) return new PlatformError("UNSUPPORTED_OS", error);
  const code = platformCode(error);
  return new PlatformError(code === null ? "INTERNAL" : code as PlatformErrorCode, error);
}

async function openSession(): Promise<SecretSession> {
  try {
    return await transport.openSecretSession(BUS);
  } catch (dh) {
    if (dbusErrorName(dh) !== "org.freedesktop.DBus.Error.NotSupported") throw dh;
    try {
      return await transport.openSecretSession(BUS, SECRET_PLAIN);
    } catch {
      // no service that talks the Secret Service protocol answered
      throw new PlatformError("UNSUPPORTED_OS", dh);
    }
  }
}

/** Waits for a prompt of the service: dismissed → USER_CANCELLED; a deny-interaction caller never sees one. */
async function prompted(path: string, interaction: Interaction): Promise<DBusValue | undefined> {
  if (path === NONE) return undefined;
  await using prompt = Prompt.proxy(BUS, NAME, path);
  if (interaction === "deny") {
    await prompt.dismiss().catch(() => undefined);
    throw new PlatformError("PERMISSION_DENIED", "the keyring needs a prompt and interaction is denied");
  }
  type Answer = { dismissed: boolean; result: DBusValue };
  let done: (r: Answer | null) => void = () => {};
  const completed = new Promise<Answer | null>(resolve => { done = resolve; });
  // A replacement cannot complete a prompt made by the previous owner. Subscribe before Prompt
  // so even a service that exits immediately after replying cannot strand the caller.
  await using bus = DBus.proxy(BUS, "org.freedesktop.DBus", "/org/freedesktop/DBus");
  await using owner = await bus.onNameOwnerChanged((name, previous) => {
    if (name === NAME && previous !== "") done(null);
  });
  await using match = await prompt.onCompleted((dismissed, result) => { done({ dismissed, result }); });
  const r = await Promise.race([completed, prompt.prompt("").then(() => completed)]);
  if (r === null) throw new PlatformError("UNSUPPORTED_OS");
  if (r.dismissed) throw new PlatformError("USER_CANCELLED");
  return r.result;
}

/** The default collection path. Only a write can ask the service to create it. */
async function defaultCollection(service: Service, interaction: Interaction, create: boolean): Promise<string | null> {
  let path = await service.readAlias("default");
  if (path === NONE) {
    if (!create) return null;
    const made = await service.createCollection(new Map<string, DBusValue>([["org.freedesktop.Secret.Collection.Label", { kind: "string", value: "Login" }]]), "default");
    const result = await prompted(made.prompt, interaction);
    path = made.collection !== NONE ? made.collection : result?.kind === "objectPath" ? result.value : NONE;
    if (path === NONE) throw new PlatformError("INTERNAL", "the Secret Service made no default collection");
  }
  return path;
}

async function unlock(service: Service, collection: Collection, path: string, interaction: Interaction): Promise<void> {
  if (await collection.getLocked()) {
    if (interaction === "requireUnlocked") throw new PlatformError("LOCKED");
    const unlocked = await service.unlock([path]);
    await prompted(unlocked.prompt, interaction);
    if (await collection.getLocked()) throw new PlatformError("PERMISSION_DENIED", "the default keyring is locked");
  }
}

function attributes(account: string, opts: Contract.KeychainOptions | undefined): ReadonlyMap<string, string> {
  checkItem(account, opts);
  return new Map([["xdg:schema", SCHEMA], ["service", opts?.service ?? sandboxId() ?? programName()], ["account", account]]);
}

/** Runs with the default collection; null when there is none and it is not to be made. */
async function withVault<T>(interaction: Interaction, create: boolean,
  run: (collection: Collection, session: SecretSession) => Promise<T>): Promise<T | null> {
  try {
    const session = await openSession();
    try {
      await using service = Service.proxy(BUS, NAME, SERVICE_PATH);
      const path = await defaultCollection(service, interaction, create);
      if (path === null) return null;
      await using collection = Collection.proxy(BUS, NAME, path);
      await unlock(service, collection, path, interaction);
      return await run(collection, session);
    } finally {
      session.close();
    }
  } catch (error) {
    throw fail(error);
  }
}

export async function readSecret(attrs: ReadonlyMap<string, string>, interaction: Interaction): Promise<Bytes | null> {
  return withVault(interaction, false, async (collection, session) => {
    const [first] = await collection.searchItems(attrs);
    if (first === undefined) return null;
    await using item = Item.proxy(BUS, NAME, first);
    const secret = await item.getSecret(session.path);
    try { return ownBytes(session.decrypt(secret.f1, secret.f2)); }
    finally { if (session.algorithm === SECRET_PLAIN) secret.f2.fill(0); }
  });
}

export async function writeSecret(attrs: ReadonlyMap<string, string>, interaction: Interaction, label: string,
  bytes: Uint8Array, contentType: string, replace: boolean): Promise<void> {
  await withVault(interaction, true, async (collection, session) => {
    const props = new Map<string, DBusValue>([
      ["org.freedesktop.Secret.Item.Label", { kind: "string", value: label }],
      ["org.freedesktop.Secret.Item.Attributes", { kind: "dict", keySignature: "s", valueSignature: "s",
        entries: [...attrs].map(([key, value]) => ({ key: { kind: "string", value: key }, value: { kind: "string", value } })) }],
    ]);
    const sealed = session.encrypt(bytes);
    try {
      const made = await collection.createItem(props, { f0: session.path, f1: sealed.parameters, f2: sealed.value, f3: contentType }, replace);
      await prompted(made.prompt, interaction);
    } finally { if (session.algorithm === SECRET_PLAIN) sealed.value.fill(0); }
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
  await withVault(interaction, false, async collection => {
    for (const path of await collection.searchItems(attrs)) {
      await using item = Item.proxy(BUS, NAME, path);
      await prompted(await item.dbusDelete(), interaction);
    }
  });
}
export const deleteItem: typeof Contract.deleteItem = async (account, opts) => removeSecret(attributes(account, opts), opts?.interaction ?? "allow");
