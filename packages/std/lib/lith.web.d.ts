// Typelith standard library: the WinterCG-style globals that are not ECMAScript (console, timers, text encoding, streams, abort, …) (adapted from TypeScript's lib.lith.web.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt). File system, HTTP and sleep are the modules lith:fs, lith:http and lith:process (packages/std/src/lith/*.ts, §4.1).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>

interface Console {
  log(...args: unknown[]): void;
  error(...args: unknown[]): void;
  // stderr, as console.error
  warn(...args: unknown[]): void;
  // stdout, as console.log
  info(...args: unknown[]): void;
  debug(...args: unknown[]): void;
  // stderr, when the condition is falsy
  assert(condition?: unknown, ...args: unknown[]): void;
  // stdout; depth: 2 unless given, null shows every level
  dir(item?: unknown, options?: { depth?: number | null }): void;
  // stderr, without stack frames
  trace(...args: unknown[]): void;
}

declare var console: Console;

// The arguments after the delay go to the callback.
declare function setTimeout(callback: () => void, ms?: number): number;
declare function setTimeout<A extends unknown[]>(callback: (...args: A) => void, ms?: number, ...args: A): number;

declare function clearTimeout(id?: number): void;

declare function setInterval(callback: () => void, ms?: number): number;
declare function setInterval<A extends unknown[]>(callback: (...args: A) => void, ms?: number, ...args: A): number;

declare function clearInterval(id?: number): void;

declare function queueMicrotask(callback: () => void): void;

// structuredClone (packages/std/src/values/clone.ts): the result is checked against T at the call site (as with `as T`); class instances are copied as plain objects (as in JS),
// so a class T throws TypeError. There are no transferable objects: transfer must be empty.
interface StructuredSerializeOptions { transfer?: unknown[] }
declare function structuredClone<T>(value: T, options?: StructuredSerializeOptions): T;

interface TextEncoderEncodeIntoResult { read: number; written: number; }

declare class TextEncoder {
  constructor();
  readonly encoding: string;
  encode(input?: unknown): Uint8Array;
  encodeInto(source: string, destination: Uint8Array): TextEncoderEncodeIntoResult;
}

interface TextDecoderOptions { fatal?: boolean; ignoreBOM?: boolean; }

interface TextDecodeOptions { stream?: boolean; }

// Every fixed-byte view; what the lib's typed array methods take and hand back (a method value can be lent to another kind).
type AnyTypedArray = Uint8Array | Int8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array;

// = TypeScript's AllowSharedBufferSource: views do not carry their buffer type here.
type BufferSource = ArrayBufferLike | DataView | AnyTypedArray;

declare class TextDecoder {
  constructor(label?: unknown, options?: TextDecoderOptions);
  readonly encoding: string;
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;
  decode(input?: BufferSource, options?: TextDecodeOptions): string;
}

// WHATWG Streams core (packages/std/src/streams/*.ts): default controller,
// Writable, Transform, tee, pipe, from, async iteration, queuing strategies, text encode / decode streams, byte streams and BYOB reads. Variance annotations make tsc reject unsound assignments:
// `out` on the readable side, `in` on the writable side.
interface QueuingStrategySize<in T = unknown> {
  (chunk: T): number;
}

interface QueuingStrategy<in T = unknown> {
  highWaterMark?: number;
  size?: QueuingStrategySize<T>;
}

interface QueuingStrategyInit {
  highWaterMark: number;
}

declare class CountQueuingStrategy implements QueuingStrategy {
  constructor(init: QueuingStrategyInit);
  readonly highWaterMark: number;
  readonly size: QueuingStrategySize;
}

interface ArrayBufferViewLike { readonly byteLength: number }

declare class ByteLengthQueuingStrategy implements QueuingStrategy<ArrayBufferViewLike> {
  constructor(init: QueuingStrategyInit);
  readonly highWaterMark: number;
  readonly size: QueuingStrategySize<ArrayBufferViewLike>;
}

interface UnderlyingSourceStartCallback<out R> {
  (controller: ReadableStreamDefaultController<R>): unknown;
}

interface UnderlyingSourcePullCallback<out R> {
  (controller: ReadableStreamDefaultController<R>): void | PromiseLike<void>;
}

interface UnderlyingSourceCancelCallback {
  (reason?: unknown): void | PromiseLike<void>;
}

interface UnderlyingDefaultSource<out R = unknown> {
  start?(controller: ReadableStreamDefaultController<R>): unknown;
  pull?(controller: ReadableStreamDefaultController<R>): void | PromiseLike<void>;
  cancel?(reason?: unknown): void | PromiseLike<void>;
  type?: undefined;
}

interface UnderlyingByteSource {
  type: "bytes";
  autoAllocateChunkSize?: number;
  start?(controller: ReadableByteStreamController): unknown;
  pull?(controller: ReadableByteStreamController): void | PromiseLike<void>;
  cancel?(reason?: unknown): void | PromiseLike<void>;
}

interface StreamPipeOptions {
  preventAbort?: boolean;
  preventCancel?: boolean;
  preventClose?: boolean;
  signal?: AbortSignal | undefined;
}

interface ReadableStreamIteratorOptions {
  preventCancel?: boolean;
}

interface ReadableWritablePair<out R = unknown, in W = unknown> {
  readonly readable: ReadableStream<R>;
  readonly writable: WritableStream<W>;
}

interface ReadableStreamReadDoneResult<out T> { done: true; value: T | undefined }

interface ReadableStreamReadValueResult<out T> { done: false; value: T }

type ReadableStreamReadResult<T> = ReadableStreamReadValueResult<T> | ReadableStreamReadDoneResult<T>;

interface ReadableStreamAsyncIterator<out T> extends AsyncIteratorObject<T, BuiltinIteratorReturn, unknown> {
  [Symbol.asyncIterator](): ReadableStreamAsyncIterator<T>;
}

declare class ReadableStream<out R = unknown> {
  constructor(underlyingSource?: UnderlyingDefaultSource<R> | null, strategy?: QueuingStrategy<R>);
  constructor(underlyingSource: UnderlyingByteSource, strategy?: { highWaterMark?: number });
  static from<R>(asyncIterable: AsyncIterable<R> | Iterable<R | PromiseLike<R>>): ReadableStream<R>;
  readonly locked: boolean;
  cancel(reason?: unknown): Promise<void>;
  getReader(options: { mode: "byob" }): ReadableStreamBYOBReader;
  getReader(options?: { mode?: undefined }): ReadableStreamDefaultReader<R>;
  pipeThrough<T>(transform: ReadableWritablePair<T, R>, options?: StreamPipeOptions): ReadableStream<T>;
  pipeTo(destination: WritableStream<R>, options?: StreamPipeOptions): Promise<void>;
  tee(): [ReadableStream<R>, ReadableStream<R>];
  values(options?: ReadableStreamIteratorOptions): ReadableStreamAsyncIterator<R>;
  [Symbol.asyncIterator](options?: ReadableStreamIteratorOptions): ReadableStreamAsyncIterator<R>;
}

declare class ReadableStreamDefaultReader<out R = unknown> {
  constructor(stream: ReadableStream<R>);
  readonly closed: Promise<void>;
  cancel(reason?: unknown): Promise<void>;
  read(): Promise<ReadableStreamReadResult<R>>;
  releaseLock(): void;
}

declare class ReadableStreamDefaultController<in R = unknown> {
  private constructor();
  readonly desiredSize: number | null;
  close(): void;
  enqueue(chunk?: R): void;
  error(e?: unknown): void;
}

interface ReadableStreamBYOBReaderReadOptions {
  min?: number;
}

declare class ReadableStreamBYOBReader {
  constructor(stream: ReadableStream<Uint8Array>);
  readonly closed: Promise<void>;
  cancel(reason?: unknown): Promise<void>;
  read<T extends ArrayBufferView>(view: T, options?: ReadableStreamBYOBReaderReadOptions): Promise<ReadableStreamReadResult<T>>;
  releaseLock(): void;
}

declare class ReadableStreamBYOBRequest {
  private constructor();
  readonly view: ArrayBufferView | null;
  respond(bytesWritten: number): void;
  respondWithNewView(view: ArrayBufferView): void;
}

declare class ReadableByteStreamController {
  private constructor();
  readonly byobRequest: ReadableStreamBYOBRequest | null;
  readonly desiredSize: number | null;
  close(): void;
  enqueue(chunk: ArrayBufferView): void;
  error(e?: unknown): void;
}

interface UnderlyingSinkStartCallback {
  (controller: WritableStreamDefaultController): unknown;
}

interface UnderlyingSinkWriteCallback<in W> {
  (chunk: W, controller: WritableStreamDefaultController): void | PromiseLike<void>;
}

interface UnderlyingSinkCloseCallback {
  (): void | PromiseLike<void>;
}

interface UnderlyingSinkAbortCallback {
  (reason?: unknown): void | PromiseLike<void>;
}

interface UnderlyingSink<in W = unknown> {
  start?(controller: WritableStreamDefaultController): unknown;
  write?(chunk: W, controller: WritableStreamDefaultController): void | PromiseLike<void>;
  close?(): void | PromiseLike<void>;
  abort?(reason?: unknown): void | PromiseLike<void>;
  type?: undefined;
}

declare class WritableStream<in W = unknown> {
  constructor(underlyingSink?: UnderlyingSink<W> | null, strategy?: QueuingStrategy<W>);
  readonly locked: boolean;
  abort(reason?: unknown): Promise<void>;
  close(): Promise<void>;
  getWriter(): WritableStreamDefaultWriter<W>;
}

declare class WritableStreamDefaultWriter<in W = unknown> {
  constructor(stream: WritableStream<W>);
  readonly closed: Promise<void>;
  readonly desiredSize: number | null;
  readonly ready: Promise<void>;
  abort(reason?: unknown): Promise<void>;
  close(): Promise<void>;
  releaseLock(): void;
  write(chunk?: W): Promise<void>;
}

declare class WritableStreamDefaultController {
  private constructor();
  readonly signal: AbortSignal;
  error(e?: unknown): void;
}

interface TransformerStartCallback<out O> {
  (controller: TransformStreamDefaultController<O>): unknown;
}

interface TransformerTransformCallback<in I, out O> {
  (chunk: I, controller: TransformStreamDefaultController<O>): void | PromiseLike<void>;
}

interface TransformerFlushCallback<out O> {
  (controller: TransformStreamDefaultController<O>): void | PromiseLike<void>;
}

interface TransformerCancelCallback {
  (reason: unknown): void | PromiseLike<void>;
}

interface Transformer<in I = unknown, out O = unknown> {
  start?(controller: TransformStreamDefaultController<O>): unknown;
  transform?(chunk: I, controller: TransformStreamDefaultController<O>): void | PromiseLike<void>;
  flush?(controller: TransformStreamDefaultController<O>): void | PromiseLike<void>;
  cancel?(reason: unknown): void | PromiseLike<void>;
  readableType?: undefined;
  writableType?: undefined;
}

declare class TransformStream<in I = unknown, out O = unknown> {
  constructor(transformer?: Transformer<I, O> | null, writableStrategy?: QueuingStrategy<I>, readableStrategy?: QueuingStrategy<O>);
  readonly readable: ReadableStream<O>;
  readonly writable: WritableStream<I>;
}

declare class TransformStreamDefaultController<in O = unknown> {
  private constructor();
  readonly desiredSize: number | null;
  enqueue(chunk?: O): void;
  error(reason?: unknown): void;
  terminate(): void;
}

declare class TextEncoderStream {
  constructor();
  readonly encoding: string;
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<string>;
}

declare class TextDecoderStream {
  constructor(label?: string, options?: TextDecoderOptions);
  readonly encoding: string;
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;
  readonly readable: ReadableStream<string>;
  readonly writable: WritableStream<BufferSource>;
}

// AbortController / AbortSignal (packages/std/src/streams/abort.ts): an EventTarget; addEventListener("abort") and onabort share one ordered listener list.
declare class AbortSignal extends EventTarget {
  private constructor();
  readonly aborted: boolean;
  readonly reason: unknown;
  onabort: ((this: AbortSignal, ev: Event) => unknown) | null;
  throwIfAborted(): void;
  static timeout(ms: number): AbortSignal;
  static any(signals: readonly AbortSignal[]): AbortSignal;
  static abort(reason?: unknown): AbortSignal;
}

declare class AbortController {
  constructor();
  readonly signal: AbortSignal;
  abort(reason?: unknown): void;
}

// EventTarget / Event / CustomEvent (packages/std/src/async/events.ts): only the target itself (no tree, no capture / bubble path).
interface EventInit {
  bubbles?: boolean;
  cancelable?: boolean;
  composed?: boolean;
}

interface CustomEventInit<T = unknown> extends EventInit {
  detail?: T;
}

interface EventListener {
  (this: EventTarget, evt: Event): void; // called with the target as `this` (packages/std/src/async/events.ts)
}

interface EventListenerObject {
  handleEvent(evt: Event): void;
}

type EventListenerOrEventListenerObject = EventListener | EventListenerObject;

interface EventListenerOptions {
  capture?: boolean;
}

interface AddEventListenerOptions extends EventListenerOptions {
  once?: boolean;
  passive?: boolean;
  signal?: AbortSignal;
}

declare class Event {
  constructor(type: string, eventInitDict?: EventInit);
  static readonly NONE: number;
  static readonly CAPTURING_PHASE: number;
  static readonly AT_TARGET: number;
  static readonly BUBBLING_PHASE: number;
  readonly NONE: number;
  readonly CAPTURING_PHASE: number;
  readonly AT_TARGET: number;
  readonly BUBBLING_PHASE: number;
  readonly type: string;
  readonly target: EventTarget | null;
  readonly srcElement: EventTarget | null;
  readonly currentTarget: EventTarget | null;
  readonly eventPhase: number;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly defaultPrevented: boolean;
  readonly isTrusted: boolean;
  readonly timeStamp: number;
  returnValue: boolean;
  cancelBubble: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
  composedPath(): EventTarget[];
}

declare class CustomEvent<T = unknown> extends Event {
  constructor(type: string, eventInitDict?: CustomEventInit<T>);
  readonly detail: T | null;
}

declare class EventTarget {
  constructor();
  addEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: AddEventListenerOptions | boolean): void;
  removeEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: EventListenerOptions | boolean): void;
  dispatchEvent(event: Event): boolean;
}

declare class DOMException extends Error {
  constructor(message?: string, name?: string);
  readonly code: number;
}

// Web File API and multipart form fields.
type BlobPart = BufferSource | Blob | string;
interface BlobPropertyBag {
  type?: string;
  endings?: "transparent" | "native";
}
interface FilePropertyBag extends BlobPropertyBag { lastModified?: number }

/** If a source ends before the requested range is complete, reads reject with a
 *  DOMException named NotReadableError. A stream can deliver earlier chunks before it errors. */
declare class Blob {
  constructor(parts?: Iterable<BlobPart>, options?: BlobPropertyBag);
  readonly type: string;
  readonly size: number;
  slice(start?: number, end?: number, contentType?: string): Blob;
  arrayBuffer(): Promise<ArrayBuffer>;
  bytes(): Promise<Uint8Array>;
  text(): Promise<string>;
  stream(): ReadableStream<Uint8Array>;
}

declare class File extends Blob {
  constructor(parts: Iterable<BlobPart>, fileName: string, options?: FilePropertyBag);
  readonly name: string;
  readonly lastModified: number;
  readonly webkitRelativePath: string;
}

type FormDataEntryValue = File | string;

declare class FormData {
  constructor();
  append(name: string, value: string | Blob): void;
  append(name: string, value: Blob, fileName: string): void;
  set(name: string, value: string | Blob): void;
  set(name: string, value: Blob, fileName: string): void;
  delete(name: string): void;
  get(name: string): FormDataEntryValue | null;
  getAll(name: string): FormDataEntryValue[];
  has(name: string): boolean;
  forEach(callback: (value: FormDataEntryValue, name: string, parent: FormData) => void, thisArg?: unknown): void;
  entries(): IterableIterator<[string, FormDataEntryValue]>;
  keys(): IterableIterator<string>;
  values(): IterableIterator<FormDataEntryValue>;
  [Symbol.iterator](): IterableIterator<[string, FormDataEntryValue]>;
}

// Fetch (packages/std/src/web/fetch.ts).
type HeadersInit = Headers | [string, string][] | Record<string, string>;

declare class Headers {
  constructor(init?: HeadersInit);
  append(name: string, value: string): void;
  delete(name: string): void;
  get(name: string): string | null;
  getSetCookie(): string[];
  has(name: string): boolean;
  set(name: string, value: string): void;
  forEach(callback: (value: string, name: string, parent: Headers) => void, thisArg?: unknown): void;
  entries(): IterableIterator<[string, string]>;
  keys(): IterableIterator<string>;
  values(): IterableIterator<string>;
  [Symbol.iterator](): IterableIterator<[string, string]>;
}

type BodyInit = ReadableStream<Uint8Array> | BufferSource | Blob | FormData | URLSearchParams | string;

interface Body {
  readonly body: ReadableStream<Uint8Array> | null;
  readonly bodyUsed: boolean;
  arrayBuffer(): Promise<ArrayBuffer>;
  bytes(): Promise<Uint8Array>;
  blob(): Promise<Blob>;
  // at most 128 MiB and 10,000 fields, otherwise RangeError
  formData(): Promise<FormData>;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

interface ResponseInit {
  headers?: HeadersInit;
  status?: number;
  statusText?: string;
}

declare class Response implements Body {
  constructor(body?: BodyInit | null, init?: ResponseInit);
  static error(): Response;
  static json(data: unknown, init?: ResponseInit): Response;
  static redirect(url: string, status?: number): Response;
  readonly body: ReadableStream<Uint8Array> | null;
  readonly bodyUsed: boolean;
  readonly headers: Headers;
  readonly ok: boolean;
  readonly redirected: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly type: string;
  readonly url: string;
  arrayBuffer(): Promise<ArrayBuffer>;
  bytes(): Promise<Uint8Array>;
  blob(): Promise<Blob>;
  clone(): Response;
  // at most 128 MiB and 10,000 fields, otherwise RangeError
  formData(): Promise<FormData>;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

interface RequestInit {
  body?: BodyInit | null;
  duplex?: "half";
  headers?: HeadersInit;
  method?: string;
  redirect?: "follow" | "error" | "manual";
  signal?: AbortSignal | null;
}

declare class Request implements Body {
  constructor(input: Request | URL | string, init?: RequestInit);
  readonly body: ReadableStream<Uint8Array> | null;
  readonly bodyUsed: boolean;
  readonly headers: Headers;
  readonly method: string;
  readonly redirect: string;
  readonly signal: AbortSignal;
  readonly url: string;
  arrayBuffer(): Promise<ArrayBuffer>;
  bytes(): Promise<Uint8Array>;
  blob(): Promise<Blob>;
  clone(): Request;
  // at most 128 MiB and 10,000 fields, otherwise RangeError
  formData(): Promise<FormData>;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

declare function fetch(input: Request | URL | string, init?: RequestInit): Promise<Response>;

// URL / URLSearchParams (packages/std/src/url/url.ts, WHATWG URL). Deviation: no createObjectURL.
declare class URL {
  constructor(url: string | URL, base?: string | URL);
  static canParse(url: string | URL, base?: string | URL): boolean;
  static parse(url: string | URL, base?: string | URL): URL | null;
  href: string;
  readonly origin: string;
  protocol: string;
  username: string;
  password: string;
  host: string;
  hostname: string;
  port: string;
  pathname: string;
  search: string;
  readonly searchParams: URLSearchParams;
  hash: string;
  toString(): string;
  toJSON(): string;
}

declare class URLSearchParams {
  constructor(init?: [string, string][] | Record<string, string> | string | URLSearchParams);
  readonly size: number;
  append(name: string, value: string): void;
  delete(name: string, value?: string): void;
  get(name: string): string | null;
  getAll(name: string): string[];
  has(name: string, value?: string): boolean;
  set(name: string, value: string): void;
  sort(): void;
  toString(): string;
  forEach(callback: (value: string, key: string, parent: URLSearchParams) => void, thisArg?: unknown): void;
  entries(): IterableIterator<[string, string]>;
  keys(): IterableIterator<string>;
  values(): IterableIterator<string>;
  [Symbol.iterator](): IterableIterator<[string, string]>;
}

// crypto (packages/std/src/crypto/crypto.ts): a namespace object (members resolve statically, like Math; `crypto` cannot be used as a value). Random bytes come from the host.
// subtle: SHA-1 / SHA-256 / SHA-384 / SHA-512 digests; key operations support a fixed set of algorithms, and other algorithms and parameters are NotSupportedError.
interface Crypto {
  getRandomValues<T extends Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array>(array: T): T;
  // `string`, as the implementation (src/crypto.ts) returns: the template type `${string}-…` has an infinite domain,
  // outside the model (LiteralTypes.lean)
  randomUUID(): string;
  readonly subtle: SubtleCrypto;
}

declare var crypto: Crypto;

type AlgorithmIdentifier = string | { name: string };

type KeyType = "private" | "public" | "secret";
type KeyUsage = "decrypt" | "deriveBits" | "deriveKey" | "encrypt" | "sign" | "unwrapKey" | "verify" | "wrapKey";
type KeyFormat = "jwk" | "pkcs8" | "raw" | "spki";
type HashAlgorithmIdentifier = AlgorithmIdentifier;
type NamedCurve = string;

interface KeyAlgorithm { name: string }

declare class CryptoKey {
  private constructor();
  readonly type: KeyType;
  readonly extractable: boolean;
  readonly algorithm: KeyAlgorithm;
  readonly usages: KeyUsage[];
}

interface CryptoKeyPair { privateKey: CryptoKey; publicKey: CryptoKey }

// An alias, not an interface: `JSON.parse(text) as JsonWebKey` needs its members, and an interface declared here has none in the program.
type JsonWebKey = {
  alg?: string; crv?: string; d?: string; dp?: string; dq?: string; e?: string; ext?: boolean; k?: string; key_ops?: string[];
  kty?: string; n?: string; p?: string; q?: string; qi?: string; use?: string; x?: string; y?: string;
};

interface AesGcmParams { name: string; iv: BufferSource; additionalData?: BufferSource; tagLength?: number }
interface EcdsaParams { name: string; hash: HashAlgorithmIdentifier }
interface RsaPssParams { name: string; saltLength: number }
interface HkdfParams { name: string; hash: HashAlgorithmIdentifier; salt: BufferSource; info: BufferSource }
interface Pbkdf2Params { name: string; hash: HashAlgorithmIdentifier; salt: BufferSource; iterations: number }
interface HmacImportParams { name: string; hash: HashAlgorithmIdentifier; length?: number }
interface EcKeyImportParams { name: string; namedCurve: NamedCurve }
interface RsaHashedImportParams { name: string; hash: HashAlgorithmIdentifier }
interface HmacKeyGenParams { name: string; hash: HashAlgorithmIdentifier; length?: number }
interface AesKeyGenParams { name: string; length: number }
interface AesDerivedKeyParams { name: string; length: number }
interface EcKeyGenParams { name: string; namedCurve: NamedCurve }
/** An algorithm whose name is not a literal at the call: `hash`, `length` and `namedCurve` as the algorithm needs them. */
interface KeyAlgorithmParams {
  name: string; hash?: HashAlgorithmIdentifier; length?: number; namedCurve?: NamedCurve;
}

declare class SubtleCrypto {
  private constructor();
  // One overload per literal name: `crypto.subtle.digest("SHA-256", …)` links only SHA-256 (sigHash sub-entry).
  digest(algorithm: "SHA-256", data: BufferSource): Promise<ArrayBuffer>;
  digest(algorithm: "SHA-1", data: BufferSource): Promise<ArrayBuffer>;
  digest(algorithm: "SHA-384", data: BufferSource): Promise<ArrayBuffer>;
  digest(algorithm: "SHA-512", data: BufferSource): Promise<ArrayBuffer>;
  digest(algorithm: AlgorithmIdentifier, data: BufferSource): Promise<ArrayBuffer>;
  // Likewise one overload per algorithm: an algorithm written at the call links only its own code; one from a variable links all.
  importKey(format: KeyFormat, keyData: BufferSource | JsonWebKey, algorithm: { name: "HMAC"; hash: HashAlgorithmIdentifier; length?: number }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  importKey(format: KeyFormat, keyData: BufferSource | JsonWebKey, algorithm: { name: "AES-GCM" }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  importKey(format: KeyFormat, keyData: BufferSource | JsonWebKey, algorithm: { name: "ECDSA"; namedCurve: "P-256" }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  importKey(format: KeyFormat, keyData: BufferSource | JsonWebKey, algorithm: { name: "ECDSA"; namedCurve: "P-384" }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  importKey(format: KeyFormat, keyData: BufferSource | JsonWebKey, algorithm: { name: "RSASSA-PKCS1-v1_5"; hash: HashAlgorithmIdentifier }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  importKey(format: KeyFormat, keyData: BufferSource | JsonWebKey, algorithm: { name: "RSA-PSS"; hash: HashAlgorithmIdentifier }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  importKey(format: KeyFormat, keyData: BufferSource | JsonWebKey, algorithm: "HKDF", extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  importKey(format: KeyFormat, keyData: BufferSource | JsonWebKey, algorithm: "PBKDF2", extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  importKey(format: KeyFormat, keyData: BufferSource | JsonWebKey, algorithm: "Ed25519", extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  importKey(format: KeyFormat, keyData: BufferSource | JsonWebKey, algorithm: string | KeyAlgorithmParams, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  generateKey(algorithm: { name: "HMAC"; hash: HashAlgorithmIdentifier; length?: number }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  generateKey(algorithm: { name: "AES-GCM"; length: number }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  generateKey(algorithm: { name: "ECDSA"; namedCurve: "P-256" }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKeyPair>;
  generateKey(algorithm: { name: "ECDSA"; namedCurve: "P-384" }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKeyPair>;
  generateKey(algorithm: "Ed25519", extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKeyPair>;
  generateKey(algorithm: string | KeyAlgorithmParams, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey | CryptoKeyPair>;
  exportKey(format: "jwk", key: CryptoKey): Promise<JsonWebKey>;
  exportKey(format: "pkcs8" | "raw" | "spki", key: CryptoKey): Promise<ArrayBuffer>;
  exportKey(format: KeyFormat, key: CryptoKey): Promise<ArrayBuffer | JsonWebKey>;
  sign(algorithm: AlgorithmIdentifier | EcdsaParams | RsaPssParams, key: CryptoKey, data: BufferSource): Promise<ArrayBuffer>;
  verify(algorithm: AlgorithmIdentifier | EcdsaParams | RsaPssParams, key: CryptoKey, signature: BufferSource, data: BufferSource): Promise<boolean>;
  encrypt(algorithm: AlgorithmIdentifier | AesGcmParams, key: CryptoKey, data: BufferSource): Promise<ArrayBuffer>;
  decrypt(algorithm: AlgorithmIdentifier | AesGcmParams, key: CryptoKey, data: BufferSource): Promise<ArrayBuffer>;
  deriveBits(algorithm: AlgorithmIdentifier | HkdfParams | Pbkdf2Params, baseKey: CryptoKey, length?: number | null): Promise<ArrayBuffer>;
  deriveKey(algorithm: AlgorithmIdentifier | HkdfParams | Pbkdf2Params, baseKey: CryptoKey, derivedKeyType: { name: "HMAC"; hash: HashAlgorithmIdentifier; length?: number }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  deriveKey(algorithm: AlgorithmIdentifier | HkdfParams | Pbkdf2Params, baseKey: CryptoKey, derivedKeyType: { name: "AES-GCM"; length: number }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  deriveKey(algorithm: AlgorithmIdentifier | HkdfParams | Pbkdf2Params, baseKey: CryptoKey, derivedKeyType: string | KeyAlgorithmParams, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  wrapKey(format: KeyFormat, key: CryptoKey, wrappingKey: CryptoKey, wrapAlgorithm: AlgorithmIdentifier | AesGcmParams): Promise<ArrayBuffer>;
  unwrapKey(format: KeyFormat, wrappedKey: BufferSource, unwrappingKey: CryptoKey, unwrapAlgorithm: AlgorithmIdentifier | AesGcmParams, unwrappedKeyAlgorithm: { name: "HMAC"; hash: HashAlgorithmIdentifier; length?: number }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  unwrapKey(format: KeyFormat, wrappedKey: BufferSource, unwrappingKey: CryptoKey, unwrapAlgorithm: AlgorithmIdentifier | AesGcmParams, unwrappedKeyAlgorithm: { name: "AES-GCM" }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  unwrapKey(format: KeyFormat, wrappedKey: BufferSource, unwrappingKey: CryptoKey, unwrapAlgorithm: AlgorithmIdentifier | AesGcmParams, unwrappedKeyAlgorithm: string | KeyAlgorithmParams, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
}

declare function atob(data: string): string;

declare function btoa(data: string): string;

// performance (packages/std/src/crypto/crypto.ts): only now() (monotonic clock, milliseconds; the origin is the program's first call).
interface Performance {
  now(): number;
}

declare var performance: Performance;

// Web Storage (packages/std/src/web/storage.ts): synchronous, in memory; file persistence of localStorage is turned on by
// persistLocalStorage(path) of lith:storage. There is no property-style access and no storage event.
declare class Storage {
  private constructor();
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
}

declare var localStorage: Storage;

declare var sessionStorage: Storage;

// AsyncContext (TC39 proposal, Stage 2; packages/std/src/async/asynccontext.ts): context propagates with then / await / queueMicrotask / timers / IO callbacks
// (captured at registration); generators follow Node's AsyncLocalStorage and do not capture at creation. run takes only functions without parameters.
declare namespace AsyncContext {
  interface VariableOptions<T> {
    name?: string;
    defaultValue?: T;
  }
  class Variable<T> {
    constructor(options?: VariableOptions<T>);
    readonly name: string;
    run<R>(value: T, fn: () => R): R;
    get(): T | undefined;
  }
  class Snapshot {
    constructor();
    run<R>(fn: () => R): R;
    static wrap<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R;
  }
}

// Subset of Node's AsyncLocalStorage (node:async_hooks), built on AsyncContext.Variable; a global, no import needed.
// No enterWith / disable; exit as in Node 26: run(undefined, …).
interface AsyncLocalStorageOptions<T> {
  name?: string;
  defaultValue?: T;
}
declare class AsyncLocalStorage<T> {
  constructor(options?: AsyncLocalStorageOptions<T>);
  readonly name: string;
  run<R>(store: T, fn: () => R): R;
  getStore(): T | undefined;
  exit<R>(fn: () => R): R;
  static snapshot(): <R>(fn: () => R) => R;
  static bind<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R;
}
type CompressionFormat = "gzip" | "deflate" | "deflate-raw" | "brotli" | "zstd";

declare class MessageEvent extends Event {
  constructor(type: string, init: { data: string | ArrayBuffer | Uint8Array | Blob; origin?: string; lastEventId?: string });
  readonly data: string | ArrayBuffer | Uint8Array | Blob;
  readonly origin: string;
  readonly lastEventId: string;
}
declare class CloseEvent extends Event {
  constructor(type: string, init: { code: number; reason: string; wasClean: boolean });
  readonly code: number;
  readonly reason: string;
  readonly wasClean: boolean;
}
declare class WebSocket extends EventTarget {
  constructor(url: string, protocols?: string | string[]);
  static readonly CONNECTING: 0;
  static readonly OPEN: 1;
  static readonly CLOSING: 2;
  static readonly CLOSED: 3;
  readonly CONNECTING: 0;
  readonly OPEN: 1;
  readonly CLOSING: 2;
  readonly CLOSED: 3;
  readonly url: string;
  readonly readyState: number;
  readonly protocol: string;
  readonly bufferedAmount: number;
  /** "uint8array" is a Typelith extension. The default is "blob". */
  binaryType: "blob" | "arraybuffer" | "uint8array";
  onopen: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  send(data: string | BufferSource | Blob): void;
  close(code?: number, reason?: string): void;
}

declare class CompressionStream {
  constructor(format: "gzip");
  constructor(format: "deflate");
  constructor(format: "deflate-raw");
  constructor(format: "brotli");
  constructor(format: "zstd");
  constructor(format: CompressionFormat);
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array | ArrayBuffer>;
}
/** `maxOutputLength` as in `node:zlib` (not in the web standard): the stream fails with a RangeError past it. */
interface DecompressionStreamOptions {
  maxOutputLength?: number;
}
declare class DecompressionStream {
  constructor(format: "gzip", options?: DecompressionStreamOptions);
  constructor(format: "deflate", options?: DecompressionStreamOptions);
  constructor(format: "deflate-raw", options?: DecompressionStreamOptions);
  constructor(format: "brotli", options?: DecompressionStreamOptions);
  constructor(format: "zstd", options?: DecompressionStreamOptions);
  constructor(format: CompressionFormat, options?: DecompressionStreamOptions);
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array | ArrayBuffer>;
}

// EventSource (packages/std/src/web/eventsource.ts, WHATWG HTML §9.2): built on fetch and the ReadableStream of the response body; reconnection, Last-Event-ID,
// the retry field and event parsing follow the spec. withCredentials has no effect (there are no cookies).
interface EventSourceInit {
  withCredentials?: boolean;
}
declare class EventSource extends EventTarget {
  constructor(url: string, eventSourceInitDict?: EventSourceInit);
  static readonly CONNECTING: 0;
  static readonly OPEN: 1;
  static readonly CLOSED: 2;
  readonly CONNECTING: 0;
  readonly OPEN: 1;
  readonly CLOSED: 2;
  readonly url: string;
  readonly withCredentials: boolean;
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
}
