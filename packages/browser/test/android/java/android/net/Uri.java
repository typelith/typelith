package android.net;

import java.net.URI;

public final class Uri {
    private final URI uri;

    private Uri(URI uri) { this.uri = uri; }

    public static Uri parse(String text) { return new Uri(URI.create(text)); }

    public String getScheme() { return uri.getScheme(); }

    public String getAuthority() { return uri.getAuthority(); }

    public String getEncodedAuthority() { return uri.getRawAuthority(); }

    public String getEncodedSchemeSpecificPart() { return uri.getRawSchemeSpecificPart(); }

    public boolean isHierarchical() { return !uri.isOpaque(); }

    public String getQueryParameter(String name) {
        for (String part : String.valueOf(uri.getRawQuery()).split("&")) if (part.startsWith(name + "=")) return part.substring(name.length() + 1);
        return null;
    }

    public String getEncodedPath() { return uri.getRawPath(); }
}
