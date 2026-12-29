package lith.lapis;

import android.os.Handler;
import android.os.HandlerThread;
import android.os.Process;
import android.os.SystemClock;
import java.nio.ByteBuffer;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Finds QR codes in the frames of a {@link LapisCamera} session, for {@code @lapisui/camera/scanner}. The reader has a background thread
 * of its own and at most one frame: frames that come while it works, or too soon after the last one, are dropped, so the preview does
 * not wait for it. It works only while somebody waits for a code. Neither pictures nor texts are stored or logged.
 *
 * <p>Only applications that use the scanner carry this class (firmware.json, {@code optional}). {@link #read} is a native of
 * {@code lith:native:barcode} (crates/lith-barcode), which limits its time.
 */
public final class LapisScanner implements LapisCamera.FrameSink {
    /** Time between the beginnings of two readings: each frame gets a third of the ways to look, so all of them take half a second. */
    private static final long INTERVAL_MS = 160;

    private static final ConcurrentHashMap<Integer, LapisScanner> scanners = new ConcurrentHashMap<>();

    public interface Callback {
        /** A text; or an error; or neither: the session was closed, or the scan. */
        void onResult(String text, String errorCode, String errorMessage);
    }

    private static native String read(ByteBuffer luma, int width, int height, int stride, int turn);

    private final int sessionId;
    private final Callback callback;
    private final HandlerThread thread = new HandlerThread("LapisScanner", Process.THREAD_PRIORITY_BACKGROUND);
    private final Handler handler;
    /** The reader's own copy: the camera needs its buffers back. */
    private ByteBuffer copy;
    private int turn;
    private long last;
    private volatile boolean busy, done;

    private LapisScanner(int sessionId, Callback callback) {
        this.sessionId = sessionId;
        this.callback = callback;
        thread.setDaemon(true);
        thread.start();
        handler = new Handler(thread.getLooper());
    }

    /** Looks for one code. The callback gets exactly one result; nothing runs after it. A session has one scan at a time. */
    public static void scan(int sessionId, Callback callback) {
        LapisScanner s = new LapisScanner(sessionId, callback);
        if (scanners.putIfAbsent(sessionId, s) != null) {
            s.finish(null, "INTERNAL", "a scan is already running");
            return;
        }
        LapisCamera.setSink(sessionId, s);
    }

    public static void stop(int sessionId) {
        LapisScanner s = scanners.remove(sessionId);
        if (s == null) return;
        LapisCamera.removeSink(sessionId, s);
        s.finish(null, null, null);
    }

    private synchronized void finish(String text, String code, String message) {
        if (done) return;
        done = true;
        thread.quitSafely();
        callback.onResult(text, code, message);
    }

    @Override
    public void ended(String code, String message) {
        scanners.remove(sessionId, this);
        finish(null, code, code == null ? null : message);
    }

    @Override
    public void frame(ByteBuffer luma, int width, int height, int stride) {
        long now = SystemClock.elapsedRealtime();
        if (done || busy || now - last < INTERVAL_MS) return;
        busy = true;
        last = now;
        if (copy == null || copy.capacity() < luma.remaining()) copy = ByteBuffer.allocateDirect(luma.remaining());
        copy.clear();
        copy.put(luma);
        handler.post(() -> {
            String text = done ? null : read(copy, width, height, stride, turn++);
            if (text != null && scanners.remove(sessionId, this)) {
                LapisCamera.removeSink(sessionId, this);
                finish(text, null, null);
            }
            busy = false;
        });
    }
}
