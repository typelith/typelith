package android.media;
public class Image implements AutoCloseable {
    private final int format, space;
    public Image(int format, int space) { this.format = format; this.space = space; }
    public int getFormat() { return format; }
    public int getDataSpace() { return space; }
    public int getWidth() { return 640; }
    public int getHeight() { return 360; }
    public Image getCropRect() { return this; }
    public int height() { return getHeight(); }
    public boolean closed;
    public void close() { if (closed) throw new AssertionError("double close"); closed = true; }
}
