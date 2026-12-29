package android.os;

import java.io.*;

public final class ParcelFileDescriptor implements Closeable {
    private final File file;
    private final boolean seekable;
    public volatile boolean closed;

    public ParcelFileDescriptor(File file, boolean seekable) {
        this.file = file;
        this.seekable = seekable;
    }
    public long getStatSize() { return seekable ? file.length() : -1; }
    public void close() { closed = true; }

    public static final class AutoCloseInputStream extends FileInputStream {
        private final ParcelFileDescriptor descriptor;
        public AutoCloseInputStream(ParcelFileDescriptor fd) throws IOException {
            super(fd.file);
            descriptor = fd;
        }
        @Override public void close() throws IOException {
            super.close();
            descriptor.close();
        }
    }
}
