// Generated from the liblith.a manifest (lith driver, driver/project/app-modules.ts). Do not edit.
declare module "lith:native:dbus" {
  export type DBusExportEvent = {
    kind: number;
    id: number;
    path: string;
    interface: string;
    member: string;
    sender: string;
    signature: string;
    body: ArrayBuffer;
    error: string;
  }
  function __project$DBusExportEvent(v0: number, v1: number, v2: string, v3: string, v4: string, v5: string, v6: string, v7: ArrayBuffer, v8: string): DBusExportEvent;
  export type DBusSignal = {
    sender: string;
    path: string;
    interface: string;
    member: string;
    signature: string;
    body: ArrayBuffer;
    error: string;
    ticket: number;
  }
  function __project$DBusSignal(v0: string, v1: string, v2: string, v3: string, v4: string, v5: ArrayBuffer, v6: string, v7: number): DBusSignal;
  export class DBusConnection {
    private constructor();
    static addMatch(conn: DBusConnection, rule: string): Promise<Uint8Array>;
    static call(conn: DBusConnection, destination: string, path: string, interface: string, member: string, input: string, body: (ArrayBuffer | Uint8Array), output: string, no_reply: boolean, timeout_ms: number): Promise<Uint8Array>;
    close(): void;
    closed(): boolean;
    static getProperty(conn: DBusConnection, destination: string, path: string, interface: string, name: string, output: string, timeout_ms: number): Promise<Uint8Array>;
    static open(kind: number, address: string): DBusConnection;
    static openSession(): Promise<DBusConnection>;
    static removeMatch(conn: DBusConnection, rule: string): Promise<Uint8Array>;
    static setProperty(conn: DBusConnection, destination: string, path: string, interface: string, name: string, input: string, body: (ArrayBuffer | Uint8Array), timeout_ms: number): Promise<Uint8Array>;
    uniqueName(): string;
  }
  export class DBusExporter {
    private constructor();
    close(): void;
    complete(id: number, ok: boolean, output: string, body: (ArrayBuffer | Uint8Array), error_name: string, message: string): void;
    emit(path: string, interface: string, name: string, signature: string, body: (ArrayBuffer | Uint8Array)): void;
    static open(conn: DBusConnection, events: (value: DBusExportEvent) => void): DBusExporter;
    register(path: string, declaration: string): void;
    setProperty(path: string, interface: string, name: string, signature: string, body: (ArrayBuffer | Uint8Array)): void;
    unregister(path: string): void;
  }
  export class DBusFd {
    private constructor();
    static close(handle: number): void;
    static open(path: string, write: boolean, path_only: boolean): number;
    static pipe(): bigint;
    static read(handle: number, max: number): Promise<Uint8Array>;
    static write(handle: number, data: (ArrayBuffer | Uint8Array)): Promise<void>;
  }
  export class DBusListener {
    private constructor();
    claim(ticket: number): Uint8Array;
    close(): void;
    finish(ticket: number): void;
    static open(conn: DBusConnection, events: (value: DBusSignal) => void): DBusListener;
  }
  export class DBusSecretSession {
    private constructor();
    algorithm(): string;
    close(): void;
    decrypt(parameters: (ArrayBuffer | Uint8Array), value: (ArrayBuffer | Uint8Array)): Uint8Array;
    encrypt(value: (ArrayBuffer | Uint8Array)): Uint8Array;
    static open(conn: DBusConnection, destination: string, algorithm: string): Promise<DBusSecretSession>;
    path(): string;
  }
}
