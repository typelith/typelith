// Android: @lapisui/camera over `jni` of `lith:ffi`.
// Camera2 session lifecycle, preview slot management, JPEG capture, Activity pause/resume/destroy,
// permissions and errors live in TypeScript; LapisCamera.java handles only the per-frame YUV sink.
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError, type OwnedSource, type PlatformErrorCode } from "@lapisui/capability-types";
import { activity, application, ensurePermissions, hasPermission, permissionAsked, requestPermissions, systemService } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  Activity, Application, Application_ActivityLifecycleCallbacks, ArrayList, CameraCaptureSession,
  CameraCharacteristics, CameraDevice, CameraManager, CameraMetadata, CaptureFailure,
  CaptureRequest, Display, DisplayManager, Handler, HandlerThread, ImageFormat, ImageReader,
  ImageReader_OnImageAvailableListener, LapisCamera, StreamConfigurationMap,
} from "../gen/android.gen.js";
import { createSlot, installFrames, releaseSlot } from "../android-frames.js";
import { JpegSource } from "./jpeg.js";
import { ExternalPreview } from "./preview.js";

const CAMERA_PERM = "android.permission.CAMERA";
const CAMERA_SERVICE = "camera";
const DISPLAY_SERVICE = "display";
/** The largest frames for the preview and the scanner. */
const FRAME_LIMIT = 1280 * 720;

export function toError(code: string | undefined | null, message: string | undefined | null): PlatformError {
  const c: PlatformErrorCode = code === "PERMISSION_DENIED" || code === "HARDWARE_UNAVAILABLE"
    || code === "UNSUPPORTED_OS" || code === "UNSUPPORTED_OPTION" ? code : "INTERNAL";
  return new PlatformError(c, message ?? code ?? "camera error");
}

function pickCameraId(cm: CameraManager, facing: string): string | null {
  const ids = cm.getCameraIdList();
  const wanted = facing === "user" ? CameraMetadata.LENS_FACING_FRONT : CameraMetadata.LENS_FACING_BACK;
  using lensKey = CameraCharacteristics.LENS_FACING;
  for (const id of ids) {
    if (id === null) continue;
    using cc = cm.getCameraCharacteristics(id);
    using rawLens = cc.get(lensKey);
    if (rawLens !== null && rawLens.as("int") === wanted) return id;
  }
  return ids.length === 0 ? null : (ids[0] ?? null);
}

interface Dim { readonly width: number; readonly height: number }

/** The camera's largest size with at most `limit` pixels. */
function largest(cc: CameraCharacteristics, format: number, limit: number): Dim {
  using mapKey = CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP;
  using rawMap = cc.get(mapKey);
  if (rawMap === null) return { width: 640, height: 480 };
  using map = new StreamConfigurationMap(rawMap.as("android.hardware.camera2.params.StreamConfigurationMap"));
  const sizes = map.getOutputSizes(format);
  let best: Dim | null = null;
  if (sizes !== null) {
    for (const s of sizes) {
      if (s === null) continue;
      using size = s;
      const w = size.getWidth(), h = size.getHeight();
      const area = w * h;
      if (area <= limit && (best === null || area > best.width * best.height)) best = { width: w, height: h };
    }
  }
  return best ?? { width: 640, height: 480 };
}

// ---- Activity lifecycle watcher shared across active camera sessions ----
const LapisActivityClass = jni.find("lith.lapis.LapisActivity");
const lapisActivityResumed = LapisActivityClass.field("resumed", "boolean");
const classIsInstance = jni.find("java.lang.Class").method("isInstance", { arguments: ["java.lang.Object?"], return: "boolean" });

function isLapisActivity(obj: jni.JavaObject | null): boolean {
  if (obj === null) return false;
  using cls = LapisActivityClass.toObject();
  return classIsInstance(cls, obj);
}

let appInstance: Application | undefined;
const androidApp = (): Application => appInstance ??= new Application(application().as("android.app.Application"));

let nextSessionId = 1;
const activeSessions = new Set<AndroidCameraSession>();
let lifecycleCb: jni.Implementation<"android.app.Application$ActivityLifecycleCallbacks"> | null = null;

function registerSession(session: AndroidCameraSession): void {
  activeSessions.add(session);
  if (lifecycleCb === null) {
    // ActivityLifecycleCallbacks runs on MAIN: all void + timeout: 0. Ref'd while sessions exist so headless open() waits for onResume.
    lifecycleCb = Application_ActivityLifecycleCallbacks.implement({
      onActivityCreated(a, b) { a?.close(); b?.close(); },
      onActivityStarted(a) { a?.close(); },
      onActivityResumed(a) {
        using actRef = a;
        if (isLapisActivity(actRef)) for (const s of [...activeSessions]) s.setResumed(true);
      },
      onActivityPaused(a) {
        using actRef = a;
        if (isLapisActivity(actRef)) for (const s of [...activeSessions]) s.setResumed(false);
      },
      onActivityStopped(a) { a?.close(); },
      onActivitySaveInstanceState(a, b) { a?.close(); b?.close(); },
      onActivityDestroyed(a) {
        using actRef = a;
        if (actRef !== null && isLapisActivity(actRef) && new Activity(actRef).isFinishing()) {
          for (const s of [...activeSessions]) s.end(null, "the window is closed");
        }
      },
    }, 0).ref();
    androidApp().registerActivityLifecycleCallbacks(lifecycleCb);
  }
}

function unregisterSession(session: AndroidCameraSession): void {
  activeSessions.delete(session);
  if (activeSessions.size === 0 && lifecycleCb !== null) {
    try { androidApp().unregisterActivityLifecycleCallbacks(lifecycleCb); } catch {}
    const cb = lifecycleCb;
    lifecycleCb = null;
    queueMicrotask(() => cb.close());
  }
}

/** Internal handle given to @lapisui/camera/scanner so it can attach a FrameSink and toggle repeating frames. */
export interface CameraScannerHandle {
  readonly pump: LapisCamera;
  readonly isClosed: () => boolean;
  readonly isScanning: () => boolean;
  setScanning(active: boolean): void;
}

export function scannerHandle(session: Contract.CameraSession): CameraScannerHandle {
  if (!(session instanceof AndroidCameraSession)) throw new TypeError("Expected a session of @lapisui/camera");
  return session.scannerHandle();
}

interface PendingCapture {
  resolve(bytes: Uint8Array): void;
  reject(err: PlatformError): void;
}

class AndroidCameraSession implements Contract.CameraSession {
  readonly #cm: CameraManager;
  readonly #cameraId: string;
  readonly #jpegSize: Dim;
  readonly #frameSize: Dim;
  readonly #thread: HandlerThread;
  readonly #handler: Handler;
  readonly #pump: LapisCamera;

  #slot = 0;
  #scanning = false;
  #resumed = false;
  #ended = false;
  /** Counts connections: an answer to an older one is ignored. */
  #connection = 0;

  #opening: { resolve(): void; reject(err: PlatformError): void } | null;
  #capturing: PendingCapture | null = null;
  #device: CameraDevice | null = null;
  #stream: CameraCaptureSession | null = null;
  #pictures: ImageReader | null = null;
  #frameSurface: jni.Instance<"android.view.Surface"> | null = null;
  #picListener: jni.Implementation<"android.media.ImageReader$OnImageAvailableListener"> | null = null;
  #deviceExt: jni.Extension<"android.hardware.camera2.CameraDevice$StateCallback", readonly []> | null = null;
  #deviceCb: jni.Instance<"android.hardware.camera2.CameraDevice$StateCallback"> | null = null;
  #sessionExt: jni.Extension<"android.hardware.camera2.CameraCaptureSession$StateCallback", readonly []> | null = null;
  #sessionCb: jni.Instance<"android.hardware.camera2.CameraCaptureSession$StateCallback"> | null = null;
  #capExt: jni.Extension<"android.hardware.camera2.CameraCaptureSession$CaptureCallback", readonly []> | null = null;
  #capCb: jni.Instance<"android.hardware.camera2.CameraCaptureSession$CaptureCallback"> | null = null;

  constructor(
    cm: CameraManager,
    cameraId: string,
    jpegSize: Dim,
    frameSize: Dim,
    thread: HandlerThread,
    handler: Handler,
    pump: LapisCamera,
    opening: { resolve(): void; reject(err: PlatformError): void },
  ) {
    this.#cm = cm;
    this.#cameraId = cameraId;
    this.#jpegSize = jpegSize;
    this.#frameSize = frameSize;
    this.#thread = thread;
    this.#handler = handler;
    this.#pump = pump;
    this.#opening = opening;
  }

  scannerHandle(): CameraScannerHandle {
    return {
      pump: this.#pump,
      isClosed: () => this.#ended,
      isScanning: () => this.#scanning,
      setScanning: active => {
        this.#scanning = active;
        this.#updateRepeating();
      },
    };
  }

  setResumed(on: boolean): void {
    if (this.#ended || this.#resumed === on) return;
    this.#resumed = on;
    if (on) this.#connect();
    else this.#disconnect("the application is in the background");
  }

  #buildRequest(template: number) {
    const req = this.#device!.createCaptureRequest(template);
    using afKey = CaptureRequest.CONTROL_AF_MODE;
    using afVal = jni.box("java.lang.Integer", CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
    req.set(afKey, afVal);
    return req;
  }

  #updateRepeating(): void {
    if (this.#stream === null || this.#device === null || this.#frameSurface === null) return;
    try {
      if (this.#slot > 0 || this.#scanning) {
        using req = this.#buildRequest(CameraDevice.TEMPLATE_PREVIEW);
        req.addTarget(this.#frameSurface);
        using built = req.build();
        this.#stream.setRepeatingRequest(built, null, this.#handler);
      } else {
        this.#stream.stopRepeating();
      }
    } catch (e) {
      this.end("HARDWARE_UNAVAILABLE", e instanceof Error ? e.message : String(e));
    }
  }

  #connect(): void {
    const mine = ++this.#connection;
    const picReader = ImageReader.newInstance(this.#jpegSize.width, this.#jpegSize.height, ImageFormat.JPEG, 2);
    this.#pictures = picReader;
    this.#picListener = ImageReader_OnImageAvailableListener.implement({
      onImageAvailable: r => {
        r?.close();
        if (this.#pictures !== picReader) return;
        const jpeg = LapisCamera.acquireJpeg(picReader);
        if (jpeg !== null) this.#captured(jpeg, null, null);
      },
    }, 0).ref();
    picReader.setOnImageAvailableListener(this.#picListener, this.#handler);
    this.#frameSurface = this.#pump.openFrames(this.#frameSize.width, this.#frameSize.height, this.#handler);

    // Camera2 callbacks run on the session's HandlerThread (never UI): all void + timeout: 0.
    this.#deviceExt = jni.find("android.hardware.camera2.CameraDevice$StateCallback").extend({
      arguments: [],
      methods: {
        onOpened: {
          arguments: ["android.hardware.camera2.CameraDevice"], return: "void", timeout: 0,
          call: (self, rawCam) => {
            self.close();
            const cam = new CameraDevice(rawCam);
            if (mine !== this.#connection || this.#ended) {
              try { cam.close_(); } catch {}
              cam.close();
              return;
            }
            this.#device = cam;
            try {
              using picSurf = picReader.getSurface();
              if (picSurf === null || this.#frameSurface === null) throw new Error("missing camera surface");
              using surfaces = ArrayList.create();
              surfaces.add(picSurf);
              surfaces.add(this.#frameSurface);
              this.#sessionExt = jni.find("android.hardware.camera2.CameraCaptureSession$StateCallback").extend({
                arguments: [],
                methods: {
                  onConfigured: {
                    arguments: ["android.hardware.camera2.CameraCaptureSession"], return: "void", timeout: 0,
                    call: (sSelf, rawSess) => {
                      sSelf.close();
                      const sess = new CameraCaptureSession(rawSess);
                      if (mine !== this.#connection || this.#ended) { sess.close(); return; }
                      this.#stream = sess;
                      const cb = this.#opening;
                      this.#opening = null;
                      this.#updateRepeating();
                      cb?.resolve();
                    },
                  },
                  onConfigureFailed: {
                    arguments: ["android.hardware.camera2.CameraCaptureSession"], return: "void", timeout: 0,
                    call: (sSelf, rawSess) => {
                      sSelf.close();
                      rawSess.close();
                      if (mine === this.#connection) this.end("HARDWARE_UNAVAILABLE", "Camera2 session configure failed");
                    },
                  },
                },
              }).ref();
              this.#sessionCb = this.#sessionExt.create();
              cam.createCaptureSession(surfaces, this.#sessionCb, this.#handler);
            } catch (e) {
              this.end("HARDWARE_UNAVAILABLE", e instanceof Error ? e.message : String(e));
            }
          },
        },
        onDisconnected: {
          arguments: ["android.hardware.camera2.CameraDevice"], return: "void", timeout: 0,
          call: (self, rawCam) => {
            self.close();
            using cam = new CameraDevice(rawCam);
            try { cam.close_(); } catch {}
            if (mine === this.#connection) this.end("HARDWARE_UNAVAILABLE", "the camera was taken away");
          },
        },
        onError: {
          arguments: ["android.hardware.camera2.CameraDevice", "int"], return: "void", timeout: 0,
          call: (self, rawCam, error) => {
            self.close();
            using cam = new CameraDevice(rawCam);
            try { cam.close_(); } catch {}
            if (mine === this.#connection) this.end("HARDWARE_UNAVAILABLE", "CameraDevice error " + error);
          },
        },
      },
    }).ref();
    this.#deviceCb = this.#deviceExt.create();

    try {
      this.#cm.openCamera(this.#cameraId, this.#deviceCb, this.#handler);
    } catch (e) {
      const mapped = javaError(e);
      this.end(mapped.code === "PERMISSION_DENIED" ? "PERMISSION_DENIED" : "HARDWARE_UNAVAILABLE", mapped.message);
    }
  }

  #closeCaptureCallback(): void {
    const cb = this.#capCb, ext = this.#capExt;
    this.#capCb = null;
    this.#capExt = null;
    if (cb !== null || ext !== null) queueMicrotask(() => { cb?.close(); ext?.close(); });
  }

  /** Releases the camera device and capture surfaces. */
  #disconnect(why: string): void {
    this.#connection++;
    const cap = this.#capturing;
    this.#capturing = null;
    this.#closeCaptureCallback();

    const stream = this.#stream;
    this.#stream = null;
    stream?.close();

    // Closing the device ends its capture session.
    const dev = this.#device;
    this.#device = null;
    if (dev !== null) {
      try { dev.close_(); } catch {}
      dev.close();
    }

    const pics = this.#pictures;
    this.#pictures = null;
    if (pics !== null) {
      try { pics.close_(); } catch {}
      pics.close();
    }

    this.#pump.closeFrames();
    this.#frameSurface?.close();
    this.#frameSurface = null;

    const toClose = [this.#picListener, this.#deviceCb, this.#deviceExt, this.#sessionCb, this.#sessionExt];
    this.#picListener = null;
    this.#deviceCb = null;
    this.#deviceExt = null;
    this.#sessionCb = null;
    this.#sessionExt = null;
    queueMicrotask(() => { for (const x of toClose) x?.close(); });

    cap?.reject(new PlatformError("HARDWARE_UNAVAILABLE", why));
  }

  /** The session is over; `code`: null when the application closed it. */
  end(code: string | null, message: string): void {
    if (this.#ended) return;
    this.#ended = true;
    unregisterSession(this);
    this.#disconnect(message);
    const shown = this.#slot;
    this.#slot = -1;
    this.#pump.setSlot(0);
    if (shown > 0) releaseSlot(shown);
    const opening = this.#opening;
    this.#opening = null;
    if (opening !== null) opening.reject(toError(code ?? "INTERNAL", message));
    this.#pump.endSink(code, message);
    this.#pump.close();
    this.#cm.close();
    this.#thread.quitSafely();
    this.#handler.close();
    this.#thread.close();
  }

  #captured(jpeg: Uint8Array | null, code: string | null, message: string | null): void {
    const cb = this.#capturing;
    this.#capturing = null;
    this.#closeCaptureCallback();
    if (cb === null) return;
    if (code !== null) cb.reject(toError(code, message));
    else if (jpeg === null || jpeg.byteLength === 0) cb.reject(new PlatformError("INTERNAL", "empty JPEG capture"));
    else cb.resolve(jpeg);
  }

  /** The camera sends frames from the first look at this on. */
  get preview(): ExternalPreview {
    if (this.#ended || this.#slot < 0) throw new PlatformError("INTERNAL", "camera session is closed");
    if (this.#slot === 0) {
      this.#slot = createSlot();
      this.#pump.setSlot(this.#slot);
      this.#updateRepeating();
    }
    return new ExternalPreview(this.#slot);
  }

  async capture(): Promise<OwnedSource> {
    if (this.#ended) throw new PlatformError("INTERNAL", "camera session is closed");
    if (this.#stream === null || this.#pictures === null) {
      throw new PlatformError("HARDWARE_UNAVAILABLE", "the application is in the background");
    }
    if (this.#capturing !== null) throw new PlatformError("INTERNAL", "capture already in progress");
    const done = Promise.withResolvers<Uint8Array>();
    const pending: PendingCapture = { resolve: done.resolve, reject: done.reject };
    this.#capturing = pending;
    try {
      using req = this.#buildRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
      using picSurf = this.#pictures.getSurface();
      if (picSurf === null) throw new Error("missing picture surface");
      req.addTarget(picSurf);
      using orientKey = CaptureRequest.JPEG_ORIENTATION;
      using orientVal = jni.box("java.lang.Integer", this.#pump.turn());
      req.set(orientKey, orientVal);
      using built = req.build();
      this.#capExt = jni.find("android.hardware.camera2.CameraCaptureSession$CaptureCallback").extend({
        arguments: [],
        methods: {
          onCaptureFailed: {
            arguments: ["android.hardware.camera2.CameraCaptureSession", "android.hardware.camera2.CaptureRequest", "android.hardware.camera2.CaptureFailure"],
            return: "void", timeout: 0,
            call: (self, from, r, rawFailure) => {
              self.close();
              from.close();
              r.close();
              using failure = new CaptureFailure(rawFailure);
              if (this.#capturing === pending) {
                this.#captured(null, "INTERNAL", `the camera could not take the picture (${failure.getReason()})`);
              }
            },
          },
        },
      }).ref();
      this.#capCb = this.#capExt.create();
      this.#stream.capture(built, this.#capCb, this.#handler);
    } catch (e) {
      this.#captured(null, "INTERNAL", e instanceof Error ? e.message : String(e));
    }
    return new JpegSource(await done.promise);
  }

  async close(): Promise<void> {
    this.end(null, "camera session closed");
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

function cameraPermState(): "prompt" | "granted" | "denied" {
  if (hasPermission(CAMERA_PERM)) return "granted";
  return permissionAsked(CAMERA_PERM) ? "denied" : "prompt";
}

export const permission: typeof Contract.permission = {
  async get() { return cameraPermState(); },
  async request() {
    if (cameraPermState() !== "granted") {
      await requestPermissions([CAMERA_PERM], "request camera permission");
    }
    return cameraPermState();
  },
};

export const open: typeof Contract.open = async (options = {}) => {
  await ensurePermissions([CAMERA_PERM], "open the camera");
  if (!installFrames()) throw new PlatformError("INTERNAL", "the camera's natives are missing");
  const rawCm = systemService(CAMERA_SERVICE);
  if (rawCm === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "no camera device available");
  let cm: CameraManager;
  try { cm = new CameraManager(rawCm.as("android.hardware.camera2.CameraManager")); }
  catch (e) { rawCm.close(); throw javaError(e); }
  let cameraId: string | null;
  let jpegSize: Dim;
  let frameSize: Dim;
  let sensorOrientation = 0;
  let front = false;
  try {
    cameraId = pickCameraId(cm, options.facing ?? "environment");
    if (cameraId === null) {
      cm.close();
      throw new PlatformError("HARDWARE_UNAVAILABLE", "no camera device available");
    }
    using cc = cm.getCameraCharacteristics(cameraId);
    jpegSize = largest(cc, ImageFormat.JPEG, Number.MAX_SAFE_INTEGER);
    frameSize = largest(cc, ImageFormat.YUV_420_888, FRAME_LIMIT);
    using orientKey = CameraCharacteristics.SENSOR_ORIENTATION;
    using rawOrient = cc.get(orientKey);
    sensorOrientation = rawOrient === null ? 0 : rawOrient.as("int");
    using lensKey = CameraCharacteristics.LENS_FACING;
    using rawLens = cc.get(lensKey);
    front = rawLens !== null && rawLens.as("int") === CameraMetadata.LENS_FACING_FRONT;
  } catch (e) {
    cm.close();
    if (e instanceof PlatformError) throw e;
    throw new PlatformError("HARDWARE_UNAVAILABLE", e instanceof Error ? e.message : String(e));
  }

  let display: Display | null = null;
  {
    using rawDm = systemService(DISPLAY_SERVICE);
    if (rawDm !== null) {
      using dm = new DisplayManager(rawDm.as("android.hardware.display.DisplayManager"));
      display = dm.getDisplay(Display.DEFAULT_DISPLAY);
    }
  }
  const pump = LapisCamera.create(sensorOrientation, front, display);
  display?.close();

  const thread = HandlerThread.create("LapisCamera-" + nextSessionId++);
  thread.setDaemon(true);
  thread.start();
  using looper = await thread.getLooper();
  if (looper === null) {
    thread.quitSafely();
    thread.close();
    pump.close();
    cm.close();
    throw new PlatformError("HARDWARE_UNAVAILABLE", "failed to start camera thread");
  }
  const handler = Handler.create(looper);

  const ready = Promise.withResolvers<void>();
  const session = new AndroidCameraSession(cm, cameraId, jpegSize, frameSize, thread, handler, pump, {
    resolve: ready.resolve,
    reject: ready.reject,
  });
  registerSession(session);
  let resumedNow = false;
  {
    using rawAct = activity();
    if (rawAct !== null && !new Activity(rawAct).isFinishing()) {
      resumedNow = isLapisActivity(rawAct) ? lapisActivityResumed.get(rawAct.as("lith.lapis.LapisActivity")) : true;
    }
  }
  session.setResumed(resumedNow);
  await ready.promise;
  return session;
};
