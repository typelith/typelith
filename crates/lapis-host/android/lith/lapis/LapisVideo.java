package lith.lapis;

import android.app.Activity;
import android.app.Application;
import android.graphics.ImageFormat;
import android.hardware.DataSpace;
import android.media.Image;
import android.media.ImageReader;
import android.media.MediaCodecInfo.CodecProfileLevel;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.view.Surface;
import java.io.File;
import java.io.IOException;
import java.util.Map;

/** Optional picture output of the same framework player that handles audio. */
public final class LapisVideo implements LapisAudio.Output, Application.ActivityLifecycleCallbacks {
    private final boolean muted;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Application app = (Application) LapisContext.application();
    private LapisAudio.PlayerEntry entry;
    private MediaFormat initial;
    private SizeCallback size;
    private int displayWidth, displayHeight;
    private int slot, turns, standard, range, width, height;
    private volatile int transfer;
    private float rate = 1, applied = 1;
    private ImageReader reader;
    private Surface surface;
    private Handler drain, paint;
    private Image pending;
    private boolean scheduled, drawing, closed;
    private volatile boolean foreground, received, shown;
    private volatile String failure;

    private LapisVideo(boolean muted) { this.muted = muted; }

    private static boolean swept;

    public static synchronized String temporary() throws IOException {
        File dir = LapisContext.application().getCacheDir();
        if (!swept) { // no player outlives its process: what a killed one left goes now
            swept = true;
            File[] old = dir.listFiles((d, name) -> name.startsWith("video-") && name.endsWith(".tmp"));
            if (old != null) for (File f : old) f.delete();
        }
        return File.createTempFile("video-", ".tmp", dir).getPath();
    }

    public static void open(String url, Map<String, String> headers, boolean muted, LapisAudio.OpenCallback cb) {
        LapisAudio.open(LapisContext.application(), url, headers, new LapisVideo(muted), cb);
    }

    public static int[] texture(int id) {
        LapisAudio.PlayerEntry e = LapisAudio.player(id);
        if (e == null) return null;
        synchronized (e) {
            if (e.closed || !(e.output instanceof LapisVideo)) return null;
            LapisVideo v = (LapisVideo) e.output;
            // MediaPlayer reports the display dimensions, including the track rotation.
            return new int[] {v.slot, v.displayWidth, v.displayHeight};
        }
    }

    public interface SizeCallback { void onSize(int width, int height); }

    public static void watchSize(int id, SizeCallback cb) {
        LapisAudio.PlayerEntry e = LapisAudio.player(id);
        if (e != null) synchronized (e) {
            if (!e.closed && e.error == null && e.output instanceof LapisVideo) ((LapisVideo) e.output).size = cb;
        }
    }

    public static String setRate(int id, float rate) {
        LapisAudio.PlayerEntry e = LapisAudio.player(id);
        if (e == null) return "HARDWARE_UNAVAILABLE:player is closed";
        synchronized (e) {
            if (e.closed || !(e.output instanceof LapisVideo)) return "HARDWARE_UNAVAILABLE:player is closed";
            if (e.error != null) return e.error;
            MediaPlayer mp = e.current.mp;
            try {
                // Setting non-zero speed also starts a paused MediaPlayer.
                LapisVideo video = (LapisVideo) e.output;
                if (e.current.ready && "playing".equals(e.status)) {
                    mp.setPlaybackParams(mp.getPlaybackParams().setSpeed(rate));
                    video.applied = rate;
                }
                video.rate = rate;
                return null;
            } catch (RuntimeException ex) { return "UNSUPPORTED_OPTION:unsupported playback speed"; }
        }
    }

    private static Handler worker(String name) {
        HandlerThread thread = new HandlerThread(name);
        thread.start();
        return new Handler(thread.getLooper());
    }

    @Override public void probe(Uri uri, Map<String, String> headers, MediaHttp input) { initial = metadata(uri, headers, input); }

    @Override public void attach(LapisAudio.PlayerEntry e, MediaPlayer mp, Uri uri, Map<String, String> headers) {
        if (entry == null) {
            entry = e;
            app.registerActivityLifecycleCallbacks(this);
            LapisActivity activity = LapisNative.activity;
            if (activity == null || activity.isFinishing()) throw new IllegalStateException("window is closed");
            foreground = activity.resumed;
            slot = LapisFrames.createSlot();
            drain = worker("LapisVideo-reader");
            paint = worker("LapisVideo-rgba");
        } else {
            applied = 1;
            received = false;
            mp.setSurface(surface);
        }
        mp.setOnVideoSizeChangedListener((player, w, h) -> {
            synchronized (e) {
                if (e.current.mp != player) return;
                displayWidth = w;
                displayHeight = h;
                if (size != null) size.onSize(w, h);
            }
        });
        if (muted) mp.setVolume(0, 0);
        MediaHttp source = e.current.source;
        if (e.current.connection == 0 || e.current.live) {
            bind(mp, initial);
        } else {
            // Prepare in parallel with the probe. It precedes every draw on paint, so
            // a late surface switch cannot invalidate a borrowed buffer. attach holds e.
            paint.post(() -> {
                MediaFormat track = metadata(uri, headers, source);
                synchronized (e) {
                    if (e.closed || e.current.mp != mp) return;
                    try { bind(mp, track); }
                    catch (RuntimeException ex) { fail("unsupported video surface"); }
                }
            });
            bind(mp, null);
        }
        mp.setOnInfoListener((player, what, extra) -> {
            if (what == 805) synchronized (e) { // MEDIA_INFO_VIDEO_NOT_PLAYING
                if (e.current.mp == player) fail("MediaPlayer info what=" + what + " extra=" + extra);
            }
            return false;
        });
    }

    // TrackInfo often omits the format. MediaExtractor exposes colour even on API 29.
    private MediaFormat metadata(Uri uri, Map<String, String> headers, MediaHttp source) {
        MediaExtractor m = new MediaExtractor();
        try (MediaHttp input = source == null || source.live() ? null : source.copy()) {
            if (source != null && source.live()) m.setDataSource(source.head());
            else if (input != null) m.setDataSource(input);
            else m.setDataSource(app, uri, headers);
            for (int i = 0; i < m.getTrackCount(); i++) {
                MediaFormat f = m.getTrackFormat(i);
                if (f.getString(MediaFormat.KEY_MIME).startsWith("video/")) return f;
            }
        } catch (Exception ignored) { /* Live streams may have no retrievable metadata. */ }
        finally { m.release(); }
        return null;
    }

    private static int depth(MediaFormat f) {
        int bits = f.getInteger("bit-depth", 0);
        if (bits != 0) return bits;
        int profile = f.getInteger(MediaFormat.KEY_PROFILE, 0);
        String mime = f.getString(MediaFormat.KEY_MIME);
        if (MediaFormat.MIMETYPE_VIDEO_HEVC.equals(mime)) {
            if (profile == CodecProfileLevel.HEVCProfileMain10) return 10;
            if (profile == CodecProfileLevel.HEVCProfileMain) return 8;
        }
        if (MediaFormat.MIMETYPE_VIDEO_AVC.equals(mime) && (profile == CodecProfileLevel.AVCProfileBaseline
                || profile == CodecProfileLevel.AVCProfileConstrainedBaseline || profile == CodecProfileLevel.AVCProfileMain
                || profile == CodecProfileLevel.AVCProfileHigh || profile == CodecProfileLevel.AVCProfileConstrainedHigh)) return 8;
        return 0;
    }

    private synchronized void bind(MediaPlayer mp, MediaFormat f) {
        int format = ImageFormat.YUV_420_888;
        if (f != null) {
            turns = f.getInteger(MediaFormat.KEY_ROTATION, 0) / 90;
            standard = f.getInteger(MediaFormat.KEY_COLOR_STANDARD, 0);
            range = f.getInteger(MediaFormat.KEY_COLOR_RANGE, 0);
            width = f.getInteger(MediaFormat.KEY_WIDTH, width);
            height = f.getInteger(MediaFormat.KEY_HEIGHT, height);
            int trc = f.getInteger(MediaFormat.KEY_COLOR_TRANSFER, 0);
            if (trc == MediaFormat.COLOR_TRANSFER_ST2084 || transfer == 0) transfer = trc;
            int bits = depth(f);
            if (transfer == MediaFormat.COLOR_TRANSFER_ST2084 ||
                    (transfer == MediaFormat.COLOR_TRANSFER_HLG && bits == 10 && Build.VERSION.SDK_INT < 31))
                throw new UnsupportedOperationException();
            if (Build.VERSION.SDK_INT >= 31 && (bits == 10 || (bits == 0 && transfer == MediaFormat.COLOR_TRANSFER_HLG)))
                format = ImageFormat.YCBCR_P010;
        }
        if (failure != null || (reader != null && reader.getImageFormat() == format)) return;
        // MediaPlayer overrides the default dimensions with the coded size.
        ImageReader next = ImageReader.newInstance(1920, 1088, format, 4);
        try {
            next.setOnImageAvailableListener(this::acquire, drain);
            mp.setSurface(next.getSurface());
        } catch (RuntimeException ex) { next.close(); throw ex; }
        boolean redraw = received && entry.current.ready && "paused".equals(entry.status);
        if (reader != null) {
            if (pending != null) { pending.close(); pending = null; }
            if (received && "playing".equals(entry.status)) main.postDelayed(this::checkPicture, 5000);
            received = false;
            surface.release();
            reader.close();
        }
        reader = next;
        surface = reader.getSurface();
        if (redraw) seek(mp, mp.getCurrentPosition());
        if ("ended".equals(entry.status)) fail("MediaPlayer ended before surface change");
    }

    @Override public void prepared(MediaPlayer mp) {
        displayWidth = mp.getVideoWidth();
        displayHeight = mp.getVideoHeight();
        for (MediaPlayer.TrackInfo t : mp.getTrackInfo())
            if (t.getTrackType() == MediaPlayer.TrackInfo.MEDIA_TRACK_TYPE_VIDEO) return;
        throw new IllegalStateException("no video track");
    }

    @Override public void start(MediaPlayer mp) {
        if (!foreground) throw new IllegalStateException("video requires a foreground activity");
        if (rate == applied) mp.start();
        else {
            mp.setPlaybackParams(mp.getPlaybackParams().setSpeed(rate));
            applied = rate;
        }
        if (!received) main.postDelayed(this::checkPicture, 5000);
    }

    @Override public boolean receivedFrame() { return received; }

    private void checkPicture() {
        synchronized (entry) {
            if (entry.closed || failure != null || received || !entry.current.ready || !"playing".equals(entry.status)) return;
            if (entry.current.mp.getCurrentPosition() > 0) fail("MediaPlayer produced no video frames");
            else main.postDelayed(this::checkPicture, 5000); // still buffering
        }
    }

    @Override public void seek(MediaPlayer mp, int ms) {
        mp.seekTo(ms, MediaPlayer.SEEK_CLOSEST);
    }

    @Override public String[] refusal() {
        boolean pq = transfer == MediaFormat.COLOR_TRANSFER_ST2084;
        if (!pq && (shown || transfer != MediaFormat.COLOR_TRANSFER_HLG)) return null;
        return new String[] { "UNSUPPORTED_OPTION\ttransfer\t\t\t\t" + (pq ? "pq" : "hlg") + "\t" + width + "\t" + height,
                pq ? "HDR (PQ) video is not supported" : "HDR (HLG) video is not supported" };
    }

    @Override public String pendingError() {
        if (failure == null) return null;
        MediaHttp source = entry.current.source;
        String[] error = source != null && source.failure != null ? source.failure : refusal();
        return error == null ? "INTERNAL:" + failure : error[0] + ":" + error[1];
    }

    @Override public void decoderError(LapisAudio.PlayerEntry e, String message) {
        if (paint == null) e.current.fail("INTERNAL", message);
        else fail(message);
    }

    private synchronized void fail(String message) {
        if (closed || failure != null) return;
        failure = message;
        // Even a decoder error can arrive before the network probe identifies HLG.
        paint.post(() -> main.post(() -> {
            synchronized (entry) {
                if (closed || entry.closed || entry.error != null) return;
                String[] error = refusal();
                if (error == null) entry.current.fail("INTERNAL", message);
                else entry.current.fail(error[0], error[1]);
            }
        }));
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
            if (!scheduled) {
                scheduled = true;
                paint.post(this::draw);
            }
        } catch (RuntimeException ex) { fail("ImageReader: " + ex.getClass().getSimpleName()); }
    }

    private void draw() {
        Image image;
        boolean hlg;
        synchronized (this) {
            if (closed || failure != null || pending == null) { scheduled = false; return; }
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
                if (closed) reader.close();
            }
        }
    }

    @Override public synchronized void close() {
        stop();
        if (slot != 0) { LapisFrames.releaseSlot(slot); slot = 0; }
    }

    @Override public synchronized void stop() {
        if (closed) return;
        closed = true;
        main.removeCallbacksAndMessages(null);
        if (entry != null) app.unregisterActivityLifecycleCallbacks(this);
        size = null;
        if (pending != null) pending.close();
        if (surface != null) surface.release();
        if (drain != null) drain.getLooper().quit();
        if (paint != null) paint.getLooper().quit();
        if (!drawing && reader != null) reader.close(); // never invalidate a borrowed direct buffer
    }

    @Override public void onActivityPaused(Activity a) {
        if (a instanceof LapisActivity) {
            foreground = false;
            if (entry.current.ready) LapisAudio.pause(entry.id);
        }
    }
    @Override public void onActivityResumed(Activity a) { if (a instanceof LapisActivity) foreground = true; }
    @Override public void onActivityDestroyed(Activity a) {
        if (a instanceof LapisActivity && a.isFinishing()) LapisAudio.closePlayer(app, entry.id);
    }
    @Override public void onActivityCreated(Activity a, Bundle b) {}
    @Override public void onActivityStarted(Activity a) {}
    @Override public void onActivityStopped(Activity a) {}
    @Override public void onActivitySaveInstanceState(Activity a, Bundle b) {}
}
