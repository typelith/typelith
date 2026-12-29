package android.content;

import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/** Documents that are files. The next `failures` writes fail after five bytes, like a full disk; `killAt` ends the process there. */
public final class ContentResolver {
    public int failures = 0;
    public boolean readable = true, online = true, sized = true;
    public String killAt = "";
    /** Instead of the file: a provider that keeps the reader waiting. */
    public java.util.function.Supplier<InputStream> slow;

    public ParcelFileDescriptor descriptor;
    public ParcelFileDescriptor openFileDescriptor(Uri uri, String mode) throws FileNotFoundException {
        if (!online) throw new FileNotFoundException("no whole-file descriptor");
        if (descriptor != null || !mode.equals("r")) throw new AssertionError("second open or invalid mode");
        return descriptor = new ParcelFileDescriptor(new File(uri.path), sized);
    }

    public InputStream openInputStream(Uri uri) throws IOException {
        if (slow != null) return slow.get();
        if (!readable) throw new SecurityException("not granted");
        if (!online) throw new FileNotFoundException("the provider is offline");
        return new FileInputStream(uri.path);
    }

    public Cursor query(Uri uri, String[] columns, String where, String[] values, String order) {
        return new Cursor(sized ? new File(uri.path).length() : null);
    }

    private void killed(String at) {
        if (killAt.equals(at)) Runtime.getRuntime().halt(9);
    }

    public OutputStream openOutputStream(Uri uri, String mode) throws IOException {
        if (!mode.equals("wt")) throw new IllegalArgumentException(mode);
        killed("open");
        FileOutputStream out = new FileOutputStream(uri.path);
        boolean fails = failures-- > 0;
        return new OutputStream() {
            @Override public void write(int b) throws IOException { throw new IOException("one byte at a time"); }

            @Override public void write(byte[] bytes, int from, int count) throws IOException {
                out.write(bytes, from, fails || killAt.equals("write") ? Math.min(count, 5) : count);
                killed("write");
                if (fails) throw new IOException("no space left");
            }

            @Override public void close() throws IOException {
                out.close();
                killed("close");
            }
        };
    }
}
