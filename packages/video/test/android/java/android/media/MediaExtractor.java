package android.media;
public class MediaExtractor {
    public static MediaFormat track;
    public static Thread localThread;
    private MediaDataSource input;
    public void setDataSource(MediaDataSource source) throws java.io.IOException {
        input = source;
        if (source.getSize() < 0 && source.readAt(0, new byte[1], 0, 1) != 1) throw new AssertionError("metadata");
    }
    public void setDataSource(android.content.Context app, android.net.Uri uri, java.util.Map<String, String> headers) {
        localThread = Thread.currentThread();
    }
    public int getTrackCount() { return track == null ? 0 : 1; }
    public MediaFormat getTrackFormat(int i) { return track; }
    public void release() {
        try { if (input != null) input.close(); } catch (java.io.IOException ex) { throw new AssertionError(ex); }
    }
}
