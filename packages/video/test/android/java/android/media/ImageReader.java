package android.media;
public class ImageReader {
    public interface OnImageAvailableListener { void onImageAvailable(ImageReader reader); }
    public static ImageReader last;
    public static boolean reject;
    public boolean closed;
    private int format;
    private Image image;
    private OnImageAvailableListener listener;
    private final android.view.Surface surface = new android.view.Surface();
    public static ImageReader newInstance(int w, int h, int format, int count) {
        if (reject) throw new IllegalArgumentException();
        last = new ImageReader();
        last.format = format;
        return last;
    }
    public int getImageFormat() { return format; }
    public android.view.Surface getSurface() { return surface; }
    public void setOnImageAvailableListener(OnImageAvailableListener l, android.os.Handler handler) { listener = l; }
    public void send(Image frame) { image = frame; listener.onImageAvailable(this); }
    public Image acquireLatestImage() {
        if (closed) throw new AssertionError("stale reader");
        if (image == null) throw new UnsupportedOperationException();
        return image;
    }
    public void close() { if (closed) throw new AssertionError("double close"); closed = true; }
}
