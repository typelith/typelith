package lith.lapis;

import android.app.Activity;
import android.app.Application;
import android.content.Context;
import android.graphics.ImageFormat;
import android.hardware.DataSpace;
import android.media.Image;
import android.media.ImageReader;
import android.media.MediaFormat;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.view.Surface;

/** Per-frame video picture sink: drains ImageReader buffers into LapisFrames without crossing into TypeScript. */
public final class LapisVideo {
    public interface FailCallback { void onFailure(String message); }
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

    private final FailCallback onFail;
    private int slot, turns, standard, range, width, height;
    private volatile int transfer;
    private ImageReader reader, retiring;
    private Surface surface;
    private final Handler drain, paint;
    private Image pending;
    private boolean scheduled, drawing, closed, probing;
    private volatile boolean received, shown;
    private volatile String failure;

    public LapisVideo(FailCallback onFail) {
        this.onFail = onFail;
        this.slot = LapisFrames.createSlot();
        this.drain = worker("LapisVideo-reader");
        this.paint = worker("LapisVideo-rgba");
    }

    private static Handler worker(String name) {
        HandlerThread thread = new HandlerThread(name);
        thread.start();
        return new Handler(thread.getLooper());
    }

    public int slot() { return slot; }
    public boolean receivedFrame() { return received; }
    public boolean shownFrame() { return shown; }
    public int transfer() { return transfer; }
    public int width() { return width; }
    public int height() { return height; }
    public String failure() { return failure; }

    /** Updates metadata and ensures an ImageReader of {@code format} is attached to {@code mp}. Returns true when an older surface was replaced. */
    public synchronized boolean bind(MediaPlayer mp, int format, int turns, int standard, int range, int width, int height, int transfer, boolean probing) {
        this.probing = probing;
        this.turns = turns;
        this.standard = standard;
        this.range = range;
        if (width != 0) this.width = width;
        if (height != 0) this.height = height;
        if (transfer == MediaFormat.COLOR_TRANSFER_ST2084 || this.transfer == 0) this.transfer = transfer;
        if (closed) return false;
        if (failure != null) {
            if (!probing) notifyFailure();
            return false;
        }
        boolean replaced = false;
        if (reader == null || reader.getImageFormat() != format) {
            // MediaPlayer overrides the default dimensions with the coded size.
            ImageReader next = ImageReader.newInstance(1920, 1088, format, 4);
            try {
                next.setOnImageAvailableListener(this::acquire, drain);
                mp.setSurface(next.getSurface());
            } catch (RuntimeException ex) { next.close(); throw ex; }
            replaced = reader != null;
            if (reader != null) {
                if (pending != null) { pending.close(); pending = null; }
                received = false;
                surface.release();
                if (drawing) retiring = reader;
                else reader.close();
            }
            reader = next;
            surface = reader.getSurface();
        } else if (!probing && pending != null && !scheduled) {
            scheduled = true;
            paint.post(this::draw);
        }
        return replaced;
    }

    /** Ends a deferred network metadata probe without changing the surface. */
    public synchronized void finishProbe() {
        probing = false;
        if (closed) return;
        if (failure != null) notifyFailure();
        else if (pending != null && !scheduled) {
            scheduled = true;
            paint.post(this::draw);
        }
    }

    public synchronized void reattach(MediaPlayer mp) {
        received = false;
        if (!closed && surface != null) mp.setSurface(surface);
    }

    /** Signals a failure from the decoder or frame path; notifies TypeScript after pending paint work completes. */
    public synchronized void fail(String message) {
        if (closed || failure != null) return;
        failure = message;
        // Even a decoder error can arrive before the network probe identifies HLG.
        if (!probing) notifyFailure();
    }

    private void notifyFailure() {
        String message = failure;
        paint.post(() -> {
            if (!closed && onFail != null) onFail.onFailure(message);
        });
    }

    // Drain even when hidden or busy converting. One in draw, one pending, two free for acquireLatestImage.
    private synchronized void acquire(ImageReader from) {
        if (closed || failure != null || from != reader) return;
        try {
            Image image = from.acquireLatestImage();
            if (image == null) return;
            if (pending != null) pending.close();
            pending = image;
            if (width == 0) width = image.getWidth();
            if (height == 0) height = image.getHeight();
            if (Build.VERSION.SDK_INT >= 33) {
                int trc = DataSpace.getTransfer(image.getDataSpace());
                if (trc == DataSpace.TRANSFER_ST2084 || trc == DataSpace.TRANSFER_HLG) {
                    width = image.getWidth();
                    height = image.getHeight();
                    transfer = trc == DataSpace.TRANSFER_ST2084 ? MediaFormat.COLOR_TRANSFER_ST2084 : MediaFormat.COLOR_TRANSFER_HLG;
                    if (trc == DataSpace.TRANSFER_ST2084) { fail("PQ video"); return; }
                }
            }
            int format = image.getFormat();
            if (format != ImageFormat.YUV_420_888 && !(Build.VERSION.SDK_INT >= 31 && format == ImageFormat.YCBCR_P010)) {
                fail("unsupported video format");
                return;
            }
            received = true;
            if (!probing && !scheduled) {
                scheduled = true;
                paint.post(this::draw);
            }
        } catch (RuntimeException ex) { fail("ImageReader: " + ex.getClass().getSimpleName()); }
    }

    private void draw() {
        Image image;
        boolean hlg;
        synchronized (this) {
            if (closed || failure != null || probing || pending == null) { scheduled = false; return; }
            if (!LapisFrames.visible(slot)) {
                // Keep the last image even if playback paused or sought before the node appeared.
                paint.postDelayed(this::draw, 100);
                return;
            }
            image = pending;
            hlg = transfer == MediaFormat.COLOR_TRANSFER_HLG;
            pending = null;
            scheduled = false;
            drawing = true;
        }
        try (Image frame = image) {
            int matrix = standard == MediaFormat.COLOR_STANDARD_BT2020 ? 2020 :
                    (standard == 0 ? frame.getCropRect().height() > 576 : standard == MediaFormat.COLOR_STANDARD_BT709) ? 709 : 601;
            boolean full = range == MediaFormat.COLOR_RANGE_FULL;
            if (Build.VERSION.SDK_INT >= 33) {
                int ds = frame.getDataSpace(), s = DataSpace.getStandard(ds), r = DataSpace.getRange(ds);
                if (s != 0) matrix = s == DataSpace.STANDARD_BT2020 ? 2020 : s == DataSpace.STANDARD_BT709 ? 709 : 601;
                if (r != 0 && (range == 0 || !hlg)) full = r == DataSpace.RANGE_FULL;
            }
            if (hlg) matrix = 2020;
            if (LapisFrames.show(slot, frame, turns, false, matrix, full)) shown = true;
            else fail("unsupported video planes");
        } catch (RuntimeException ex) { fail("video frame: " + ex.getClass().getSimpleName()); }
        finally {
            synchronized (this) {
                drawing = false;
                if (retiring != null) { retiring.close(); retiring = null; }
                if (closed && reader != null) { reader.close(); reader = null; }
            }
        }
    }

    public synchronized void stop() {
        if (closed) return;
        closed = true;
        if (pending != null) { pending.close(); pending = null; }
        if (surface != null) { surface.release(); surface = null; }
        drain.getLooper().quit();
        paint.getLooper().quit();
        if (!drawing) {
            if (retiring != null) { retiring.close(); retiring = null; }
            if (reader != null) { reader.close(); reader = null; } // never invalidate a borrowed direct buffer
        }
    }

    public synchronized void close() {
        stop();
        if (slot != 0) { LapisFrames.releaseSlot(slot); slot = 0; }
    }
}
