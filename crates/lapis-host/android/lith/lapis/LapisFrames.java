package lith.lapis;

import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.media.Image;
import java.nio.ByteBuffer;

/** Shared by the two optional producers. Direct slices borrow the image until showFrame returns. */
public final class LapisFrames {
    public static native int createSlot();
    public static native void releaseSlot(int slot);
    public static native boolean visible(int slot);
    private static native boolean showFrame(int slot, ByteBuffer y, ByteBuffer u, ByteBuffer v, int width, int height,
            int yStride, int yStep, int colorStride, int colorStep, int turns, boolean mirror, int matrix, boolean full);

    private static ByteBuffer plane(Image.Plane p, int x, int y) {
        ByteBuffer b = p.getBuffer();
        int offset = Math.addExact(Math.multiplyExact(y, p.getRowStride()), Math.multiplyExact(x, p.getPixelStride()));
        if (offset == 0 && b.remaining() == b.capacity()) return b;
        b.position(Math.addExact(b.position(), offset));
        return b.slice();
    }

    public static boolean show(int slot, Image image, int turns, boolean mirror, int matrix, boolean full) {
        boolean p010 = image.getFormat() == ImageFormat.YCBCR_P010;
        Image.Plane[] p = image.getPlanes();
        Rect r = image.getCropRect();
        int x = r.left, y = r.top;
        if ((x | y) % 2 != 0 || (p.length != 3 && !(p010 && p.length == 2))) return false;
        int step = p[1].getPixelStride(), stride = p[1].getRowStride();
        if (p[0].getPixelStride() != (p010 ? 2 : 1) || (p010 && step != 4)
                || (p.length == 3 && (p[2].getPixelStride() != step || p[2].getRowStride() != stride))) return false;
        ByteBuffer u = plane(p[1], x / 2, y / 2), v;
        if (p.length == 3) v = plane(p[2], x / 2, y / 2);
        else { // One interleaved CbCr buffer. JNI reads capacity, so slice at Cr.
            v = u.duplicate();
            v.position(2);
            v = v.slice();
        }
        return showFrame(slot, plane(p[0], x, y), u, v, r.width(), r.height(), p[0].getRowStride(),
                p[0].getPixelStride(), stride, step, turns, mirror, matrix, full);
    }
}
