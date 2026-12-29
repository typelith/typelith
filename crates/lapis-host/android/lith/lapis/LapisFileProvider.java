package lith.lapis;

import android.content.ClipData;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Built-in zero-AndroidX read-only ContentProvider for sharing files ({@code @lapisui/share}) and clipboard images
 * ({@code @lapisui/clipboard}) via {@code content://<package>.lith.fileprovider/<token>/<name>} with URI read grants.
 * Files live strictly under {@code cacheDir/lith-shared/<token>/}; every path is canonicalized
 * and verified to remain inside that root, and {@link #openFile} accepts read mode only.
 */
public final class LapisFileProvider extends ContentProvider {
    private static final String ROOT_DIR = "lith-shared";
    private static final String META_FILE = ".lith-meta";
    /** Tokens of @lapisui/share. The application that got such a file has a day to read it; what the clipboard holds has no such end. */
    private static final String SHARED = "s-";
    private static final String STAGED = "clip-";
    private static final long SHARED_MS = 24 * 60 * 60 * 1000L;

    // The JNI handle keeps the File alive during staging and the Uri alive until the prepared share closes.
    private static final Map<String, WeakReference<?>> live = new HashMap<>();

    public static String authority(Context ctx) {
        return ctx.getPackageName() + ".lith.fileprovider";
    }

    private static File rootDir(Context ctx) {
        File dir = new File(ctx.getCacheDir(), ROOT_DIR);
        dir.mkdirs();
        return dir;
    }

    private static String safeSegment(String name, String fallback) {
        if (name == null || name.isEmpty()) return fallback;
        String clean = name.replace('/', '_').replace('\\', '_').replace('\0', '_');
        if (clean.equals(".") || clean.equals("..")) return fallback;
        return clean;
    }

    /** Allocates a staged file path and records its MIME type + display name; returns the writable File handle. */
    public static synchronized File prepareStage(Context ctx, String token, String displayName, String mimeType) throws IOException {
        String safeToken = safeSegment(token, UUID.randomUUID().toString());
        String safeName = safeSegment(displayName, "file");
        File bucket = new File(rootDir(ctx), safeToken);
        bucket.mkdirs();
        String mime = (mimeType == null || mimeType.isEmpty()) ? "application/octet-stream" : mimeType;
        String meta = mime + "\n" + safeName + "\n";
        Files.write(new File(bucket, META_FILE).toPath(), meta.getBytes(StandardCharsets.UTF_8));
        File target = new File(bucket, safeName);
        if (safeToken.startsWith(SHARED)) live.put(safeToken, new WeakReference<>(target));
        return target;
    }

    public static synchronized Uri uriForStage(Context ctx, String token, String displayName) {
        String safeToken = safeSegment(token, "item");
        String safeName = safeSegment(displayName, "file");
        Uri uri = new Uri.Builder()
                .scheme("content")
                .authority(authority(ctx))
                .appendPath(safeToken)
                .appendPath(safeName)
                .build();
        if (safeToken.startsWith(SHARED)) live.put(safeToken, new WeakReference<>(uri));
        return uri;
    }

    /** Stages raw bytes and returns the content:// URI ready for ClipData.newUri or ACTION_SEND. */
    public static Uri stageBytes(Context ctx, String displayName, String mimeType, byte[] data) throws IOException {
        String token = STAGED + UUID.randomUUID();
        File target = prepareStage(ctx, token, displayName, mimeType);
        try (FileOutputStream out = new FileOutputStream(target)) {
            if (data != null) out.write(data);
        }
        // Nothing revokes a staged item: only the clipboard's last two stay.
        File[] staged = rootDir(ctx).listFiles((dir, name) -> name.startsWith(STAGED));
        if (staged != null && staged.length > 2) {
            Arrays.sort(staged, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
            for (int i = 2; i < staged.length; i++) revoke(ctx, staged[i].getName());
        }
        return uriForStage(ctx, token, target.getName());
    }

    /** Called after Android accepted the chooser. Each submission renews the recipient's full day. */
    static synchronized void handedOff(Context ctx, ClipData clip) {
        if (clip == null) return;
        for (int i = 0; i < clip.getItemCount(); i++) {
            Uri uri = clip.getItemAt(i).getUri();
            if (uri == null || !authority(ctx).equals(uri.getAuthority())) continue;
            List<String> path = uri.getPathSegments();
            if (path.size() == 2 && path.get(0).startsWith(SHARED)) new File(rootDir(ctx), path.get(0)).setLastModified(System.currentTimeMillis());
        }
    }

    /** Sweep once before a share's first file, under the same lock as staging and handoff. */
    public static synchronized void expireShared(Context ctx) {
        live.values().removeIf(ref -> ref.get() == null);
        File[] buckets = rootDir(ctx).listFiles((dir, name) -> name.startsWith(SHARED));
        if (buckets == null) return;
        for (File bucket : buckets) {
            if (!live.containsKey(bucket.getName()) && System.currentTimeMillis() - bucket.lastModified() > SHARED_MS) revoke(ctx, bucket.getName());
        }
    }

    public static synchronized void revoke(Context ctx, String token) {
        if (token == null || token.isEmpty()) return;
        File bucket = new File(rootDir(ctx), safeSegment(token, ""));
        live.remove(bucket.getName());
        if (!bucket.exists()) return;
        File[] children = bucket.listFiles();
        if (children != null) {
            for (File c : children) c.delete();
        }
        bucket.delete();
    }

    /** Reads up to {@code maxBytes} from {@code in}; returns {@code null} on EOF (avoids JNI out-array mutation). */
    public static byte[] readChunk(InputStream in, int maxBytes) throws IOException {
        if (in == null || maxBytes <= 0) return null;
        byte[] buf = new byte[maxBytes];
        int n = in.read(buf);
        if (n < 0) return null;
        return n == buf.length ? buf : Arrays.copyOf(buf, n);
    }

    private File resolveFile(Uri uri) throws FileNotFoundException {
        Context ctx = getContext();
        if (ctx == null) throw new FileNotFoundException("no context");
        List<String> segs = uri.getPathSegments();
        if (segs == null || segs.size() != 2) throw new FileNotFoundException("invalid uri: " + uri);
        String token = segs.get(0);
        String name = segs.get(1);
        if (META_FILE.equals(name)) throw new FileNotFoundException("forbidden");
        try {
            File root = rootDir(ctx).getCanonicalFile();
            File candidate = new File(new File(root, token), name).getCanonicalFile();
            String rootPath = root.getPath();
            String candPath = candidate.getPath();
            if (!candPath.startsWith(rootPath + File.separator)) {
                throw new SecurityException("path escapes shared root");
            }
            if (!candidate.isFile()) throw new FileNotFoundException("not found: " + uri);
            return candidate;
        } catch (IOException e) {
            throw new FileNotFoundException(e.getMessage());
        }
    }

    private String[] readMeta(File file) {
        File meta = new File(file.getParentFile(), META_FILE);
        if (meta.isFile()) {
            try {
                String text = new String(Files.readAllBytes(meta.toPath()), StandardCharsets.UTF_8);
                String[] lines = text.split("\n", -1);
                String mime = lines.length > 0 && !lines[0].isEmpty() ? lines[0] : "application/octet-stream";
                String name = lines.length > 1 && !lines[1].isEmpty() ? lines[1] : file.getName();
                return new String[] { mime, name };
            } catch (IOException ignored) {
            }
        }
        return new String[] { "application/octet-stream", file.getName() };
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public String getType(Uri uri) {
        try {
            return readMeta(resolveFile(uri))[0];
        } catch (FileNotFoundException e) {
            return null;
        }
    }

    @Override
    public String[] getStreamTypes(Uri uri, String mimeTypeFilter) {
        String mime = getType(uri);
        if (mime == null) return null;
        if (mimeTypeFilter == null || mimeTypeFilter.equals("*/*") || mimeTypeFilter.equals(mime)) {
            return new String[] { mime };
        }
        int slash = mimeTypeFilter.indexOf('/');
        if (slash > 0 && mimeTypeFilter.endsWith("/*") && mime.startsWith(mimeTypeFilter.substring(0, slash + 1))) {
            return new String[] { mime };
        }
        return null;
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        File file;
        try {
            file = resolveFile(uri);
        } catch (FileNotFoundException e) {
            return new MatrixCursor(projection != null ? projection : new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE });
        }
        String[] meta = readMeta(file);
        String[] cols = projection != null ? projection : new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE };
        MatrixCursor cursor = new MatrixCursor(cols, 1);
        Object[] row = new Object[cols.length];
        for (int i = 0; i < cols.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) row[i] = meta[1];
            else if (OpenableColumns.SIZE.equals(cols[i])) row[i] = file.length();
        }
        cursor.addRow(row);
        return cursor;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new SecurityException("LapisFileProvider is read-only");
        return ParcelFileDescriptor.open(resolveFile(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("read-only");
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("read-only");
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("read-only");
    }
}
