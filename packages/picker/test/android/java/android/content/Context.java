package android.content;

import java.io.File;

/** What LapisDocument uses of the real one: its directories and the documents. */
public final class Context {
    public final ContentResolver resolver = new ContentResolver();
    private final File cache;

    public Context(File cache) { this.cache = cache; }

    public ContentResolver getContentResolver() { return resolver; }

    public File getCacheDir() { return cache; }

    public File getNoBackupFilesDir() {
        File files = new File(cache.getPath() + "-files");
        files.mkdirs();
        return files;
    }
}
