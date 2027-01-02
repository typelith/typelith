package lith.lapis;

import android.hardware.DataSpace;
import android.media.*;
import android.os.Build;
import android.os.Handler;
import static android.graphics.ImageFormat.*;
import static android.media.MediaFormat.*;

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
    static String failed;

    static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError("API " + Build.VERSION.SDK_INT + " " + message);
    }

    static LapisVideo make() {
        failed = null;
        ImageReader.last = null;
        LapisFrames.matrix = 0;
        LapisFrames.full = false;
        return new LapisVideo(msg -> {
            check(failed == null, "failed twice");
            failed = msg;
        });
    }

    static void close(LapisVideo v) {
        v.close();
        check(LapisFrames.slots == 0 && (ImageReader.last == null || ImageReader.last.closed), "leak");
    }

    public static void main(String[] args) {
        MediaPlayer mp = new MediaPlayer();
        for (int api = 29; api <= 35; api++) {
            Build.VERSION.SDK_INT = api;

            // SDR BT.709 full range
            LapisVideo v = make();
            v.bind(mp, YUV_420_888, 0, COLOR_STANDARD_BT709, COLOR_RANGE_FULL, 640, 360, 0, false);
            Image frame = new Image(YUV_420_888, 0);
            ImageReader.last.send(frame);
            check(frame.closed && LapisFrames.matrix == 709 && LapisFrames.full && v.shownFrame() && failed == null, "SDR");
            close(v);

            // HLG forces BT.2020 even when DataSpace says BT.709
            v = make();
            v.bind(mp, YUV_420_888, 0, COLOR_STANDARD_BT2020, COLOR_RANGE_FULL, 640, 360, COLOR_TRANSFER_HLG, false);
            frame = new Image(YUV_420_888, DataSpace.STANDARD_BT709 | 512);
            ImageReader.last.send(frame);
            check(frame.closed && LapisFrames.matrix == 2020 && LapisFrames.full && v.shownFrame() && failed == null, "HLG");
            close(v);

            // P010 on API 31+
            if (api >= 31) {
                v = make();
                v.bind(mp, YCBCR_P010, 0, COLOR_STANDARD_BT2020, COLOR_RANGE_FULL, 640, 360, COLOR_TRANSFER_HLG, false);
                frame = new Image(YCBCR_P010, DataSpace.TRANSFER_HLG);
                ImageReader.last.send(frame);
                check(frame.closed && LapisFrames.matrix == 2020 && v.shownFrame() && failed == null, "P010 HLG");
                close(v);
            }

            // API 33+ DataSpace PQ detected from frame -> fails before drawing
            if (api >= 33) {
                v = make();
                v.bind(mp, YUV_420_888, 0, 0, 0, 640, 360, 0, false);
                ImageReader.last.send(new Image(YUV_420_888, DataSpace.TRANSFER_ST2084));
                check(LapisFrames.matrix == 0 && v.transfer() == COLOR_TRANSFER_ST2084 && failed != null, "PQ DataSpace");
                close(v);
            }

            // Unsupported format / acquire exception / rejected planes -> fails
            v = make();
            v.bind(mp, YUV_420_888, 0, 0, 0, 640, 360, COLOR_TRANSFER_HLG, false);
            ImageReader.last.send(new Image(api < 31 ? YCBCR_P010 : 42, 0));
            check(LapisFrames.matrix == 0 && failed != null, "bad format");
            close(v);

            v = make();
            v.bind(mp, YUV_420_888, 0, 0, 0, 640, 360, COLOR_TRANSFER_HLG, false);
            ImageReader.last.send(null);
            check(failed != null, "acquire throw");
            close(v);

            v = make();
            v.bind(mp, YUV_420_888, 0, 0, 0, 640, 360, COLOR_TRANSFER_HLG, false);
            LapisFrames.reject = true;
            ImageReader.last.send(new Image(YUV_420_888, 0));
            LapisFrames.reject = false;
            check(!v.shownFrame() && failed != null, "rejected planes");
            close(v);
        }

        // Probing defers draw and surface replacement closes old image & old reader without drawing it
        Build.VERSION.SDK_INT = 35;
        LapisVideo v = make();
        v.bind(mp, YUV_420_888, 0, 0, 0, 0, 0, 0, true);
        ImageReader old = ImageReader.last;
        Image first = new Image(YUV_420_888, 0);
        old.send(first);
        check(LapisFrames.matrix == 0 && v.receivedFrame(), "held during probe");
        boolean replaced = v.bind(mp, YCBCR_P010, 0, COLOR_STANDARD_BT2020, COLOR_RANGE_FULL, 640, 360, COLOR_TRANSFER_HLG, false);
        check(replaced && first.closed && old.closed && LapisFrames.matrix == 0, "old surface replaced cleanly");
        Image second = new Image(YCBCR_P010, 0);
        ImageReader.last.send(second);
        check(second.closed && LapisFrames.matrix == 2020 && v.shownFrame(), "new surface drew");
        close(v);

        // Close during showFrame does not invalidate borrowed direct buffer or post after close
        v = make();
        Handler.worker = new java.util.ArrayDeque<>();
        v.bind(mp, YUV_420_888, 0, 0, 0, 640, 360, 0, false);
        LapisVideo target = v;
        LapisFrames.duringShow = target::close;
        LapisFrames.reject = true;
        ImageReader.last.send(new Image(YUV_420_888, 0));
        Handler.worker.remove().run();
        check(Handler.worker.isEmpty() && ImageReader.last.closed && LapisFrames.slots == 0, "close during show");
        LapisFrames.duringShow = null;
        LapisFrames.reject = false;
        Handler.worker = null;

        System.out.println("video checked");
    }
}
