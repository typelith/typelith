// Generated from the liblith.a manifest (lith driver, driver/project/app-modules.ts). Do not edit.
declare module "lith:internal:system" {
  export class Opaque { private constructor(); private readonly __opaque: never; toString(): string; }
  export type Base64Decode = {
    data: ArrayBuffer;
    read: number;
    error: number;
  }
  function __project$Base64Decode(v0: ArrayBuffer, v1: number, v2: number): Base64Decode;
  export type BusEvent = {
    kind: number;
    ticket: number;
    call: number;
  }
  function __project$BusEvent(v0: number, v1: number, v2: number): BusEvent;
  export type CalendarDate = {
    valid: boolean;
    era?: string;
    eraYear?: number;
    monthCode: string;
    year: number;
    month: number;
    day: number;
    dayOfYear: number;
    daysInMonth: number;
    daysInYear: number;
    monthsInYear: number;
    leap: boolean;
  }
  function __project$CalendarDate(v0: boolean, v1: string | undefined, v2: number | undefined, v3: string, v4: number, v5: number, v6: number, v7: number, v8: number, v9: number, v10: number, v11: boolean): CalendarDate;
  export type ChildExitStatus = {
    status?: number;
    signal?: string;
  }
  function __project$ChildExitStatus(v0: number | undefined, v1: string | undefined): ChildExitStatus;
  export type ChildOutput = {
    pid: number;
    status?: number;
    signal?: string;
    stdout: ArrayBuffer;
    stderr: ArrayBuffer;
  }
  function __project$ChildOutput(v0: number, v1: number | undefined, v2: string | undefined, v3: ArrayBuffer, v4: ArrayBuffer): ChildOutput;
  export type ClockTime = {
    seconds: number;
    nanoseconds: number;
  }
  function __project$ClockTime(v0: number, v1: number): ClockTime;
  export type CompressionProgress = {
    consumed: number;
    produced: number;
    state: number;
  }
  function __project$CompressionProgress(v0: number, v1: number, v2: number): CompressionProgress;
  export type Datagram = {
    port: number;
    address: string;
    data: ArrayBuffer;
  }
  function __project$Datagram(v0: number, v1: string, v2: ArrayBuffer): Datagram;
  export type DirectoryChange = {
    eventType: string;
    filename: string;
  }
  function __project$DirectoryChange(v0: string, v1: string): DirectoryChange;
  export type DirentBatch = {
    kinds: ArrayBuffer;
    nameOffsets: ArrayBuffer;
    nameBytes: ArrayBuffer;
  }
  function __project$DirentBatch(v0: ArrayBuffer, v1: ArrayBuffer, v2: ArrayBuffer): DirentBatch;
  export type HttpResponseHead = {
    status: number;
    headers: ArrayBuffer;
    bytes?: ArrayBuffer;
    watched: boolean;
  }
  function __project$HttpResponseHead(v0: number, v1: ArrayBuffer, v2: ArrayBuffer | undefined, v3: boolean): HttpResponseHead;
  export type IntlLocaleInfo = {
    baseName: string;
    language: string;
    script?: string;
    region?: string;
    calendar?: string;
    collation?: string;
    hourCycle?: string;
    caseFirst?: string;
    numberingSystem?: string;
    numeric: boolean;
  }
  function __project$IntlLocaleInfo(v0: string, v1: string, v2: string | undefined, v3: string | undefined, v4: string | undefined, v5: string | undefined, v6: string | undefined, v7: string | undefined, v8: string | undefined, v9: boolean): IntlLocaleInfo;
  export type IntlParts = {
    types: ArrayBuffer;
    utf16Bounds: ArrayBuffer;
    text: string;
  }
  function __project$IntlParts(v0: ArrayBuffer, v1: ArrayBuffer, v2: string): IntlParts;
  export type IntlSegments = {
    utf16Bounds: ArrayBuffer;
    wordLikeBits: ArrayBuffer;
  }
  function __project$IntlSegments(v0: ArrayBuffer, v1: ArrayBuffer): IntlSegments;
  import type { StatFs } from "lith:fs";
  function __project$StatFs(v0: number, v1: number, v2: number, v3: number, v4: number, v5: number, v6: number): StatFs;
  import type { Stats } from "lith:fs";
  function __project$Stats(v0: number, v1: number, v2: number, v3: number, v4: number, v5: number, v6: number, v7: number, v8: number, v9: number, v10: number, v11: number, v12: number, v13: number): Stats;
  export type TerminalSize = {
    columns?: number;
    rows?: number;
  }
  function __project$TerminalSize(v0: number | undefined, v1: number | undefined): TerminalSize;
  export type WebSocketEvent = {
    kind: string;
    code: number;
    text: string;
    bytes?: ArrayBuffer;
    clean: boolean;
  }
  function __project$WebSocketEvent(v0: string, v1: number, v2: string, v3: ArrayBuffer | undefined, v4: boolean): WebSocketEvent;
  export class Archive {
    private constructor();
    static createTarFilter(): TarFilter;
    static createZip(): ZipWriter;
    static openZip(bytes: (ArrayBuffer | Uint8Array)): ZipReader;
    static packTar(path: string, gzip: boolean): ReadableStream<Uint8Array>;
    static unpackTar(path: string, gzip: boolean): WritableStream<Uint8Array>;
  }
  export class BusConnection {
    private constructor();
    call(destination: string, path: string, interface: string, member: string, values: BusValues, no_reply: boolean, timeout_ms: number): Promise<BusMessage>;
    close(): void;
    closed(): boolean;
    static open(address: string): Promise<BusConnection>;
    static sessionAddress(): string;
    static systemAddress(): string;
    uniqueName(): string;
  }
  export class BusFd {
    private constructor();
    close(): void;
    static duplicate(number: number): BusFd;
    number(): number;
    static pipe(): Array<BusFd>;
    read(max: number): Promise<Uint8Array>;
    write(data: (ArrayBuffer | Uint8Array)): Promise<void>;
  }
  export class BusInbox {
    private constructor();
    answer(call: number, values: BusValues): void;
    close(): void;
    declare(path: string, name: string, methods: Array<string>, properties: Array<string>, signals: Array<string>): void;
    emit(path: string, interface: string, name: string, values: BusValues): void;
    static open(connection: BusConnection, events: (value: BusEvent) => void): BusInbox;
    refuse(call: number, name: string, message: string): void;
    setProperty(path: string, interface: string, name: string, value: BusValues, announce: boolean): void;
    take(ticket: number): BusMessage;
    withdraw(path: string, interface: string): void;
  }
  export class BusMessage {
    private constructor();
    boolean(): boolean;
    bytes(): Uint8Array;
    copy(): BusMessage;
    count(): number;
    errorName(): (string | undefined);
    fd(): BusFd;
    int64(): bigint;
    interface(): string;
    member(): string;
    number(): number;
    path(): string;
    sender(): string;
    signature(): string;
    string(): string;
    uint64(): bigint;
  }
  export class BusValues {
    array(element: string, count: number): void;
    boolean(value: boolean): void;
    bytes(value: (ArrayBuffer | Uint8Array)): void;
    dictionary(key: string, value: string, count: number): void;
    fd(fd: BusFd): void;
    int64(value: bigint): void;
    constructor();
    number(code: string, value: number): boolean;
    string(code: string, value: string): boolean;
    structure(count: number): void;
    uint64(value: bigint): void;
    variant(): void;
  }
  export class ChildProcess {
    private constructor();
    processId(): number;
    readChannel(length: number, timeout_ms: number): Uint8Array;
    releaseExitReference(): void;
    sendSignal(signal: string, tree: boolean): void;
    startedAt(): (string | undefined);
    takeStandardError(): ReadableStream<Uint8Array>;
    takeStandardInput(): WritableStream<Uint8Array>;
    takeStandardOutput(): ReadableStream<Uint8Array>;
    writeChannel(data: Uint8Array): void;
  }
  export class CipherKey {
    private constructor();
    open(nonce: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array), aad: (ArrayBuffer | Uint8Array)): Uint8Array;
    seal(nonce: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array), aad: (ArrayBuffer | Uint8Array)): Uint8Array;
    secret(): Uint8Array;
  }
  export class ComCall {
    private constructor();
    answer(result: ComValues): void;
    id(): number;
    method(): number;
    throw(code: number, text: string): void;
    values(): ComValues;
  }
  export class ComFunctions {
    add(name: string, slot: number, parameters: ComTypes, result: ComType, direct: boolean, patience: number, otherwise: ComValues): void;
    constructor();
  }
  export class ComHandler {
    private constructor();
    close(): void;
    id(): number;
    object(): (ComObject | undefined);
  }
  export class ComInbox {
    private constructor();
    delegate(of: ComType, functions: ComFunctions): ComHandler;
    implement(of: ComType, functions: ComFunctions): ComHandler;
    implementEntries(of: ComInterface, functions: ComFunctions): ComHandler;
    keepRunning(keep: boolean): void;
    static open(receive: (value: number) => void): ComInbox;
    take(ticket: number): (ComCall | undefined);
  }
  export class ComInterface {
    private constructor();
    extends(other: ComInterface): void;
    static of(name: string, id: string): ComInterface;
  }
  export class ComMember {
    private constructor();
    call(values: ComValues, receive: unknown): void;
    callElsewhere(values: ComValues, main: boolean): Promise<ComValues>;
    static entry(of: ComInterface, slot: number, parameters: ComTypes, result: ComType, direct: boolean): ComMember;
    static named(owner: ComType, name: string, parameters: ComTypes, result: ComType, kind: number): ComMember;
  }
  export class ComObject {
    private constructor();
    address(): bigint;
    static at(address: bigint, owned: boolean, of: ComType): (ComObject | undefined);
    cancel(main: boolean): Promise<ComValues>;
    className(): string;
    close(): void;
    convert(of: ComType, values: ComValues, receive: unknown): void;
    convertElsewhere(of: ComType, main: boolean): Promise<ComValues>;
    static create(clsid: string, context: number, of: ComInterface, values: ComValues, receive: unknown): void;
    static createElsewhere(clsid: string, context: number, of: ComInterface, main: boolean): Promise<ComValues>;
    finish(of: ComType, main: boolean): Promise<ComValues>;
    isSame(other: ComObject): boolean;
    static make(values: ComValues, of: ComType): ComObject;
    progress(of: ComType, handler: ComObject, main: boolean): Promise<ComValues>;
    text(values: ComValues, receive: unknown): void;
  }
  export class ComType {
    private constructor();
    static array(of: ComType): ComType;
    static delegate(of: ComType, parameters: ComTypes, result: ComType): ComType;
    static enumeration(name: string): ComType;
    exists(): boolean;
    static generic(name: string, of: ComTypes): ComType;
    static interface(of: ComInterface): ComType;
    static named(name: string): ComType;
    static plain(number: number): ComType;
    static pointer(of: ComType, out: boolean, size: number): ComType;
    static scalar(number: number): ComType;
    static structure(name: string, fields: ComTypes): ComType;
  }
  export class ComTypes {
    add(name: string, of: ComType): void;
    constructor();
  }
  export class ComValues {
    boolean(): boolean;
    bytes(): Uint8Array;
    failed(): boolean;
    kind(): number;
    list(): number;
    long(): bigint;
    constructor();
    number(): number;
    object(): ComObject;
    putBoolean(value: boolean): void;
    putBytes(value: (ArrayBuffer | Uint8Array)): void;
    putList(count: number): void;
    putLong(value: bigint): void;
    putNull(): void;
    putNumber(value: number): void;
    putObject(object: ComObject): void;
    putText(value: string): void;
    takeNull(): boolean;
    text(): string;
  }
  export class Compress {
    private constructor();
    static brotliCompress(data: (ArrayBuffer | Uint8Array), level: number): Promise<Uint8Array>;
    static brotliCompressSync(data: (ArrayBuffer | Uint8Array), level: number): Uint8Array;
    static brotliDecompress(data: (ArrayBuffer | Uint8Array), max: number): Promise<Uint8Array>;
    static brotliDecompressSync(data: (ArrayBuffer | Uint8Array), max: number): Uint8Array;
    static crc32(data: (ArrayBuffer | Uint8Array), initial: number): number;
    static deflate(data: (ArrayBuffer | Uint8Array), level: number): Promise<Uint8Array>;
    static deflateRaw(data: (ArrayBuffer | Uint8Array), level: number): Promise<Uint8Array>;
    static deflateRawSync(data: (ArrayBuffer | Uint8Array), level: number): Uint8Array;
    static deflateSync(data: (ArrayBuffer | Uint8Array), level: number): Uint8Array;
    static gunzip(data: (ArrayBuffer | Uint8Array), max: number): Promise<Uint8Array>;
    static gunzipSync(data: (ArrayBuffer | Uint8Array), max: number): Uint8Array;
    static gzip(data: (ArrayBuffer | Uint8Array), level: number): Promise<Uint8Array>;
    static gzipSync(data: (ArrayBuffer | Uint8Array), level: number): Uint8Array;
    static inflate(data: (ArrayBuffer | Uint8Array), max: number): Promise<Uint8Array>;
    static inflateRaw(data: (ArrayBuffer | Uint8Array), max: number): Promise<Uint8Array>;
    static inflateRawSync(data: (ArrayBuffer | Uint8Array), max: number): Uint8Array;
    static inflateSync(data: (ArrayBuffer | Uint8Array), max: number): Uint8Array;
    static zstdCompress(data: (ArrayBuffer | Uint8Array), level: number): Promise<Uint8Array>;
    static zstdCompressSync(data: (ArrayBuffer | Uint8Array), level: number): Uint8Array;
    static zstdDecompress(data: (ArrayBuffer | Uint8Array), max: number): Promise<Uint8Array>;
    static zstdDecompressSync(data: (ArrayBuffer | Uint8Array), max: number): Uint8Array;
  }
  export class Crypto {
    private constructor();
    static aes128GcmOpen(key: SecretKey, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array): Uint8Array;
    static aes128GcmSeal(key: SecretKey, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array): Uint8Array;
    static aes256GcmOpen(key: SecretKey, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array): Uint8Array;
    static aes256GcmSeal(key: SecretKey, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array): Uint8Array;
    static chacha20Poly1305Open(key: SecretKey, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array): Uint8Array;
    static chacha20Poly1305Seal(key: SecretKey, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array): Uint8Array;
    static ed25519Generate(): SecretKey;
    static ed25519PublicKey(key: SecretKey): Uint8Array;
    static ed25519Sign(key: SecretKey, data: Uint8Array): Uint8Array;
    static ed25519Verify(key: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array), signature: (ArrayBuffer | Uint8Array)): boolean;
    static p256Generate(): SecretKey;
    static p256PublicKey(key: SecretKey): Uint8Array;
    static p256Sign(key: SecretKey, data: Uint8Array): Uint8Array;
    static p256Verify(key: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array), signature: (ArrayBuffer | Uint8Array)): boolean;
    static randomBytes(length: number): Uint8Array;
    static sha1(): HashAlgorithm;
    static sha256(): HashAlgorithm;
    static sha384(): HashAlgorithm;
    static sha512(): HashAlgorithm;
    static timingSafeEqual(a: (ArrayBuffer | Uint8Array), b: (ArrayBuffer | Uint8Array)): boolean;
    static x25519(): EphemeralKey;
  }
  export class DerivationKey {
    private constructor();
    hkdfSha1(salt: (ArrayBuffer | Uint8Array), info: (ArrayBuffer | Uint8Array), length: number): Uint8Array;
    hkdfSha256(salt: (ArrayBuffer | Uint8Array), info: (ArrayBuffer | Uint8Array), length: number): Uint8Array;
    hkdfSha384(salt: (ArrayBuffer | Uint8Array), info: (ArrayBuffer | Uint8Array), length: number): Uint8Array;
    hkdfSha512(salt: (ArrayBuffer | Uint8Array), info: (ArrayBuffer | Uint8Array), length: number): Uint8Array;
    pbkdf2Sha1(salt: Uint8Array, iterations: number, length: number): Promise<Uint8Array>;
    pbkdf2Sha256(salt: Uint8Array, iterations: number, length: number): Promise<Uint8Array>;
    pbkdf2Sha384(salt: Uint8Array, iterations: number, length: number): Promise<Uint8Array>;
    pbkdf2Sha512(salt: Uint8Array, iterations: number, length: number): Promise<Uint8Array>;
  }
  export class DirectoryWatcher {
    private constructor();
    close(): void;
  }
  export class DnsResult {
    private constructor();
    ports(): Array<number>;
    preferences(): Array<number>;
    priorities(): Array<number>;
    strings(): Array<string>;
    weights(): Array<number>;
  }
  export class Encoding {
    private constructor();
    static decodeBase64(text: string, url: boolean, mode: number, limit: number): Base64Decode;
    static decoder(name: string, fatal: boolean, ignore_bom: boolean): LegacyDecoder;
    static domainToAscii(domain: string): string;
    static domainToUnicode(domain: string): string;
    static encodeBase64(data: (ArrayBuffer | Uint8Array), url: boolean, omit: boolean): string;
    static encoder(name: string): TextCodec;
    static nameForLabel(label: string): string;
  }
  export class EphemeralKey {
    private constructor();
    agree(peer: (ArrayBuffer | Uint8Array)): SecretKey;
    close(): void;
    publicKey(): Uint8Array;
  }
  export class FileDescriptor {
    private constructor();
    close(): void;
    fd(): number;
    read(length: number, position: number): Promise<Uint8Array>;
    sync(data: boolean): Promise<void>;
    write(source: Uint8Array, position: number): Promise<number>;
  }
  export class Fs {
    private constructor();
    static changeMode(path: string, mode: number): Promise<void>;
    static changeModeSync(path: string, mode: number): void;
    static copyFile(from: string, to: string, exclusive: boolean, reflink: boolean): Promise<void>;
    static copyFileSync(from: string, to: string, exclusive: boolean, reflink: boolean): void;
    static exchange(a: string, b: string): Promise<void>;
    static exchangeSync(a: string, b: string): void;
    static existsSync(path: string): boolean;
    static link(from: string, to: string): Promise<void>;
    static linkSync(from: string, to: string): void;
    static makeDirectory(path: string, recursive: boolean, mode: number): Promise<(string | undefined)>;
    static makeDirectorySync(path: string, recursive: boolean, mode: number): (string | undefined);
    static open(path: string, read: boolean, write: boolean, append: boolean, truncate: boolean, create: boolean, exclusive: boolean, mode: number): Promise<FileDescriptor>;
    static openFlag(name: string): number;
    static openNumeric(path: string, flags: number, mode: number): Promise<FileDescriptor>;
    static readBytes(path: string): Promise<Uint8Array>;
    static readBytesSync(path: string): Uint8Array;
    static readDirectory(path: string): Promise<Array<string>>;
    static readDirectoryEntries(path: string): Promise<DirentBatch>;
    static readDirectoryEntriesSync(path: string): DirentBatch;
    static readDirectorySync(path: string): Array<string>;
    static readLink(path: string): Promise<string>;
    static readLinkSync(path: string): string;
    static readRange(path: string, offset: number, length: number): Promise<Uint8Array>;
    static readStream(path: string, chunk: number): ReadableStream<Uint8Array>;
    static realPath(path: string): Promise<string>;
    static realPathSync(path: string): string;
    static remove(path: string, recursive: boolean, force: boolean): Promise<void>;
    static removeDirectory(path: string): Promise<void>;
    static removeDirectorySync(path: string): void;
    static removeSync(path: string, recursive: boolean, force: boolean): void;
    static rename(from: string, to: string): Promise<void>;
    static renameNoReplace(from: string, to: string): Promise<void>;
    static renameNoReplaceSync(from: string, to: string): void;
    static renameSync(from: string, to: string): void;
    static replaceSync(path: string, source: Uint8Array, mode: number): void;
    static setTimes(path: string, atime: number, mtime: number): Promise<void>;
    static setTimesSync(path: string, atime: number, mtime: number): void;
    static stat(path: string, follow: boolean): Promise<Stats>;
    static statSync(path: string, follow: boolean): Stats;
    static statfs(path: string): Promise<StatFs>;
    static statfsSync(path: string): StatFs;
    static symbolicLink(target: string, path: string): Promise<void>;
    static symbolicLinkSync(target: string, path: string): void;
    static unlink(path: string): Promise<void>;
    static unlinkSync(path: string): void;
    static watch(path: string, recursive: boolean, debounce_ms: number, changes: (value: DirectoryChange) => void): DirectoryWatcher;
    static writeBytes(path: string, source: Uint8Array, append: boolean, atomic: boolean, exclusive: boolean, mode: number): Promise<void>;
    static writeBytesSync(path: string, source: Uint8Array, append: boolean, exclusive: boolean, mode: number): void;
    static writeStream(path: string, append: boolean): WritableStream<Uint8Array>;
  }
  export class HashAlgorithm {
    private constructor();
    hash(data: (ArrayBuffer | Uint8Array)): Uint8Array;
    hkdf(key: (ArrayBuffer | Uint8Array), salt: (ArrayBuffer | Uint8Array), info: (ArrayBuffer | Uint8Array), length: number): SecretKey;
    hkdfSecret(key: SecretKey, salt: Uint8Array, info: Uint8Array, length: number): SecretKey;
    hmac(key: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array)): Uint8Array;
    hmacSecret(key: SecretKey, data: Uint8Array): Uint8Array;
    pbkdf2(password: (ArrayBuffer | Uint8Array), salt: (ArrayBuffer | Uint8Array), iterations: number, length: number): SecretKey;
    pbkdf2Secret(password: SecretKey, salt: Uint8Array, iterations: number, length: number): SecretKey;
    start(): HashState;
  }
  export class HashState {
    private constructor();
    finish(): Uint8Array;
    update(data: (ArrayBuffer | Uint8Array)): void;
  }
  export class Http {
    private constructor();
    static connectSessionLocal(path: string, protocol: string): Promise<HttpSession>;
    static connectSessionStream(read_id: number, write_id: number, authority: string, tls: boolean, protocol: string): Promise<HttpSession>;
    static connectSessionTcp(host: string, port: number, tls: boolean, server_name: string, ca: string, protocol: string): Promise<HttpSession>;
    static connectWebSocket(url: string, protocols: string): WebSocketHandle;
    static fetch(method: string, url: string, block: (ArrayBuffer | Uint8Array), body: ((ArrayBuffer | Uint8Array) | undefined)): HttpTransfer;
    static fetchFile(method: string, url: string, block: (ArrayBuffer | Uint8Array), path: string, offset: number, length: number): HttpTransfer;
    static fetchStream(method: string, url: string, block: (ArrayBuffer | Uint8Array)): HttpTransfer;
    static inspectRedirect(next: HttpTransfer, previous: HttpTransfer): void;
    static listen(host: string, port: number, connections: number, body: number, cert: (string | undefined), key: (string | undefined)): HttpListener;
    static listenLocal(path: string, connections: number, body: number, protocol: string): HttpListener;
    static listenWithProtocol(host: string, port: number, connections: number, body: number, cert: (string | undefined), key: (string | undefined), protocol: string): HttpListener;
    static serveSocketServer(server: SocketServer, connections: number, body: number, cert: (string | undefined), key: (string | undefined), protocol: string): HttpListener;
    static serveStream(read_id: number, write_id: number, body: number, cert: (string | undefined), key: (string | undefined), protocol: string): HttpListener;
  }
  export class HttpExchange {
    private constructor();
    body(chunk: number): (ReadableStream<Uint8Array> | undefined);
    closed(): Promise<void>;
    commitUpgrade(commit: boolean): void;
    failed(): boolean;
    headers(): Uint8Array;
    method(): string;
    peerPid(): (number | undefined);
    peerSid(): (string | undefined);
    peerUid(): (number | undefined);
    protocol(): string;
    remoteAddress(): string;
    remotePort(): number;
    respond(status: number, block: (ArrayBuffer | Uint8Array), body: ((ArrayBuffer | Uint8Array) | undefined)): (WritableStream<Uint8Array> | undefined);
    respondFile(status: number, block: (ArrayBuffer | Uint8Array), path: string, offset: number, length: number): void;
    target(): string;
    upgradeWebSocket(protocol: string, max_message: number): WebSocketHandle;
  }
  export class HttpListener {
    private constructor();
    readonly port: number;
    address(): string;
    drain(): void;
    requests(): (AsyncIterable<HttpExchange> | undefined);
    setTls(cert: string, key: string): void;
  }
  export class HttpSession {
    private constructor();
    close(): void;
    closed(): Promise<void>;
    fetch(method: string, url: string, block: (ArrayBuffer | Uint8Array), body: ((ArrayBuffer | Uint8Array) | undefined)): HttpTransfer;
    fetchFile(method: string, url: string, block: (ArrayBuffer | Uint8Array), path: string, offset: number, length: number): HttpTransfer;
    fetchStream(method: string, url: string, block: (ArrayBuffer | Uint8Array)): HttpTransfer;
    protocol(): string;
  }
  export class HttpTransfer {
    private constructor();
    body(): (ReadableStream<Uint8Array> | undefined);
    cancel(): void;
    head(redirect: number): Promise<HttpResponseHead>;
    inspectEvent(name: string, event_id: string, data: string): void;
    inspectReject(): void;
    upload(): (WritableStream<Uint8Array> | undefined);
  }
  export class Intl {
    private constructor();
    static calendarDate(id: string, days: number): CalendarDate;
    static calendarDiff(id: string, days1: number, days2: number, largest_unit: number): (Array<number> | undefined);
    static calendarFromFields(id: string, has_year: boolean, year: number, era: string, has_era_year: boolean, era_year: number, has_month: boolean, month: number, month_code: string, has_day: boolean, day: number, reject: boolean): (number | undefined);
    static calendarShift(id: string, days: number, years: number, months: number, reject: boolean): (number | undefined);
  }
  export class IoPipe {
    private constructor();
    cancel(): void;
    wait(): Promise<number>;
  }
  export class IoReadBridge {
    private constructor();
    readonly id: number;
    readable(): (ReadableStream<Uint8Array> | undefined);
  }
  export class IoWriteBridge {
    private constructor();
    readonly id: number;
    writable(): (WritableStream<Uint8Array> | undefined);
  }
  export class JniCall {
    private constructor();
    answer(result: JniValues): void;
    method(): number;
    object(): number;
    throw(exception: JniObject): void;
    values(): JniValues;
  }
  export class JniCallback {
    private constructor();
    close(): void;
    id(): number;
    implement(of: JniClass, failed: JniValues): (JniObject | undefined);
    object(): JniObject;
  }
  export class JniClass {
    private constructor();
    static define(name: string, bytes: (ArrayBuffer | Uint8Array), failed: JniValues): (JniClass | undefined);
    static find(name: string, failed: JniValues): (JniClass | undefined);
    member(name: string, descriptor: string, kind: number, failed: JniValues): (JniValues | undefined);
    object(): JniObject;
  }
  export class JniFunctions {
    add(name: string, descriptor: string, patience: number, otherwise: JniValues): void;
    constructor();
  }
  export class JniInbox {
    private constructor();
    handler(of: JniClass, functions: JniFunctions, extend: boolean, failed: JniValues): (JniCallback | undefined);
    keepRunning(keep: boolean): void;
    static open(class_file: (ArrayBuffer | Uint8Array), receive: (value: number) => void, failed: JniValues): (JniInbox | undefined);
    take(ticket: number): (JniCall | undefined);
  }
  export class JniObject {
    private constructor();
    className(): string;
    close(): void;
    convert(descriptor: string): JniValues;
    exception(): JniValues;
    isSame(other: JniObject): boolean;
    static make(values: JniValues, descriptor: string): JniObject;
  }
  export class JniValues {
    another(): JniValues;
    boolean(): boolean;
    call(receive: unknown): void;
    callAlone(): boolean;
    callElsewhere(main: boolean): Promise<JniValues>;
    clear(): void;
    elements(): Uint8Array;
    list(): number;
    long(): bigint;
    constructor();
    number(): number;
    object(): JniObject;
    putBoolean(value: boolean): void;
    putElements(value: (ArrayBuffer | Uint8Array)): void;
    putList(count: number): void;
    putLong(value: bigint): void;
    putNull(): void;
    putNumber(value: number): void;
    putObject(object: JniObject): void;
    putText(value: string): void;
    takeNull(): boolean;
    text(): string;
    threw(): boolean;
  }
  export class JniVm {
    private constructor();
    static running(): boolean;
    static start(home: string, class_path: Array<string>, options: Array<string>): void;
  }
  export class LegacyDecoder {
    private constructor();
    decode(data: (ArrayBuffer | Uint8Array), stream: boolean): (string | undefined);
  }
  export class MacKey {
    private constructor();
    secret(): Uint8Array;
    sign(data: (ArrayBuffer | Uint8Array)): Uint8Array;
    verify(data: (ArrayBuffer | Uint8Array), tag: (ArrayBuffer | Uint8Array)): boolean;
  }
  export class Net {
    private constructor();
    static connectLocalSocket(path: string): Promise<SocketConnection>;
    static connectSocket(host: string, number: number, tls: boolean, server_name: string, alpn: Array<string>, ca: string, dns_transports: Array<string>, dns_hosts: Array<string>, dns_ports: Array<number>, dns_sni: Array<string>, dns_cas: Array<string>): Promise<SocketConnection>;
    static listenSocketLocal(path: string): SocketServer;
    static listenSocketTcp(host: string, number: number, has_tls: boolean, cert: string, key: string, alpn: Array<string>): SocketServer;
    static openUdpSocket(has_local: boolean, local_host: string, local_port: number, has_remote: boolean, remote_host: string, remote_port: number, dns_transports: Array<string>, dns_hosts: Array<string>, dns_ports: Array<number>, dns_sni: Array<string>, dns_cas: Array<string>): Promise<UdpSocketHandle>;
    static resolveDns(name: string, record_type: string, transports: Array<string>, hosts: Array<string>, ports: Array<number>, server_names: Array<string>, cas: Array<string>, timeout_ms: number): Promise<DnsResult>;
    static upgradeTlsSocket(read_id: number, write_id: number, server_name: string, alpn: Array<string>, ca: string): Promise<SocketConnection>;
  }
  export class ObjcCall {
    private constructor();
    answer(result: ObjcValues): void;
    id(): number;
    method(): number;
    throw(error: ObjcValues): void;
    values(): ObjcValues;
  }
  export class ObjcCallable {
    private constructor();
    call(block: ObjcObject, values: ObjcValues, receive: unknown): void;
    callElsewhere(block: ObjcObject, values: ObjcValues, main: boolean): Promise<ObjcValues>;
    static of(parameters: ObjcTypes, result: ObjcType): ObjcCallable;
  }
  export class ObjcClass {
    private constructor();
    accessor(property: string, fixed: boolean, set: boolean): string;
    static exists(name: string): boolean;
    static find(name: string): ObjcClass;
    member(selector: string, parameters: ObjcTypes, result: ObjcType, kind: number): ObjcMember;
    object(): ObjcObject;
  }
  export class ObjcFunctions {
    add(selector: string, parameters: ObjcTypes, result: ObjcType, patience: number, otherwise: ObjcValues): void;
    constructor();
  }
  export class ObjcHandler {
    private constructor();
    class(): (ObjcClass | undefined);
    close(): void;
    id(): number;
    object(): (ObjcObject | undefined);
  }
  export class ObjcInbox {
    private constructor();
    block(functions: ObjcFunctions): ObjcHandler;
    extend(parent: ObjcClass, name: string, protocols: ObjcProtocols, functions: ObjcFunctions): ObjcHandler;
    implement(protocols: ObjcProtocols, functions: ObjcFunctions): ObjcHandler;
    keepRunning(keep: boolean): void;
    static open(receive: (value: number) => void): ObjcInbox;
    take(ticket: number): (ObjcCall | undefined);
  }
  export class ObjcMember {
    private constructor();
    call(values: ObjcValues, receive: unknown): void;
    callElsewhere(values: ObjcValues, main: boolean): Promise<ObjcValues>;
    static function(name: string, parameters: ObjcTypes, result: ObjcType, owned: boolean): ObjcMember;
    static ofProtocol(owner: string, selector: string, parameters: ObjcTypes, result: ObjcType): ObjcMember;
  }
  export class ObjcObject {
    private constructor();
    address(): bigint;
    static at(address: bigint, owned: boolean): (ObjcObject | undefined);
    className(): string;
    close(): void;
    convert(of: ObjcType): ObjcValues;
    description(): ObjcValues;
    isSame(other: ObjcObject): boolean;
    static make(values: ObjcValues, of: ObjcType): ObjcObject;
    responds(selector: string): boolean;
  }
  export class ObjcProtocol {
    private constructor();
    static find(name: string): (ObjcProtocol | undefined);
  }
  export class ObjcProtocols {
    add(protocol: ObjcProtocol): void;
    constructor();
  }
  export class ObjcRuntime {
    private constructor();
    static constant(name: string, of: ObjcType): ObjcValues;
    static load(name: string): void;
  }
  export class ObjcType {
    private constructor();
    static array(of: ObjcType): ObjcType;
    static block(parameters: ObjcTypes, result: ObjcType): ObjcType;
    static dictionary(key: ObjcType, value: ObjcType): ObjcType;
    static object(name: string): ObjcType;
    static out(of: ObjcType): ObjcType;
    static plain(number: number): ObjcType;
    static scalar(number: number): ObjcType;
    static set(of: ObjcType): ObjcType;
    static structure(fields: ObjcTypes): ObjcType;
  }
  export class ObjcTypes {
    add(of: ObjcType): void;
    constructor();
  }
  export class ObjcValues {
    boolean(): boolean;
    bytes(): Uint8Array;
    failed(): number;
    kind(): number;
    list(): number;
    long(): bigint;
    constructor();
    number(): number;
    object(): ObjcObject;
    putBoolean(value: boolean): void;
    putBytes(value: (ArrayBuffer | Uint8Array)): void;
    putList(count: number): void;
    putLong(value: bigint): void;
    putNull(): void;
    putNumber(value: number): void;
    putObject(object: ObjcObject): void;
    putText(value: string): void;
    putUnsigned(value: bigint): void;
    takeNull(): boolean;
    text(): string;
    unsigned(): bigint;
  }
  export class Os {
    private constructor();
    static architecture(): string;
    static availableParallelism(): number;
    static freeMemory(): number;
    static homeDirectory(): string;
    static hostName(): string;
    static platform(): string;
    static signalNames(): Array<string>;
    static signalNumber(name: string): (number | undefined);
    static totalMemory(): number;
    static uptime(): number;
  }
  export class Path {
    private constructor();
    static fileUrlToPath(host: string, pathname: string, windows: boolean): string;
    static pathToFileUrl(path: string, windows: boolean): string;
  }
  export class PipedChildProcess {
    private constructor();
    closeInput(): void;
    processId(): number;
    readExactOutput(length: number): Uint8Array;
    readOutput(max: number): Uint8Array;
    terminate(): void;
    waitForExit(): ChildExitStatus;
    writeInput(data: Uint8Array): void;
  }
  export class PrivateKey {
    private constructor();
    publicKey(): Uint8Array;
    secret(): Uint8Array;
    sign(data: (ArrayBuffer | Uint8Array)): Uint8Array;
  }
  export class Process {
    private constructor();
    static changeDirectory(path: string): void;
    static currentDirectory(): string;
    static environment(): Array<string>;
    static executablePath(): string;
    static flushOutput(): void;
    static isAlive(pid: number): boolean;
    static monotonicTime(): ClockTime;
    static onSignal(signal: string, events: (value: string) => void): void;
    static openTerminal(command: string, args: Array<string>, cwd: (string | undefined), env: Array<string>, columns: number, rows: number, exits: (value: ChildExitStatus) => void): PseudoTerminal;
    static parentProcessId(): number;
    static processId(): number;
    static readPassword(prompt: string): Promise<string>;
    static sendSignal(pid: number, signal: number): void;
    static sendSignalTo(pid: number, started: string, signal: number, tree: boolean): boolean;
    static sleepSync(ms: number): void;
    static spawnAsync(command: string, args: Array<string>, cwd: (string | undefined), env: (Array<string> | undefined), stdin: string, stdout: string, stderr: string, input: (ArrayBuffer | Uint8Array)): Promise<ChildOutput>;
    static spawnChild(command: string, args: Array<string>, cwd: (string | undefined), env: (Array<string> | undefined), stdin: string, stdout: string, stderr: string, fds: Array<number>, detached: boolean, group: boolean, kill_on_parent_exit: boolean, duplex: boolean, exits: (value: ChildExitStatus) => void): ChildProcess;
    static spawnPiped(command: string, args: Array<string>, cwd: (string | undefined), env: (Array<string> | undefined), stderr: string): PipedChildProcess;
    static spawnSync(command: string, args: Array<string>, cwd: (string | undefined), env: (Array<string> | undefined), stdin: string, stdout: string, stderr: string, input: Uint8Array): ChildOutput;
    static standardInput(): ReadableStream<Uint8Array>;
    static startedAt(pid: number): (string | undefined);
    static terminalSize(descriptor: number): TerminalSize;
    static wallTime(): ClockTime;
  }
  export class PseudoTerminal {
    private constructor();
    close(): void;
    processId(): number;
    resize(columns: number, rows: number): void;
    sendSignal(signal: string): void;
    startedAt(): (string | undefined);
    takeInput(): WritableStream<Uint8Array>;
    takeOutput(): ReadableStream<Uint8Array>;
  }
  export class SecretKey {
    private constructor();
    byteLength(): number;
    close(): void;
    equals(other: SecretKey): boolean;
    exportBytes(): Uint8Array;
    static fromBytes(bytes: Uint8Array): SecretKey;
    static generate(length: number): SecretKey;
    length(): number;
  }
  export class SocketConnection {
    private constructor();
    alpn(): string;
    localAddress(): string;
    localPort(): number;
    peerPid(): (number | undefined);
    peerSid(): (string | undefined);
    peerUid(): (number | undefined);
    readable(): (ReadableStream<Uint8Array> | undefined);
    remoteAddress(): string;
    remotePort(): number;
    writable(): (WritableStream<Uint8Array> | undefined);
  }
  export class SocketServer {
    private constructor();
    readonly port: number;
    accept(): Promise<SocketConnection>;
    address(): string;
    close(): void;
  }
  export class StaticAsset {
    private constructor();
    readonly size: number;
    static open(uri: string): Promise<StaticAsset>;
    read(offset: number, length: number): Uint8Array;
  }
  export class TarFilter {
    private constructor();
    close(): void;
    decide(include: boolean): void;
    pack(path: string, gzip: boolean, entries: (value: string) => void): ReadableStream<Uint8Array>;
  }
  export class TextCodec {
    private constructor();
    encode(text: string, stream: boolean): Uint8Array;
  }
  export class UdpSocketHandle {
    private constructor();
    readonly local_port: number;
    close(): void;
    localAddress(): string;
    receive(): Promise<Datagram>;
    remoteAddress(): (string | undefined);
    remotePort(): (number | undefined);
    send(data: (ArrayBuffer | Uint8Array), host: string, number: number): Promise<number>;
  }
  export class WebCrypto {
    private constructor();
    static aes128Gcm(secret: (ArrayBuffer | Uint8Array)): CipherKey;
    static aes256Gcm(secret: (ArrayBuffer | Uint8Array)): CipherKey;
    static derivationKey(secret: (ArrayBuffer | Uint8Array)): DerivationKey;
    static ed25519(secret: (ArrayBuffer | Uint8Array), public: (ArrayBuffer | Uint8Array)): PrivateKey;
    static generateAes128Gcm(): CipherKey;
    static generateAes256Gcm(): CipherKey;
    static generateEd25519(): PrivateKey;
    static generateHmacSha1(length: number): MacKey;
    static generateHmacSha256(length: number): MacKey;
    static generateHmacSha384(length: number): MacKey;
    static generateHmacSha512(length: number): MacKey;
    static generateP256(): PrivateKey;
    static generateP384(): PrivateKey;
    static hmacSha1(secret: (ArrayBuffer | Uint8Array)): MacKey;
    static hmacSha256(secret: (ArrayBuffer | Uint8Array)): MacKey;
    static hmacSha384(secret: (ArrayBuffer | Uint8Array)): MacKey;
    static hmacSha512(secret: (ArrayBuffer | Uint8Array)): MacKey;
    static p256(secret: (ArrayBuffer | Uint8Array), public: (ArrayBuffer | Uint8Array)): PrivateKey;
    static p384(secret: (ArrayBuffer | Uint8Array), public: (ArrayBuffer | Uint8Array)): PrivateKey;
    static rsaPkcs1Sha256(secret: (ArrayBuffer | Uint8Array)): PrivateKey;
    static rsaPkcs1Sha384(secret: (ArrayBuffer | Uint8Array)): PrivateKey;
    static rsaPkcs1Sha512(secret: (ArrayBuffer | Uint8Array)): PrivateKey;
    static rsaPssSha256(secret: (ArrayBuffer | Uint8Array)): PrivateKey;
    static rsaPssSha384(secret: (ArrayBuffer | Uint8Array)): PrivateKey;
    static rsaPssSha512(secret: (ArrayBuffer | Uint8Array)): PrivateKey;
    static verifyEd25519(public: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array), signature: (ArrayBuffer | Uint8Array)): boolean;
    static verifyP256(public: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array), signature: (ArrayBuffer | Uint8Array)): boolean;
    static verifyP384(public: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array), signature: (ArrayBuffer | Uint8Array)): boolean;
    static verifyRsaPkcs1Sha256(public: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array), signature: (ArrayBuffer | Uint8Array)): boolean;
    static verifyRsaPkcs1Sha384(public: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array), signature: (ArrayBuffer | Uint8Array)): boolean;
    static verifyRsaPkcs1Sha512(public: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array), signature: (ArrayBuffer | Uint8Array)): boolean;
    static verifyRsaPssSha256(public: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array), signature: (ArrayBuffer | Uint8Array)): boolean;
    static verifyRsaPssSha384(public: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array), signature: (ArrayBuffer | Uint8Array)): boolean;
    static verifyRsaPssSha512(public: (ArrayBuffer | Uint8Array), data: (ArrayBuffer | Uint8Array), signature: (ArrayBuffer | Uint8Array)): boolean;
  }
  export class WebSocketHandle {
    private constructor();
    bufferedAmount(): number;
    close(code: number, reason: string): void;
    closing(): boolean;
    receive(): Promise<WebSocketEvent>;
    reserveBinary(length: number): WebSocketWrite;
    sendBinary(bytes: (ArrayBuffer | Uint8Array)): void;
    sendText(text: string): void;
  }
  export class WebSocketWrite {
    private constructor();
    finish(bytes: ((ArrayBuffer | Uint8Array) | undefined)): void;
  }
  export class ZipReader {
    private constructor();
    names(): Array<string>;
    read(name: string): Uint8Array;
  }
  export class ZipWriter {
    private constructor();
    add(name: string, data: (ArrayBuffer | Uint8Array)): void;
    finish(): Uint8Array;
  }
  export function bytesTransfer(bytes: (ArrayBuffer | Uint8Array)): Uint8Array;
  export function compressionBrotli(): Opaque;
  export function compressionDeflate(): Opaque;
  export function compressionDeflateRaw(): Opaque;
  export function compressionGunzip(): Opaque;
  export function compressionGzip(): Opaque;
  export function compressionInflate(): Opaque;
  export function compressionInflateRaw(): Opaque;
  export function compressionStep(handle: Opaque, input: unknown, output: Uint8Array, eof: boolean): CompressionProgress;
  export function compressionUnbrotli(): Opaque;
  export function compressionUnzstd(): Opaque;
  export function compressionZstd(): Opaque;
  export function ffiBind(library: Opaque, names: Array<string>): void;
  export function ffiCallbackClose(id: number): void;
  export function ffiCallbackPointer(id: number, out: Uint32Array): void;
  export function ffiClose(library: Opaque): void;
  export function ffiOpen(path: string, global: boolean): Opaque;
  export function ffiReadBytes(low: number, high: number, length: number): Uint8Array;
  export function ffiReadString(low: number, high: number): string;
  export function ffiSymbol(library: Opaque, name: string, out: Uint32Array): void;
  export function ffiViewBytes(low: number, high: number, length: number): Uint8Array;
  export function gcAllocatedBytes(): number;
  export function intlCasemapConvert(s: string, lang: string, upper: boolean): string;
  export function intlCollatorCompare(c: Opaque, a: string, b: string): number;
  export function intlCollatorLocale(c: Opaque): string;
  export function intlCollatorNew(locales: Array<string>, usage: string, sensitivity: string, ignore_punctuation: boolean, numeric: (boolean | undefined), case_first: string): Opaque;
  export function intlCoreCanonicalize(tag: string): string;
  export function intlCoreLocaleExpand(tag: string, maximize: boolean): string;
  export function intlCoreLocaleInfo(tag: string): IntlLocaleInfo;
  export function intlCoreLocaleNew(tag: string, language: string, script: string, region: string, calendar: string, collation: string, hour_cycle: string, case_first: string, numeric: string, numbering_system: string): string;
  export function intlCoreResolve(tags: Array<string>, keys: Array<string>): string;
  export function intlCoreSupported(tags: Array<string>): Array<string>;
  export function intlDatetimeFormat(f: Opaque, t: number): string;
  export function intlDatetimeHourCycle(f: Opaque): string;
  export function intlDatetimeLocale(f: Opaque): string;
  export function intlDatetimeNew(locale: string, date_style: string, time_style: string, weekday: string, era: string, year: string, month: string, day: string, hour: string, minute: string, second: string, time_zone_name: string, hour_cycle: string, time_zone: string, fsd: number): (Opaque | undefined);
  export function intlDatetimeParts(f: Opaque, t: number): IntlParts;
  export function intlDatetimeTimeZone(f: Opaque): string;
  export function intlDatetimeZoneId(name: string): (string | undefined);
  export function intlDatetimeZoneOffset(name: string, millis: number): (number | undefined);
  export function intlDatetimeZoneTransition(name: string, epoch_secs: number, subsec_ns: number, next: boolean): (number | undefined);
  export function intlDatetimeZones(): Array<string>;
  export function intlDisplayLocale(locales: Array<string>): string;
  export function intlDisplayOf(locale: string, kind: string, code: string, style: string, standard: boolean): (string | undefined);
  export function intlListLocale(f: Opaque): string;
  export function intlListNew(locales: Array<string>, kind: string, style: string): Opaque;
  export function intlListParts(f: Opaque, items: Array<string>): IntlParts;
  export function intlNormalizeText(s: string, form: string): string;
  export function intlNumberCurrencyDigits(code: string): number;
  export function intlNumberFormat(nf: Opaque, x: number): string;
  export function intlNumberFormatString(nf: Opaque, s: string): (string | undefined);
  export function intlNumberLocale(nf: Opaque): string;
  export function intlNumberNew(locale: string, numbering_system: string, style: string, currency: string, currency_display: string, currency_sign: string, unit: string, unit_display: string, notation: string, compact_display: string, use_grouping: string, sign: string, min_int: number, min_frac: number, max_frac: number, min_sig: number, max_sig: number, rounding_type: string, increment: number, mode: string, strip_if_integer: boolean): Opaque;
  export function intlNumberNumberingSystem(nf: Opaque): string;
  export function intlNumberParts(nf: Opaque, x: number): IntlParts;
  export function intlNumberPartsString(nf: Opaque, s: string): IntlParts;
  export function intlPluralCategories(pr: Opaque): Array<string>;
  export function intlPluralNew(locale: string, ordinal: boolean, min_int: number, min_frac: number, max_frac: number, min_sig: number, max_sig: number, rounding_type: string, increment: number, mode: string, strip_if_integer: boolean): Opaque;
  export function intlPluralSelect(pr: Opaque, x: number): string;
  export function intlPluralSelectRange(pr: Opaque, x: number, y: number): string;
  export function intlRelativeFormat(f: Opaque, value: number, unit: string): string;
  export function intlRelativeLocale(f: Opaque): string;
  export function intlRelativeNew(locale: string, style: string, auto: boolean): Opaque;
  export function intlRelativeParts(f: Opaque, value: number, unit: string): IntlParts;
  export function intlSegmenterLocale(locales: Array<string>): string;
  export function intlSegmenterSegment(locale: string, granularity: string, s: string): IntlSegments;
  export function ioAbort(stream: Opaque, reason: unknown): boolean;
  export function ioBridgeReadable(): IoWriteBridge;
  export function ioBridgeWritable(): IoReadBridge;
  export function ioCancel(stream: Opaque): void;
  export function ioClose(stream: Opaque, callback: unknown): void;
  export function ioPipeHandoff(read_id: number, write_id: number): IoPipe;
  export function ioPull(stream: Opaque, view: unknown, callback: unknown): void;
  export function ioRevokeHandoff(id: number): void;
  export function ioTakeHandoff(stream: Opaque): number;
  export function ioWrite(stream: Opaque, chunk: unknown, callback: unknown): void;
  export function napiLoad(path: string, init: unknown): unknown;
}
