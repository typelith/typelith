package lith.lapis;

import android.os.Handler;
import java.net.*;
import java.util.concurrent.*;

final class TestHttps {
    static HttpURLConnection last;
    static int requests, disconnected;
    static void install() {
        Handler.network = new LinkedBlockingQueue<>();
        URL.setURLStreamHandlerFactory(protocol -> !"https".equals(protocol) ? null : new URLStreamHandler() {
            protected URLConnection openConnection(URL url) {
                requests++;
                return last = new HttpURLConnection(url) {
                    public boolean usingProxy() { return false; }
                    public void connect() {}
                    public void disconnect() { disconnected++; }
                    public int getResponseCode() {
                        if (getInstanceFollowRedirects()) throw new AssertionError("automatic redirect");
                        if (!"bytes=0-1".equals(getRequestProperty("Range"))) throw new AssertionError("expected probe");
                        if ("/broken".equals(url.getPath())) return 500;
                        if ("/secure".equals(url.getPath()) && !"Bearer example".equals(getRequestProperty("Authorization"))) return 403;
                        return "/live".equals(url.getPath()) ? 200 : 206;
                    }
                    public long getContentLengthLong() { return "/live".equals(url.getPath()) ? -1 : 2; }
                    public java.io.InputStream getInputStream() { return new java.io.ByteArrayInputStream(new byte[]{42}); }
                    public String getHeaderField(String name) {
                        return "Content-Range".equals(name) && !"/live".equals(url.getPath()) ? "bytes 0-1/1024" : null;
                    }
                };
            }
        });
    }
    static void connected() {
        try {
            Runnable next = Handler.network.poll(5, TimeUnit.SECONDS);
            if (next == null) throw new AssertionError("missing HTTP response");
            next.run();
        } catch (InterruptedException e) { throw new AssertionError(e); }
    }
}
