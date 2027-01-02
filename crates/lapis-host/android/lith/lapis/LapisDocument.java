package lith.lapis;

import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.os.ParcelFileDescriptor;
import android.system.ErrnoException;
import android.system.Os;
import android.system.StructTimespec;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The bytes of a {@code content://} document, moved on threads of their own: a provider may have to download the file first, and the
 * callers run on the UI worker. Reads go straight to the provider. Writes are collected in a file of the application and reach the
 * document in one go at {@link #commit}, so a save that fails before that leaves the document as it was.
 */
public final class LapisDocument {
    public interface Callback {
        /** {@code code} (a PlatformError code) is null on success; {@code chunk} is null at the end of the document. */
        void onResult(byte[] chunk, String code, String message);
    }

    private interface Work {
        byte[] run() throws IOException;
    }

    static final ExecutorService IO = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "lith-document");
        t.setDaemon(true);
        return t;
    });

    private final Context ctx;
    private final Uri uri;
    // run() serializes operations, but release must not wait on an open or read inside it.
    private final Object inputLock = new Object();
    private boolean released;
    private Thread reader;
    private InputStream in;
    private FileInputStream file;
    private boolean triedFile;
    private File staged;
    private OutputStream out;

    private LapisDocument(Context ctx, Uri uri) {
        this.ctx = ctx;
        this.uri = uri;
    }

    private synchronized void run(Work work, Callback cb) {
        byte[] chunk = null;
        String code = null, message = null;
        try {
            chunk = work.run();
        } catch (SecurityException e) {
            code = "PERMISSION_DENIED";
            message = e.toString();
        } catch (IOException | RuntimeException e) {
            code = "INTERNAL";
            message = e.toString();
        }
        cb.onResult(chunk, code, message);
    }

    public static LapisDocument at(Context ctx, Uri uri) {
        return new LapisDocument(ctx, uri);
    }

    private void input(Work work, Callback cb) {
        IO.execute(() -> run(() -> {
            synchronized (inputLock) {
                if (released) throw new IOException("document released");
                reader = Thread.currentThread();
            }
            try {
                return work.run();
            } finally {
                synchronized (inputLock) {
                    reader = null;
                    if (released) Thread.interrupted(); // it was for the provider, not for the callback
                }
            }
        }, cb));
    }

    public void open(Callback cb) {
        input(() -> {
            InputStream stream = ctx.getContentResolver().openInputStream(uri);
            if (stream == null) throw new FileNotFoundException("no content at " + uri);
            synchronized (inputLock) {
                if (!released) {
                    in = stream;
                    return null;
                }
            }
            stream.close();
            throw new IOException("document released");
        }, cb);
    }

    public void read(int max, Callback cb) {
        input(() -> {
            if (in == null || max <= 0) return null;
            byte[] buf = new byte[max];
            int n = in.read(buf);
            if (n < 0) return null;
            return n == buf.length ? buf : Arrays.copyOf(buf, n);
        }, cb);
    }

    // Called under run's monitor. AutoCloseInputStream owns the provider's descriptor.
    private FileInputStream seekable() throws IOException {
        if (triedFile) return file;
        ParcelFileDescriptor fd;
        try {
            fd = ctx.getContentResolver().openFileDescriptor(uri, "r");
        } catch (FileNotFoundException e) {
            // A provider can offer a stream or a subsection without a whole-file descriptor.
            fd = null;
        }
        if (fd == null || fd.getStatSize() < 0) {
            if (fd != null) fd.close();
            triedFile = true;
            return null;
        }
        FileInputStream opened = new ParcelFileDescriptor.AutoCloseInputStream(fd);
        try {
            opened.getChannel().position(); // A reported size alone does not guarantee seeking.
        } catch (IOException e) {
            opened.close();
            triedFile = true;
            return null;
        }
        synchronized (inputLock) {
            if (!released) {
                triedFile = true;
                file = opened;
                return opened;
            }
        }
        opened.close();
        throw new IOException("document released");
    }

    /** The existing callback carries two big-endian longs: length and modification time in milliseconds. */
    public void stat(Callback cb) {
        input(() -> {
            FileInputStream stream = seekable();
            long size = -1, modified = -1;
            if (stream != null) {
                size = stream.getChannel().size();
                try {
                    StructTimespec time = Os.fstat(stream.getFD()).st_mtim;
                    modified = time.tv_sec * 1000 + time.tv_nsec / 1000000;
                } catch (ErrnoException ignored) {}
            }
            return ByteBuffer.allocate(16).putLong(size).putLong(modified).array();
        }, cb);
    }

    public void readAt(long offset, int max, Callback cb) {
        input(() -> {
            FileInputStream stream = seekable();
            if (stream == null) throw new IOException("document is not seekable");
            // A short read is an answer: the whole of a large file at once does not fit the Java heap.
            ByteBuffer buffer = ByteBuffer.allocate(Math.min(max, 1 << 20));
            stream.getChannel().read(buffer, offset);
            return buffer.hasRemaining() ? Arrays.copyOf(buffer.array(), buffer.position()) : buffer.array();
        }, cb);
    }

    /** Make cancellation visible now. Close on another thread so a blocked provider cannot hold up the caller. */
    public void release() {
        InputStream stream, positional;
        synchronized (inputLock) {
            if (released) return;
            released = true;
            if (reader != null) reader.interrupt();
            stream = in;
            positional = file;
        }
        closeLater(stream);
        closeLater(positional);
    }

    private static void closeLater(InputStream stream) {
        if (stream != null) IO.execute(() -> {
            try { stream.close(); } catch (IOException | RuntimeException ignored) {}
        });
    }

    /** Adds to what {@link #commit} will write. */
    public synchronized void write(byte[] bytes) throws IOException {
        if (out == null) {
            staged = File.createTempFile("lith-save-", null, ctx.getCacheDir());
            out = new FileOutputStream(staged);
        }
        out.write(bytes);
    }

    private void closeStaged() throws IOException {
        if (out != null) out.close();
        out = null;
    }

    private void replaceWith(File file) throws IOException {
        try (OutputStream to = ctx.getContentResolver().openOutputStream(uri, "wt")) {
            if (to == null) throw new FileNotFoundException("cannot write " + uri);
            if (file == null) return;
            try (InputStream from = new FileInputStream(file)) {
                copy(from, to);
            }
        }
    }

    static void copy(InputStream from, OutputStream to) throws IOException {
        byte[] buf = new byte[65536];
        for (int n; (n = from.read(buf)) >= 0; ) to.write(buf, 0, n);
    }

    /**
     * A copy of the document's content (see LapisSaves); null when there is none to lose: the document is empty. One with content
     * that cannot be read (only granted for writing, or its provider is offline) is not written to.
     */
    private File backup() throws IOException {
        InputStream from;
        try {
            from = ctx.getContentResolver().openInputStream(uri);
        } catch (SecurityException | FileNotFoundException e) { // some providers refuse to open a new document
            if (empty()) return null;
            throw e;
        }
        if (from == null) {
            if (empty()) return null;
            throw new FileNotFoundException("no content at " + uri);
        }
        try (InputStream content = from) {
            return LapisSaves.keep(ctx, uri, content, staged);
        }
    }

    /** The provider says that the document has no bytes; false when it does not say. */
    private boolean empty() {
        try (Cursor c = ctx.getContentResolver().query(uri, new String[] {OpenableColumns.SIZE}, null, null, null)) {
            return c != null && c.moveToFirst() && !c.isNull(0) && c.getLong(0) == 0;
        } catch (RuntimeException e) {
            return false;
        }
    }

    /**
     * Replaces the document's content with what was written (nothing: an empty document). A provider has no rename: when it fails
     * half-way (no space left), the old content is written back. When that fails too, the backup stays and the error names its path.
     */
    public void commit(Callback cb) {
        List<File> left = LapisSaves.left(ctx);
        IO.execute(() -> run(() -> {
            try {
                closeStaged();
                File old = backup();
                try {
                    replaceWith(staged);
                } catch (IOException | RuntimeException e) {
                    if (old == null) throw e;
                    try {
                        replaceWith(old);
                    } catch (IOException | RuntimeException again) {
                        throw new IOException("the document is damaged; its earlier content is in " + old.getPath() + " (writing: " + e + "; restoring: " + again + ")", e);
                    }
                    LapisSaves.forget(old);
                    throw e;
                }
                if (old != null) LapisSaves.forget(old);
                return null;
            } finally {
                if (staged != null) staged.delete();
            }
        }, cb));
        if (!left.isEmpty()) IO.execute(() -> LapisSaves.sweep(ctx, left));
    }

    /** Forgets what was written; the document stays as it is (a new one is empty, but so may be one the user already had). */
    public void discard() {
        IO.execute(() -> run(() -> {
            closeStaged();
            if (staged != null) staged.delete();
            return null;
        }, (chunk, code, message) -> {}));
    }
}
