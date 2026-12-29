package android.graphics;

public class BitmapFactory {
    public static class Options {
        public int outWidth, outHeight, inSampleSize;
        public boolean inJustDecodeBounds;
    }
    public static Bitmap decodeByteArray(byte[] bytes, int offset, int length, Options opts) {
        if (length == 0) return null;
        opts.outWidth = 2048;
        opts.outHeight = 1200;
        return opts.inJustDecodeBounds ? null : new Bitmap(opts.outWidth / opts.inSampleSize);
    }
}
