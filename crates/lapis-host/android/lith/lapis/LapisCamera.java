package lith.lapis;

import android.app.Activity;
import android.app.Application;
import android.content.Context;
import android.graphics.ImageFormat;
import android.media.Image;
import android.media.ImageReader;
import android.os.Bundle;
import android.os.Handler;
import android.view.Display;
import android.view.Surface;
import java.nio.ByteBuffer;

/**
 * Per-frame Camera2 YUV sink for {@code @lapisui/camera}: delivers ImageReader frames to {@link LapisFrames}
 * and an optional {@link FrameSink} on the camera thread without crossing into TypeScript.
 */
public final class LapisCamera {
    /** Gets the frames of a session, on its thread. */
    public interface FrameSink {
        /** The luma plane; valid only during the call. */
        void frame(ByteBuffer luma, int width, int height, int stride);
        /** No frame comes any more. {@code code}: null when the application closed the session. */
        void ended(String code, String message);
    }

    /** Forwards LapisActivity resume(1)/pause(0)/finish(-1) without a reflect.Proxy hitting hidden default methods on API 35. */
    public interface LifecycleCallback { void onState(int state); }

    public static Application.ActivityLifecycleCallbacks watchLifecycle(Context ctx, LifecycleCallback cb) {
        Application.ActivityLifecycleCallbacks w = new Application.ActivityLifecycleCallbacks() {
            @Override public void onActivityResumed(Activity a) { if (a instanceof LapisActivity) cb.onState(1); }
            @Override public void onActivityPaused(Activity a) { if (a instanceof LapisActivity) cb.onState(0); }
            @Override public void onActivityDestroyed(Activity a) { if (a instanceof LapisActivity && a.isFinishing()) cb.onState(-1); }
            @Override public void onActivityCreated(Activity a, Bundle b) {}
            @Override public void onActivityStarted(Activity a) {}
            @Override public void onActivityStopped(Activity a) {}
            @Override public void onActivitySaveInstanceState(Activity a, Bundle b) {}
        };
        ((Application) ctx.getApplicationContext()).registerActivityLifecycleCallbacks(w);
        return w;
    }

    public static void unwatchLifecycle(Context ctx, Application.ActivityLifecycleCallbacks w) {
        if (w != null) ((Application) ctx.getApplicationContext()).unregisterActivityLifecycleCallbacks(w);
    }

    public static int activityState() {
        LapisActivity a = LapisNative.activity;
        if (a == null || a.isFinishing()) return -1;
        return a.resumed ? 1 : 0;
    }

    private final int sensorOrientation;
    private final boolean front;
    private final Display display;
    private ImageReader frames;
    private int slot;
    private FrameSink sink;

    public LapisCamera(int sensorOrientation, boolean front, Display display) {
        this.sensorOrientation = sensorOrientation;
        this.front = front;
        this.display = display;
    }

    /** Clockwise turn, for a picture taken now, the way the device is held now. */
    public int turn() {
        int turned = display == null ? 0 : display.getRotation() * 90;
        return (sensorOrientation + (front ? turned : 360 - turned)) % 360;
    }

    public synchronized Surface openFrames(int width, int height, Handler handler) {
        closeFrames();
        frames = ImageReader.newInstance(width, height, ImageFormat.YUV_420_888, 2);
        frames.setOnImageAvailableListener(this::onFrame, handler);
        return frames.getSurface();
    }

    public synchronized void closeFrames() {
        if (frames != null) { frames.close(); frames = null; }
    }

    public synchronized void setSlot(int slot) { this.slot = slot; }
    public synchronized void setSink(FrameSink sink) { this.sink = sink; }
    public synchronized boolean removeSink(FrameSink sink) {
        if (this.sink != sink) return false;
        this.sink = null;
        return true;
    }
    public synchronized void endSink(String code, String message) {
        FrameSink s = sink;
        sink = null;
        if (s != null) s.ended(code, message);
    }

    private void onFrame(ImageReader from) {
        if (from != frames) return;
        try (Image image = from.acquireLatestImage()) {
            if (image == null) return;
            int shown;
            FrameSink s;
            synchronized (this) { shown = slot; s = sink; }
            if (shown > 0 && LapisFrames.visible(shown)) LapisFrames.show(shown, image, turn() / 90, front, 601, true);
            if (s != null) {
                Image.Plane y = image.getPlanes()[0];
                s.frame(y.getBuffer(), image.getWidth(), image.getHeight(), y.getRowStride());
            }
        }
    }

    /** Reads one still JPEG frame from {@code reader} without double-copying across JNI. */
    public static byte[] acquireJpeg(ImageReader reader) {
        try (Image image = reader.acquireLatestImage()) {
            if (image == null) return null;
            ByteBuffer data = image.getPlanes()[0].getBuffer();
            byte[] jpeg = new byte[data.remaining()];
            data.get(jpeg);
            return jpeg;
        }
    }
}
