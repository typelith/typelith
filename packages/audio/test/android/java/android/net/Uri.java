package android.net;

public class Uri {
    private final java.net.URI uri;
    private Uri(String url) { uri = java.net.URI.create(url); }
    public static Uri parse(String url) { return new Uri(url); }
    public String getScheme() { return uri.getScheme(); }
    public String getHost() { return uri.getHost(); }
    public String getPath() { return uri.getPath(); }
}
