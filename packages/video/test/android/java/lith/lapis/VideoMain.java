package lith.lapis;

import android.app.Application;
import android.hardware.DataSpace;
import android.media.*;
import android.os.Build;
import android.os.Handler;
import static android.graphics.ImageFormat.*;
import static android.media.MediaFormat.*;
import static android.media.MediaCodecInfo.CodecProfileLevel.*;

final class LapisContext {
    static final Application app = new Application();
    static Application application() { return app; }
}
final class LapisActivity extends android.app.Activity { boolean resumed = true; }
final class LapisNative { static LapisActivity activity = new LapisActivity(); }
final class LapisFrames {
    static int matrix, slots;
    static boolean full, reject;
    static Runnable duringShow;
    static int createSlot() { return ++slots; }
    static void releaseSlot(int slot) { if (slot != slots--) throw new AssertionError("wrong slot"); }
    static boolean visible(int slot) { return true; }
    static boolean show(int slot, Image frame, int turns, boolean mirror, int value, boolean range) {
        if (frame.closed) throw new AssertionError("released before draw");
        matrix = value;
        full = range;
        if (duringShow != null) duringShow.run();
        return !reject;
    }
}

final class VideoMain {
    static int id;
    static String error;
    static final int HLG = COLOR_TRANSFER_HLG, PQ = COLOR_TRANSFER_ST2084;

    static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError("API " + Build.VERSION.SDK_INT + " " + message);
    }

    static void open(int transfer, int profile) {
        MediaFormat f = MediaExtractor.track = new MediaFormat();
        f.setInteger(KEY_COLOR_TRANSFER, transfer);
        f.setInteger(KEY_PROFILE, profile);
        f.setInteger(KEY_COLOR_STANDARD, transfer == 0 ? COLOR_STANDARD_BT709 : COLOR_STANDARD_BT2020);
        f.setInteger(KEY_COLOR_RANGE, COLOR_RANGE_FULL);
        f.setInteger(KEY_WIDTH, 640);
        f.setInteger(KEY_HEIGHT, 360);
        begin(Handler.worker == null ? "/movie" : "https://example.invalid/movie");
        TestHttps.connected();
        check(id != 0, "open waited on metadata worker");
    }

    static void begin(String url) {
        id = 0;
        error = null;
        ImageReader.last = null;
        LapisFrames.matrix = 0;
        LapisVideo.open(url, null, true, (made, code, message) -> {
            check(id == 0, "answered twice");
            id = made;
            if (code != null) error = code + ":" + message;
        });
    }

    static void reader(int format) {
        check(id > 0 && ImageReader.last.getImageFormat() == format, "expected reader " + format + ", error " + error);
    }

    static void close() {
        if (id > 0) LapisAudio.closePlayer(LapisContext.app, id);
        check(MediaPlayer.live == 0 && LapisFrames.slots == 0 && (ImageReader.last == null || ImageReader.last.closed), "leak");
    }

    static String refusal(String name) {
        return "UNSUPPORTED_OPTION\ttransfer\t\t\t\t" + name + "\t640\t360:HDR ("
                + name.toUpperCase(java.util.Locale.ROOT) + ") video is not supported";
    }

    static void refused(String name) {
        String actual = id > 0 ? LapisAudio.playerStatus(id) : error;
        check(((id > 0 ? "failed:" : "") + refusal(name)).equals(actual), "expected " + name + ", got " + actual);
        if (id > 0) {
            check(MediaPlayer.live == 0 && ImageReader.last.closed, "decoder held after failure");
            check(LapisFrames.slots == 1 && java.util.Arrays.equals(LapisVideo.texture(id), new int[]{1, 640, 360}), "lost picture");
        }
        close();
    }

    static void picture(int format, int space, int matrix) {
        Image frame = new Image(format, space);
        ImageReader.last.send(frame);
        check(frame.closed && LapisFrames.matrix == matrix && LapisFrames.full, "matrix/range");
        check("paused".equals(LapisAudio.playerStatus(id)), "unexpected refusal");
        close();
    }

    static void localPreparation() {
        Thread main = Thread.currentThread();
        MediaExtractor.track = new MediaFormat();
        for (String url : new String[]{"/movie", "file:///movie", "content://drive/movie"}) {
            MediaExtractor.localThread = null;
            begin(url);
            check(id == 0 && ImageReader.last == null, "attached before main resumed");
            TestHttps.connected();
            reader(YUV_420_888);
            MediaPlayer mp = MediaPlayer.ONE;
            check(MediaExtractor.localThread != null && MediaExtractor.localThread != main, "main thread extractor");
            if (url.equals("content://drive/movie"))
                check(mp.contentThread != null && mp.contentThread != main, "main thread provider");
            check(mp.surfaceThread == main && mp.prepareThread == main, "worker attached decoder");
            close();
        }
        int opening = id + 1; // One player at a time, ids allocated before open answers.
        begin("content://drive/cancel");
        LapisAudio.closePlayer(LapisContext.app, opening);
        check(id == -1 && error.startsWith("HARDWARE_UNAVAILABLE:"), "close waited for provider");
        TestHttps.connected();
        check(MediaPlayer.ONE.prepareThread == null && ImageReader.last == null, "resurrected decoder");
        close();
    }

    static void failures() {
        open(HLG, HEVCProfileMain);
        ImageReader.last.send(new Image(YUV_420_888, 0));
        MediaPlayer.ONE.broken = true;
        check(LapisAudio.play(LapisContext.app, id).startsWith("INTERNAL:"), "late start blamed HLG");
        MediaPlayer.ONE.fail();
        check("failed:INTERNAL:MediaPlayer error what=100 extra=0".equals(LapisAudio.playerStatus(id)), "late decoder error");
        close();

        open(HLG, HEVCProfileMain);
        ImageReader.last.send(new Image(YUV_420_888, 0));
        ImageReader.last.send(new Image(YUV_420_888, DataSpace.TRANSFER_ST2084));
        refused("pq");

        open(HLG, HEVCProfileMain);
        Handler.worker = new java.util.ArrayDeque<>();
        MediaPlayer.ONE.fail();
        check(refusal("hlg").equals(LapisAudio.play(LapisContext.app, id)) && !MediaPlayer.ONE.isPlaying(), "restarted during failure");
        Handler.worker.remove().run();
        refused("hlg");

        int opening = id + 1;
        MediaPlayer.defer = true;
        begin("/movie");
        TestHttps.connected();
        MediaPlayer mp = MediaPlayer.ONE;
        mp.fail();
        mp.ready();
        check(id == 0, "prepared over pending error");
        LapisAudio.closePlayer(LapisContext.app, opening);
        check(id == -1 && error.startsWith("HARDWARE_UNAVAILABLE:"), "close waited for paint");
        Handler.worker.clear(); // quit drops the pending error
        mp.info.onInfo(mp, 805, 0);
        mp.fail();
        check(Handler.worker.isEmpty(), "late event posted to stopped paint");
        close();
        MediaPlayer.defer = false;
        Handler.worker = null;

        open(0, 0);
        Handler.worker = new java.util.ArrayDeque<>();
        LapisFrames.duringShow = () -> LapisAudio.closePlayer(LapisContext.app, id);
        LapisFrames.reject = true;
        ImageReader.last.send(new Image(YUV_420_888, 0));
        Handler.worker.remove().run();
        check(Handler.worker.isEmpty(), "draw posted after close");
        close();
        LapisFrames.duringShow = null;
        LapisFrames.reject = false;
        Handler.worker = null;
    }

    public static void main(String[] args) throws Exception {
        TestHttps.install();
        Build.VERSION.SDK_INT = 29;
        localPreparation();
        for (int api = 29; api <= 35; api++) {
            Build.VERSION.SDK_INT = api;
            open(0, 0);
            reader(YUV_420_888);
            picture(YUV_420_888, 0, 709);
            open(HLG, HEVCProfileMain);
            reader(YUV_420_888);
            picture(YUV_420_888, DataSpace.STANDARD_BT709 | 512, 2020);
            open(HLG, HEVCProfileMain10);
            if (api < 31) refused("hlg");
            else {
                reader(YCBCR_P010);
                picture(YCBCR_P010, DataSpace.TRANSFER_HLG, 2020);
                open(0, HEVCProfileMain10);
                reader(YCBCR_P010);
                picture(YCBCR_P010, 0, 709);
            }
            open(PQ, HEVCProfileMain10);
            refused("pq");
            if (api >= 33) {
                open(HLG, 0);
                reader(YCBCR_P010);
                ImageReader.last.send(new Image(YCBCR_P010, DataSpace.TRANSFER_ST2084));
                check(LapisFrames.matrix == 0, "drew PQ");
                refused("pq");
                open(0, 0);
                picture(YUV_420_888, DataSpace.TRANSFER_HLG, 2020);
            }
            open(HLG, 0);
            reader(api >= 31 ? YCBCR_P010 : YUV_420_888);
            picture(YUV_420_888, 0, 2020);
            ImageReader.reject = true;
            open(HLG, 0);
            refused("hlg");
            ImageReader.reject = false;
            MediaPlayer.rejectSurface = true;
            open(HLG, 0);
            refused("hlg");
            MediaPlayer.rejectSurface = false;
            open(HLG, 0);
            ImageReader.last.send(null); // acquireLatestImage throws UnsupportedOperationException
            refused("hlg");
            open(HLG, 0);
            ImageReader.last.send(new Image(api < 31 ? YCBCR_P010 : 42, 0));
            check(LapisFrames.matrix == 0, "drew unsupported planes");
            refused("hlg");
            open(HLG, 0);
            LapisFrames.reject = true;
            ImageReader.last.send(new Image(ImageReader.last.getImageFormat(), 0));
            refused("hlg");
            LapisFrames.reject = false;
            open(HLG, 0);
            MediaPlayer.ONE.fail();
            refused("hlg");
            open(HLG, 0);
            MediaPlayer.ONE.info.onInfo(MediaPlayer.ONE, 805, 0);
            refused("hlg");
            open(HLG, 0);
            MediaPlayer.ONE.broken = true;
            check(refusal("hlg").equals(LapisAudio.play(LapisContext.app, id)), "decoder refused start");
            close();
            open(HLG, 0);
            Handler.delayed = null;
            check(LapisAudio.play(LapisContext.app, id) == null, "play without a picture");
            MediaPlayer.ONE.seekTo(500);
            Handler.delayed.run();
            refused("hlg");
            open(HLG, 0);
            check(LapisAudio.play(LapisContext.app, id) == null, "play");
            MediaPlayer.ONE.end();
            refused("hlg");
        }

        failures();
        Handler.worker = new java.util.ArrayDeque<>();
        MediaExtractor.track = new MediaFormat();
        MediaExtractor.track.setInteger(KEY_COLOR_TRANSFER, HLG);
        MediaExtractor.track.setInteger(KEY_PROFILE, HEVCProfileMain10);
        id = 0;
        LapisVideo.open("https://example.invalid/live", null, true, (made, code, message) -> id = made);
        TestHttps.connected();
        reader(YCBCR_P010);
        byte[] b = new byte[1];
        check(Handler.worker.isEmpty() && TestHttps.requests == 1 && MediaPlayer.ONE.input.readAt(0, b, 0, 1) == 1 &&
                b[0] == 42 && LapisAudio.progress(id)[1] == -1, "stream probe lost the source");
        ImageReader.last.send(new Image(YCBCR_P010, 0));
        Handler.worker.remove().run(); // first conversion
        ((MediaHttp) MediaPlayer.ONE.input).record(new java.net.SocketTimeoutException());
        MediaPlayer.ONE.fail();
        check("TIMED_OUT:media request timed out".equals(LapisAudio.play(LapisContext.app, id)), "pending network error");
        Handler.worker.remove().run();
        check("failed:TIMED_OUT:media request timed out".equals(LapisAudio.playerStatus(id)), "lost network error");
        close();
        MediaExtractor.localThread = null;
        open(0, 0);
        reader(YUV_420_888);
        check(MediaPlayer.ONE.address != null && MediaExtractor.localThread == null, "HTTPS file waited for metadata");
        while (!Handler.worker.isEmpty()) Handler.worker.remove().run();
        check(MediaExtractor.localThread != null && TestHttps.requests == 2, "missing separate framework metadata request");
        close();
        open(HLG, HEVCProfileMain10);
        ImageReader.last.send(null);
        while (!Handler.worker.isEmpty()) Handler.worker.remove().run();
        refused("hlg");
        open(HLG, HEVCProfileMain10);
        ImageReader.reject = true;
        while (!Handler.worker.isEmpty()) Handler.worker.remove().run();
        ImageReader.reject = false;
        refused("hlg");
        open(HLG, HEVCProfileMain10);
        reader(YUV_420_888);
        ImageReader old = ImageReader.last;
        Image first = new Image(YUV_420_888, 0);
        old.send(first);
        while (!Handler.worker.isEmpty()) Handler.worker.remove().run();
        check(first.closed && old.closed && LapisFrames.matrix == 0, "old surface");
        old.send(null);
        reader(YCBCR_P010);
        Handler.worker = null;
        picture(YCBCR_P010, 0, 2020);
        System.out.println("video checked");
    }
}
