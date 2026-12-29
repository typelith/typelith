package lith.lapis;

import android.content.Context;
import android.net.Uri;
import android.util.Log;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.List;

/**
 * The earlier content of documents while they are overwritten, in {@code no_backup/lith-saves}: {@code <name>.old}, and
 * {@code <name>.about} with the document's address and the digest of what was to replace it. A copy is removed when its document is known
 * to be whole: the save ended, or the first save of a later process reads in the document the one content or the other. Any other copy may
 * be the only one there is. It stays, and that save logs its path.
 */
final class LapisSaves {
    private static final String TAG = "lith";
    private static boolean swept;

    private LapisSaves() {}

    static File directory(Context ctx) {
        File dir = new File(ctx.getNoBackupFilesDir(), "lith-saves");
        dir.mkdirs();
        return dir;
    }

    /** Keeps `content`, which is about to be replaced by the bytes of `next` (null: none). The document is not touched before this returns. */
    static File keep(Context ctx, Uri uri, InputStream content, File next) throws IOException {
        File part = File.createTempFile("save-", ".part", directory(ctx)), old = sibling(part, ".old"), about = sibling(part, ".about");
        try {
            try (FileOutputStream to = new FileOutputStream(part)) {
                LapisDocument.copy(content, to);
                to.getFD().sync();
            }
            String digest;
            try (InputStream from = next == null ? new ByteArrayInputStream(new byte[0]) : new FileInputStream(next)) {
                digest = digest(from);
            }
            try (FileOutputStream to = new FileOutputStream(about)) {
                to.write((digest + "\n" + uri).getBytes(StandardCharsets.UTF_8));
                to.getFD().sync();
            }
            if (!part.renameTo(old)) throw new IOException("cannot keep a copy of the document");
            return old;
        } catch (IOException | RuntimeException e) {
            part.delete();
            about.delete();
            throw e;
        }
    }

    static void forget(File old) {
        old.delete();
        sibling(old, ".about").delete();
    }

    /** The files of earlier processes, for {@link #sweep}; empty but for the first call of a process. */
    static synchronized List<File> left(Context ctx) {
        List<File> left = new ArrayList<>();
        if (swept) return left;
        swept = true;
        File[] files = directory(ctx).listFiles();
        if (files != null) for (File file : files) left.add(file);
        return left;
    }

    static void sweep(Context ctx, List<File> left) {
        for (File file : left) {
            String name = file.getName();
            if (name.endsWith(".part") || name.endsWith(".about") && !sibling(file, ".old").exists()) file.delete(); // its document was not touched yet
            else if (name.endsWith(".old")) {
                if (whole(ctx, file)) forget(file);
                else Log.w(TAG, "a save did not end; the earlier content of the document is in " + file.getPath());
            }
        }
    }

    private static boolean whole(Context ctx, File old) {
        try {
            String[] about = new String(Files.readAllBytes(sibling(old, ".about").toPath()), StandardCharsets.UTF_8).split("\n", 2);
            String now, before;
            try (InputStream from = ctx.getContentResolver().openInputStream(Uri.parse(about[1]))) {
                now = digest(from);
            }
            try (InputStream from = new FileInputStream(old)) {
                before = digest(from);
            }
            return now.equals(about[0]) || now.equals(before);
        } catch (IOException | RuntimeException e) {
            return false; // the document, or the right to read it, is gone
        }
    }

    private static String digest(InputStream from) throws IOException {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            LapisDocument.copy(new DigestInputStream(from, digest), new OutputStream() {
                @Override public void write(int b) {}

                @Override public void write(byte[] bytes, int at, int count) {}
            });
            StringBuilder hex = new StringBuilder();
            for (byte b : digest.digest()) hex.append(String.format("%02x", b));
            return hex.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static File sibling(File file, String extension) {
        String path = file.getPath();
        return new File(path.substring(0, path.lastIndexOf('.')) + extension);
    }
}
