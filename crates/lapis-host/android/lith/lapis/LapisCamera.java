package lith.lapis;

import android.app.Activity;
import android.app.Application;
import android.content.Context;
import android.graphics.ImageFormat;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureFailure;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.hardware.display.DisplayManager;
import android.media.Image;
import android.media.ImageReader;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Size;
import android.view.Display;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The Camera2 camera of {@code @lapisui/camera}, without CameraX: JPEG pictures, and frames for a preview and a
 * scanner. A session has a thread of its own, on which everything about it happens. Its camera runs only while the Activity is
 * resumed: it is released when the application goes to the background or the screen is locked, and opened again when the user is
 * back. Nothing here stores or logs a picture.
 *
 * <p>Only applications that use {@code @lapisui/camera} carry this class (firmware.json, {@code optional}). The natives are those of
 * {@code lith:native:camera} (crates/lapis-camera).
 */
public final class LapisCamera {
    private LapisCamera() {}

    public interface OpenCallback {
        void onResult(int sessionId, String errorCode, String errorMessage);
    }

    public interface CaptureCallback {
        void onResult(byte[] jpeg, String errorCode, String errorMessage);
    }

    /** Gets the frames of a session, on its thread. */
    interface FrameSink {
        /** The luma plane; valid only during the call. */
        void frame(ByteBuffer luma, int width, int height, int stride);

        /** No frame comes any more. {@code code}: null when the application closed the session. */
        void ended(String code, String message);
    }

    /** The largest frames for the preview and the scanner */
    private static final int FRAME_WIDTH = 1280, FRAME_HEIGHT = 720;

    private static final AtomicInteger nextId = new AtomicInteger(1);
    private static final ConcurrentHashMap<Integer, Session> sessions = new ConcurrentHashMap<>();
    private static boolean watching;

    private static final class Session {
        final int id = nextId.getAndIncrement();
        final CameraManager manager;
        final String cameraId;
        final Size jpegSize, frameSize;
        /** Clockwise turn that makes the sensor's picture upright on a display in its natural rotation; {@code front}: mirrored. */
        final int sensorOrientation;
        final boolean front;
        final Display display;
        final Handler handler;
        /** For the caller, who does not wait for the thread; 0: no preview. */
        int slot;

        // The rest belongs to the thread.
        OpenCallback opening;
        CaptureCallback capturing;
        FrameSink sink;
        boolean resumed, ended;
        /** Counts connections: an answer to an older one is ignored. */
        int connection;
        CameraDevice device;
        CameraCaptureSession stream;
        ImageReader pictures, frames;

        Session(Context ctx, CameraManager manager, String cameraId, OpenCallback opening) throws CameraAccessException {
            CameraCharacteristics cc = manager.getCameraCharacteristics(cameraId);
            Integer orientation = cc.get(CameraCharacteristics.SENSOR_ORIENTATION), lens = cc.get(CameraCharacteristics.LENS_FACING);
            this.manager = manager;
            this.cameraId = cameraId;
            this.opening = opening;
            jpegSize = largest(cc, ImageFormat.JPEG, Long.MAX_VALUE);
            frameSize = largest(cc, ImageFormat.YUV_420_888, FRAME_WIDTH * FRAME_HEIGHT);
            sensorOrientation = orientation == null ? 0 : orientation;
            front = lens != null && lens == CameraCharacteristics.LENS_FACING_FRONT;
            display = ((DisplayManager) ctx.getSystemService(Context.DISPLAY_SERVICE)).getDisplay(Display.DEFAULT_DISPLAY);
            HandlerThread thread = new HandlerThread("LapisCamera-" + id);
            thread.setDaemon(true);
            thread.start();
            handler = new Handler(thread.getLooper());
        }

        /** Clockwise, for a picture taken now, the way the device is held now. */
        int turn() {
            int turned = display == null ? 0 : display.getRotation() * 90;
            return (sensorOrientation + (front ? turned : 360 - turned)) % 360;
        }

        void setResumed(boolean on) {
            if (ended || resumed == on) return;
            resumed = on;
            if (on) connect();
            else disconnect("the application is in the background");
        }

        @SuppressWarnings({"MissingPermission", "deprecation"})
        void connect() {
            final int mine = ++connection;
            pictures = ImageReader.newInstance(jpegSize.getWidth(), jpegSize.getHeight(), ImageFormat.JPEG, 2);
            pictures.setOnImageAvailableListener(this::picture, handler);
            frames = ImageReader.newInstance(frameSize.getWidth(), frameSize.getHeight(), ImageFormat.YUV_420_888, 2);
            frames.setOnImageAvailableListener(this::frame, handler);
            try {
                manager.openCamera(cameraId, new CameraDevice.StateCallback() {
                    @Override
                    public void onOpened(CameraDevice camera) {
                        if (mine != connection) {
                            camera.close();
                            return;
                        }
                        device = camera;
                        try {
                            camera.createCaptureSession(Arrays.asList(pictures.getSurface(), frames.getSurface()), new CameraCaptureSession.StateCallback() {
                                @Override
                                public void onConfigured(CameraCaptureSession configured) {
                                    if (mine != connection) return;
                                    stream = configured;
                                    OpenCallback cb = opening;
                                    opening = null;
                                    run();
                                    if (cb != null) cb.onResult(id, null, null);
                                }

                                @Override
                                public void onConfigureFailed(CameraCaptureSession failed) {
                                    if (mine == connection) end("HARDWARE_UNAVAILABLE", "Camera2 session configure failed");
                                }
                            }, handler);
                        } catch (Exception e) {
                            end("HARDWARE_UNAVAILABLE", e.toString());
                        }
                    }

                    @Override
                    public void onDisconnected(CameraDevice camera) {
                        camera.close();
                        if (mine == connection) end("HARDWARE_UNAVAILABLE", "the camera was taken away");
                    }

                    @Override
                    public void onError(CameraDevice camera, int error) {
                        camera.close();
                        if (mine == connection) end("HARDWARE_UNAVAILABLE", "CameraDevice error " + error);
                    }
                }, handler);
            } catch (SecurityException e) {
                end("PERMISSION_DENIED", e.toString());
            } catch (Exception e) {
                end("HARDWARE_UNAVAILABLE", e.toString());
            }
        }

        /** Releases the camera. */
        void disconnect(String why) {
            connection++;
            CaptureCallback cb = capturing;
            capturing = null;
            stream = null;
            // Closing the device ends its capture session.
            if (device != null) device.close();
            device = null;
            if (pictures != null) pictures.close();
            if (frames != null) frames.close();
            pictures = frames = null;
            if (cb != null) cb.onResult(null, "HARDWARE_UNAVAILABLE", why);
        }

        /** The session is over; {@code code}: null when the application closed it. */
        void end(String code, String message) {
            if (ended) return;
            ended = true;
            sessions.remove(id);
            disconnect(message);
            int shown;
            synchronized (this) {
                shown = slot;
                slot = -1;
            }
            if (shown > 0) LapisFrames.releaseSlot(shown);
            OpenCallback cb = opening;
            opening = null;
            if (cb != null) cb.onResult(-1, code == null ? "INTERNAL" : code, message);
            FrameSink s = sink;
            sink = null;
            if (s != null) s.ended(code, message);
            handler.getLooper().quitSafely();
        }

        CaptureRequest.Builder request(int template) throws CameraAccessException {
            CaptureRequest.Builder r = device.createCaptureRequest(template);
            r.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
            return r;
        }

        /** Frames come while something uses them. */
        void run() {
            if (stream == null) return;
            boolean used;
            synchronized (this) {
                used = slot > 0 || sink != null;
            }
            try {
                if (used) {
                    CaptureRequest.Builder r = request(CameraDevice.TEMPLATE_PREVIEW);
                    r.addTarget(frames.getSurface());
                    stream.setRepeatingRequest(r.build(), null, handler);
                } else {
                    stream.stopRepeating();
                }
            } catch (Exception e) {
                end("HARDWARE_UNAVAILABLE", e.toString());
            }
        }

        void frame(ImageReader from) {
            if (from != frames) return;
            try (Image image = from.acquireLatestImage()) {
                if (image == null) return;
                int shown;
                synchronized (this) {
                    shown = slot;
                }
                if (shown > 0 && LapisFrames.visible(shown)) LapisFrames.show(shown, image, turn() / 90, front, 601, true);
                if (sink != null) {
                    Image.Plane y = image.getPlanes()[0];
                    sink.frame(y.getBuffer(), image.getWidth(), image.getHeight(), y.getRowStride());
                }
            }
        }

        void picture(ImageReader from) {
            if (from != pictures) return;
            try (Image image = from.acquireLatestImage()) {
                if (image == null) return;
                ByteBuffer data = image.getPlanes()[0].getBuffer();
                byte[] jpeg = new byte[data.remaining()];
                data.get(jpeg);
                captured(jpeg, null, null);
            }
        }

        void captured(byte[] jpeg, String code, String message) {
            CaptureCallback cb = capturing;
            capturing = null;
            if (cb != null) cb.onResult(jpeg, code, message);
        }

        void capture(CaptureCallback cb) {
            if (ended) {
                cb.onResult(null, "INTERNAL", "camera session is closed");
                return;
            }
            if (stream == null) {
                cb.onResult(null, "HARDWARE_UNAVAILABLE", "the application is in the background");
                return;
            }
            if (capturing != null) {
                cb.onResult(null, "INTERNAL", "capture already in progress");
                return;
            }
            capturing = cb;
            try {
                CaptureRequest.Builder r = request(CameraDevice.TEMPLATE_STILL_CAPTURE);
                r.addTarget(pictures.getSurface());
                r.set(CaptureRequest.JPEG_ORIENTATION, turn());
                stream.capture(r.build(), new CameraCaptureSession.CaptureCallback() {
                    @Override
                    public void onCaptureFailed(CameraCaptureSession from, CaptureRequest request, CaptureFailure failure) {
                        if (capturing == cb) captured(null, "INTERNAL", "the camera could not take the picture (" + failure.getReason() + ")");
                    }
                }, handler);
            } catch (Exception e) {
                captured(null, "INTERNAL", e.toString());
            }
        }
    }

    private static String pickCameraId(CameraManager cm, String facing) throws CameraAccessException {
        String[] ids = cm.getCameraIdList();
        int wanted = "user".equals(facing) ? CameraCharacteristics.LENS_FACING_FRONT : CameraCharacteristics.LENS_FACING_BACK;
        for (String id : ids) {
            Integer lens = cm.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING);
            if (lens != null && lens == wanted) return id;
        }
        return ids.length == 0 ? null : ids[0];
    }

    /** The camera's largest size with at most {@code limit} pixels. */
    private static Size largest(CameraCharacteristics cc, int format, long limit) {
        StreamConfigurationMap map = cc.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
        Size[] sizes = map == null ? null : map.getOutputSizes(format);
        Size best = null;
        for (Size s : sizes == null ? new Size[0] : sizes) {
            long area = (long) s.getWidth() * s.getHeight();
            if (area <= limit && (best == null || area > (long) best.getWidth() * best.getHeight())) best = s;
        }
        return best == null ? new Size(640, 480) : best;
    }

    /** Follows the one Activity of the application. */
    private static synchronized void watch(Application app) {
        if (watching) return;
        watching = true;
        app.registerActivityLifecycleCallbacks(new Application.ActivityLifecycleCallbacks() {
            private void all(Activity a, java.util.function.Consumer<Session> f) {
                if (a instanceof LapisActivity) for (Session s : sessions.values()) s.handler.post(() -> f.accept(s));
            }

            @Override
            public void onActivityResumed(Activity a) {
                all(a, s -> s.setResumed(true));
            }

            @Override
            public void onActivityPaused(Activity a) {
                all(a, s -> s.setResumed(false));
            }

            @Override
            public void onActivityDestroyed(Activity a) {
                if (a.isFinishing()) all(a, s -> s.end(null, "the window is closed"));
            }

            @Override
            public void onActivityCreated(Activity a, Bundle state) {}

            @Override
            public void onActivityStarted(Activity a) {}

            @Override
            public void onActivityStopped(Activity a) {}

            @Override
            public void onActivitySaveInstanceState(Activity a, Bundle state) {}
        });
    }

    /** Answers once: with the session when its camera runs, which waits for the Activity to be resumed, or with an error. */
    public static void open(Context ctx, String facing, OpenCallback cb) {
        CameraManager cm = (CameraManager) ctx.getSystemService(Context.CAMERA_SERVICE);
        final Session session;
        try {
            String cameraId = cm == null ? null : pickCameraId(cm, facing);
            if (cameraId == null) {
                cb.onResult(-1, "HARDWARE_UNAVAILABLE", "no camera device available");
                return;
            }
            session = new Session(ctx, cm, cameraId, cb);
        } catch (Exception e) {
            cb.onResult(-1, "HARDWARE_UNAVAILABLE", e.toString());
            return;
        }
        watch((Application) ctx.getApplicationContext());
        // On the main thread, so between two changes of the Activity's state
        new Handler(ctx.getMainLooper()).post(() -> {
            LapisActivity a = LapisNative.activity;
            boolean resumed = a != null && a.resumed;
            sessions.put(session.id, session);
            session.handler.post(() -> session.setResumed(resumed));
        });
    }

    public static void capture(int sessionId, CaptureCallback cb) {
        Session s = sessions.get(sessionId);
        if (s == null || !s.handler.post(() -> s.capture(cb))) cb.onResult(null, "INTERNAL", "camera session is closed");
    }

    /** Shows the frames in an external slot of the interface, the same one each time; 0 when the session is over. */
    public static int preview(int sessionId) {
        Session s = sessions.get(sessionId);
        if (s == null) return 0;
        synchronized (s) {
            if (s.slot < 0) return 0;
            if (s.slot > 0) return s.slot;
            s.slot = LapisFrames.createSlot();
        }
        s.handler.post(s::run);
        return s.slot;
    }

    static void setSink(int sessionId, FrameSink sink) {
        Session s = sessions.get(sessionId);
        boolean posted = s != null && s.handler.post(() -> {
            if (s.ended) {
                sink.ended("INTERNAL", "camera session is closed");
                return;
            }
            s.sink = sink;
            s.run();
        });
        if (!posted) sink.ended("INTERNAL", "camera session is closed");
    }

    /** Unless another one has taken its place */
    static void removeSink(int sessionId, FrameSink sink) {
        Session s = sessions.get(sessionId);
        if (s != null) s.handler.post(() -> {
            if (s.ended || s.sink != sink) return;
            s.sink = null;
            s.run();
        });
    }

    public static void close(int sessionId) {
        Session s = sessions.get(sessionId);
        if (s != null) s.handler.postAtFrontOfQueue(() -> s.end(null, "camera session closed"));
    }
}
