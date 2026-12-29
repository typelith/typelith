package android.net;

/** The path of a file. */
public final class Uri {
    public final String path;

    private Uri(String path) { this.path = path; }

    public static Uri parse(String path) { return new Uri(path); }

    @Override public String toString() { return path; }
}
