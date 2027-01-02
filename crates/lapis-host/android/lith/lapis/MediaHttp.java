package lith.lapis;

import android.media.MediaDataSource;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigInteger;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.URL;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Probe network media and supply bytes for streams and policy-checked cleartext files. */
public final class MediaHttp extends MediaDataSource {
    public static final String REFUSED = "Cannot play unencrypted http:// media. Check android.cleartextMedia in lapis.app.json";
    private final String policy;
    private final Map<String, String> headers;
    private volatile URL url;
    private volatile HttpURLConnection request;
    private InputStream stream;
    private long offset, size = -1;
    private volatile boolean closed;
    private byte[] ring;
    volatile String[] failure;
    volatile Runnable onFailure;

    public MediaHttp(String url, String policy, Map<String, String> headers) throws IOException {
        this(new URL(url), policy, headers);
    }

    MediaHttp(URL url, String policy, Map<String, String> headers) {
        this.url = url;
        this.policy = policy;
        this.headers = headers;
    }

    public MediaHttp copy() {
        MediaHttp input = new MediaHttp(url, policy, headers);
        input.size = size;
        return input;
    }
    public String address() { return url.toString(); }
    public boolean encrypted() { return "https".equals(url.getProtocol()); }
    public boolean live() { return ring != null; }
    public String failureCode() { return failure == null ? null : failure[0]; }
    public String failureMessage() { return failure == null ? null : failure[1]; }
    public void setOnFailure(Runnable callback) { onFailure = callback; }

    // Extractors close their input. Limit this loan to bytes the player can read again.
    public MediaDataSource head() {
        return new MediaDataSource() {
            public long getSize() { return -1; }
            public int readAt(long pos, byte[] b, int start, int n) throws IOException {
                return pos >= ring.length ? -1 : MediaHttp.this.readAt(pos, b, start, Math.min(n, ring.length - (int) pos));
            }
            public void close() {}
        };
    }

    private static boolean allowed(String[] rules, InetAddress address) throws IOException {
        byte[] ip = address.getAddress();
        if (rules == null) return address.isLoopbackAddress() || address.isLinkLocalAddress() ||
                (ip.length == 4 ? address.isSiteLocalAddress() : (ip[0] & 254) == 252);
        for (String rule : rules) {
            int slash = rule.indexOf('/');
            if (slash < 0) continue;
            byte[] base = InetAddress.getByName(rule.substring(0, slash)).getAddress();
            int prefix = Integer.parseInt(rule.substring(slash + 1));
            // Only host bits may differ. Both addresses are unsigned and in the same family.
            if (base.length == ip.length && new BigInteger(1, base).xor(new BigInteger(1, ip)).bitLength()
                    <= ip.length * 8 - prefix) return true;
        }
        return false;
    }

    interface Resolver { InetAddress[] lookup(String host) throws IOException; }

    static String destination(String policy, String host, Resolver dns) throws IOException {
        boolean local = "local-network".equals(policy);
        if (local && host.endsWith(".local")) return host;
        String[] rules = local ? null : policy.substring("hosts:".length()).split(",");
        if (!local) for (String rule : rules) {
            if (rule.contains("/")) continue;
            if (rule.startsWith("*.") ? host.endsWith(rule.substring(1)) : host.equals(rule)) return host;
            if (host.contains(":") && (rule.contains(":") || rule.matches("[0-9.]+")) &&
                    InetAddress.getByName(host).equals(InetAddress.getByName(rule))) return rule;
        }
        if (!local && !policy.contains("/")) throw new SecurityException(REFUSED);
        InetAddress[] addresses = dns.lookup(host);
        if (addresses.length == 0) throw new SecurityException(REFUSED);
        for (InetAddress address : addresses) if (!allowed(rules, address)) throw new SecurityException(REFUSED);
        return addresses[0].getHostAddress();
    }

    // First request on a worker before setDataSource (getSize can run on the main thread).
    // Seeking reopens at the final URL, under the same rules, including each redirect.
    public void connect(long position) throws IOException {
        boolean probe = size < 0;
        for (int hops = 0; hops <= 10; hops++) {
            URL target = url;
            String host = url.getHost().toLowerCase(java.util.Locale.ROOT);
            if (url.getUserInfo() != null || !host.matches("[a-z0-9.-]+|\\[[a-f0-9:.]+\\]")) throw new SecurityException(REFUSED);
            if (!encrypted()) {
                if (!"http".equals(url.getProtocol())) throw new SecurityException(REFUSED);
                String destination = destination(policy, host, InetAddress::getAllByName);
                if (!host.equals(destination)) target = new URL("http", destination, url.getPort(), url.getFile());
            }
            request = (HttpURLConnection) (encrypted() ? target.openConnection() : target.openConnection(Proxy.NO_PROXY));
            if (closed) throw new IOException("closed");
            request.setConnectTimeout(10000);
            request.setReadTimeout(30000);
            request.setUseCaches(false);
            request.setInstanceFollowRedirects(false);
            if (headers != null) headers.forEach(request::setRequestProperty);
            if (target != url) request.setRequestProperty("Host", url.getAuthority());
            request.setRequestProperty("Accept-Encoding", "identity");
            request.setRequestProperty("Range", probe ? "bytes=0-1" : "bytes=" + position + "-");
            int code = request.getResponseCode();
            if (code != 301 && code != 302 && code != 303 && code != 307 && code != 308) {
                if (probe && code == 200) {
                    size = request.getContentLengthLong();
                    ring = new byte[8 << 20];
                    return;
                }
                if (code != 206) {
                    failure = new String[]{"INTERNAL", "media request failed (HTTP " + code + ")"};
                    throw new IOException(failure[1]);
                }
                if (probe) {
                    String field = request.getHeaderField("Content-Range");
                    Matcher range = Pattern.compile("(?i)bytes 0-([01])/([0-9]+)").matcher(field == null ? "" : field);
                    if (!range.matches()) throw new IOException("invalid Content-Range");
                    try { size = Long.parseLong(range.group(2)); }
                    catch (NumberFormatException ex) { throw new IOException("invalid Content-Range", ex); }
                    if (size <= Integer.parseInt(range.group(1))) throw new IOException("invalid Content-Range");
                    request.disconnect();
                    request = null;
                }
                offset = position;
                return;
            }
            String location = request.getHeaderField("Location");
            request.disconnect();
            if (location == null) throw new IOException("missing redirect");
            URL next = new URL(url, location);
            if (encrypted() && !"https".equals(next.getProtocol()) ||
                    headers != null && !headers.isEmpty() && (!url.getProtocol().equals(next.getProtocol()) ||
                            !url.getAuthority().equalsIgnoreCase(next.getAuthority())))
                throw new SecurityException(REFUSED);
            url = next;
        }
        throw new IOException("too many redirects");
    }

    @Override public long getSize() { return live() ? -1 : size; }

    void record(Exception ex) {
        if (failure != null) return;
        if (ex instanceof SecurityException) failure = new String[]{"SYSTEM_POLICY", REFUSED};
        else if (ex instanceof java.net.SocketTimeoutException) failure = new String[]{"TIMED_OUT", "media request timed out"};
        else failure = new String[]{"INTERNAL", "media read failed"};
    }

    @Override public synchronized int readAt(long position, byte[] bytes, int start, int count) throws IOException {
        if (closed || size >= 0 && position >= size) return -1;
        if (count == 0) return 0;
        if (position < 0 || live() && position < offset - ring.length) throw new IOException("outside media buffer");
        try {
            if (!live() && (request == null || position != offset)) {
                if (request != null) request.disconnect();
                stream = null;
                connect(position);
            }
            if (stream == null) stream = request.getInputStream();
            if (!live()) {
                int n = stream.read(bytes, start, count);
                if (n > 0) offset += n;
                return n;
            }
            while (position >= offset) {
                int at = (int) (offset % ring.length);
                int wanted = (int) Math.min(ring.length - at, Math.min(position - offset, ring.length) + count);
                int n = stream.read(ring, at, wanted);
                if (n < 0) {
                    if (size > offset) throw new IOException("incomplete media response");
                    size = offset;
                    return -1;
                }
                offset += n;
            }
            int at = (int) (position % ring.length);
            int n = (int) Math.min(offset - position, Math.min(count, ring.length - at));
            System.arraycopy(ring, at, bytes, start, n);
            return n;
        } catch (IOException | SecurityException ex) {
            record(ex);
            if (!closed && onFailure != null) onFailure.run();
            throw new IOException(failure[1]);
        }
    }

    @Override public void close() {
        closed = true;
        HttpURLConnection active = request;
        if (active != null) active.disconnect();
    }
}
