package lith.lapis;

import android.media.MediaPlayer;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.URL;
import java.net.URLConnection;
import java.net.URLStreamHandler;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

final class MediaHttpMain {
    interface Action { void run() throws Exception; }
    static void deny(Action action) throws Exception {
        try { action.run(); throw new AssertionError("expected refusal"); }
        catch (SecurityException e) {
            if (!e.getMessage().contains("android.cleartextMedia")) throw e;
        }
    }

    static final List<String> opened = new ArrayList<>();
    static final List<String> ranges = new ArrayList<>();
    static String redirect;

    static String resolve(String policy, String host, String... ips) throws Exception {
        InetAddress[] answers = new InetAddress[ips.length];
        for (int i = 0; i < ips.length; i++) answers[i] = InetAddress.getByName(ips[i]);
        return MediaHttp.destination(policy, host, name -> {
            if (!host.equals(name)) throw new AssertionError(name);
            return answers;
        });
    }

    static void edges(String policy, String before, String first, String last, String after) throws Exception {
        for (String ip : new String[]{first, last}) {
            String target = MediaHttp.destination(policy, ip, InetAddress::getAllByName);
            if (!InetAddress.getByName(ip).getHostAddress().equals(target)) throw new AssertionError(target);
        }
        for (String ip : new String[]{before, after}) deny(() -> MediaHttp.destination(policy, ip, InetAddress::getAllByName));
    }

    public static void main(String[] args) throws Exception {
        String local = "local-network";
        edges(local, "126.255.255.255", "127.0.0.0", "127.255.255.255", "128.0.0.0");
        edges(local, "9.255.255.255", "10.0.0.0", "10.255.255.255", "11.0.0.0");
        edges(local, "172.15.255.255", "172.16.0.0", "172.31.255.255", "172.32.0.0");
        edges(local, "192.167.255.255", "192.168.0.0", "192.168.255.255", "192.169.0.0");
        edges(local, "169.253.255.255", "169.254.0.0", "169.254.255.255", "169.255.0.0");
        edges(local, "::", "::1", "::1", "::2");
        edges(local, "fbff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "fc00::", "fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "fe00::");
        edges(local, "fe7f:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "fe80::", "febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "fec0::");
        resolve(local, "nas", "10.1.2.3", "192.168.1.20", "169.254.0.1", "fc00::1", "fdff::1", "fe80::1", "febf::1", "::ffff:192.168.1.1");
        deny(() -> resolve(local, "nas"));
        for (String ip : new String[]{"0.0.0.0", "8.8.8.8", "172.15.255.255", "172.32.0.0", "192.169.0.0",
                "169.253.255.255", "100.63.255.255", "100.128.0.0", "::", "2001:db8::1", "fe7f::", "fec0::",
                "ff02::1", "::ffff:8.8.8.8", "::ffff:808:808", "100.64.0.0", "100.127.255.255", "::ffff:6440:1"}) {
            deny(() -> resolve(local, "nas", "127.0.0.1", ip));
        }
        deny(() -> MediaHttp.destination(local, "100.64.0.1", InetAddress::getAllByName));
        if (!"printer.local".equals(resolve(local, "printer.local", "2606:4700:4700::1111"))) throw new AssertionError();
        deny(() -> resolve(local, "notlocal", "2606:4700:4700::1111"));
        String hosts = "hosts:nas.local,*.home.arpa,::1";
        resolve(hosts, "nas.local", "8.8.8.8");
        resolve(hosts, "a.b.home.arpa", "8.8.8.8");
        if (!"::1".equals(resolve(hosts, "[::1]"))) throw new AssertionError();
        deny(() -> resolve(hosts, "home.arpa", "::1"));
        deny(() -> resolve(hosts, "badhome.arpa", "::1"));
        deny(() -> resolve(hosts, "a.nas.local", "::1"));

        String networks = "hosts:100.64.0.0/10,fd00:1::8000/113,media.example,*.home.arpa,192.168.1.20";
        edges(networks, "100.63.255.255", "100.64.0.0", "100.127.255.255", "100.128.0.0");
        edges(networks, "fd00:1::7fff", "fd00:1::8000", "fd00:1::ffff", "fd00:1::1:0");
        MediaHttp.destination(networks, "100.64.0.1", InetAddress::getAllByName);
        MediaHttp.destination(networks, "[::ffff:6440:1]", InetAddress::getAllByName);
        for (String host : new String[]{"media.example", "a.home.arpa"}) {
            if (!host.equals(resolve(networks, host, "8.8.8.8"))) throw new AssertionError(host);
        }
        if (!"100.64.0.1".equals(resolve(networks, "nas", "100.64.0.1", "fd00:1::abcd"))) throw new AssertionError("unpinned");
        deny(() -> resolve(networks, "nas", "100.64.0.1", "8.8.8.8"));
        deny(() -> resolve(networks, "nas", "192.168.1.20"));
        deny(() -> resolve(networks, "nas.local", "8.8.8.8"));
        deny(() -> resolve(networks, "nas"));

        URL.setURLStreamHandlerFactory(protocol -> !protocol.equals("http") && !protocol.equals("https") ? null : new URLStreamHandler() {
            protected URLConnection openConnection(URL url) {
                if (!"https".equals(url.getProtocol())) throw new AssertionError("cleartext proxy not disabled");
                return openConnection(url, Proxy.NO_PROXY);
            }
            protected URLConnection openConnection(URL url, Proxy proxy) {
                if (proxy != Proxy.NO_PROXY) throw new AssertionError();
                opened.add(url.toString());
                return new HttpURLConnection(url) {
                    final boolean ignoresRange = List.of("/live", "/unknown", "/stall", "/short").contains(url.getPath());
                    public boolean usingProxy() { return false; }
                    public void connect() {}
                    public void disconnect() {}
                    public int getResponseCode() {
                        if (getInstanceFollowRedirects()) throw new AssertionError();
                        if (getReadTimeout() != 30000) throw new AssertionError("read deadline");
                        ranges.add(getRequestProperty("Range"));
                        if ("/busy".equals(url.getPath())) return 429;
                        if ("/pinned".equals(url.getPath()) && (!"127.0.0.1".equals(url.getHost()) ||
                                !"[::ffff:127.0.0.1]:8080".equals(getRequestProperty("Host")))) throw new AssertionError(url);
                        if (redirect != null) return 302;
                        return ignoresRange || getRequestProperty("Range") == null ? 200 : 206;
                    }
                    public String getHeaderField(String key) {
                        if ("Accept-Ranges".equalsIgnoreCase(key) && "/short".equals(url.getPath())) return "bytes";
                        if (!ignoresRange && "Content-Range".equalsIgnoreCase(key)) {
                            if ("/missing".equals(url.getPath())) return null;
                            String range = getRequestProperty("Range").substring(6);
                            return "bytes " + range + (range.endsWith("-") ? "9999999" : "") + "/10000000";
                        }
                        if (!"Location".equals(key)) return null;
                        String next = redirect;
                        redirect = null;
                        return next;
                    }
                    public long getContentLengthLong() {
                        if (!ignoresRange) return 2;
                        return "/unknown".equals(url.getPath()) ? -1 : 10000000;
                    }
                    public InputStream getInputStream() {
                        if ("/stall".equals(url.getPath())) return new InputStream() {
                            public int read() throws java.io.IOException { throw new java.net.SocketTimeoutException(); }
                        };
                        if ("/live".equals(url.getPath()) || "/unknown".equals(url.getPath())) {
                            byte[] b = new byte[10000000];
                            for (int i = 0; i < b.length; i++) b[i] = (byte)(i % 251);
                            return new ByteArrayInputStream(b);
                        }
                        return new ByteArrayInputStream(new byte[]{4, 5});
                    }
                };
            }
        });
        URL start = new URL("http://nas.local/a");
        redirect = "http://elsewhere.invalid/b";
        try (MediaHttp media = new MediaHttp(start, hosts, null)) { deny(() -> media.connect(0)); }
        if (opened.size() != 1) throw new AssertionError(opened);
        redirect = "http://8.8.8.8/b";
        try (MediaHttp media = new MediaHttp(new URL("http://127.0.0.1/a"), "local-network", null)) { deny(() -> media.connect(0)); }
        if (opened.size() != 2) throw new AssertionError(opened);
        redirect = "http://m.home.arpa/b";
        try (MediaHttp media = new MediaHttp(start, hosts, Collections.singletonMap("Authorization", "secret"))) {
            deny(() -> media.connect(0));
        }
        if (opened.size() != 3) throw new AssertionError(opened);
        redirect = "https://media.example/b";
        try (MediaHttp media = new MediaHttp(start, hosts, null)) {
            media.connect(0);
            if (!media.encrypted() || media.readAt(0, new byte[2], 0, 2) != 2) throw new AssertionError();
            redirect = "http://nas.local/a";
            try { media.readAt(10, new byte[2], 0, 2); throw new AssertionError("downgrade"); }
            catch (java.io.IOException e) { if (!"SYSTEM_POLICY".equals(media.failure[0])) throw e; }
        }
        if (opened.size() != 7) throw new AssertionError(opened);
        for (String policy : new String[]{local, "hosts:127.0.0.0/8"}) {
            try (MediaHttp media = new MediaHttp(new URL("http://[::ffff:127.0.0.1]:8080/pinned"), policy, null)) {
                int first = ranges.size();
                media.connect(0);
                if (media.getSize() != 10000000 || media.live()) throw new AssertionError("file size");
                if (media.readAt(200, new byte[2], 0, 2) != 2 || media.readAt(0, new byte[2], 0, 2) != 2)
                    throw new AssertionError("seek");
                if (!ranges.subList(first, ranges.size()).equals(List.of("bytes=0-1", "bytes=200-", "bytes=0-")))
                    throw new AssertionError(ranges);
            }
        }
        redirect = "http://100.64.0.1/a";
        try (MediaHttp media = new MediaHttp(new URL("http://media.example/a"), networks, null)) {
            media.connect(0);
            redirect = "http://100.128.0.0/b";
            int count = opened.size();
            try { media.readAt(200, new byte[2], 0, 2); throw new AssertionError("outside network"); }
            catch (java.io.IOException e) { if (!"SYSTEM_POLICY".equals(media.failure[0])) throw e; }
            if (opened.size() != count + 1 || !opened.get(count).equals("http://100.64.0.1/a")) throw new AssertionError(opened);
        }
        try (MediaHttp media = new MediaHttp(new URL("https://media.example/missing"), null, null)) {
            try { media.connect(0); throw new AssertionError("206 without Content-Range"); }
            catch (java.io.IOException expected) {}
        }
        redirect = "https://nas.local/b";
        try (MediaHttp media = new MediaHttp(start, hosts, Collections.singletonMap("Authorization", "secret"))) {
            deny(() -> media.connect(0));
        }
        for (String url : new String[]{"http://nas.local/live", "https://media.example/unknown"}) {
            int before = opened.size(), wrap = 8 << 20;
            try (MediaHttp media = new MediaHttp(new URL(url), hosts, null)) {
                media.connect(0);
                byte[] b = new byte[33];
                try (android.media.MediaDataSource head = media.head()) {
                    if (head.readAt(0, b, 1, 32) != 32 || b[32] != 31) throw new AssertionError("probe");
                }
                for (int pos : new int[]{0, 12345, 3, wrap + 12000, wrap - 5000, 12032}) {
                    if (media.readAt(pos, b, 1, 32) != 32) throw new AssertionError("short read");
                    for (int i = 0; i < 32; i++) if (b[i+1] != (byte)((pos+i)%251)) throw new AssertionError(pos);
                }
                try { media.readAt(12031, b, 0, 1); throw new AssertionError("evicted"); }
                catch (java.io.IOException expected) {}
            }
            if (opened.size() != before + 1) throw new AssertionError(opened);
        }
        android.content.Context ctx = new android.content.Context();
        ctx.getPackageManager().info.metaData = new android.os.Bundle() {
            @Override public String getString(String key) {
                if (!"android.cleartextMedia".equals(key)) throw new AssertionError(key);
                return hosts;
            }
        };
        CompletableFuture<Integer> ready = new CompletableFuture<>();
        redirect = "https://media.example/b";
        LapisAudio.openAudioPlayer(ctx, start.toString(), null, (id, code, message) -> ready.complete(id));
        int id = ready.get(5, TimeUnit.SECONDS);
        if (LapisAudio.progress(id)[4] != 2) throw new AssertionError("not reporting the final protocol");
        LapisAudio.closePlayer(ctx, id);
        int before = opened.size();
        String from = "https://one.example/a";
        redirect = "https://media.example/b";
        CompletableFuture<String> denied = new CompletableFuture<>();
        LapisAudio.openAudioPlayer(ctx, from, Collections.singletonMap("Authorization", "secret"),
                (i, code, message) -> denied.complete(code));
        if (!"SYSTEM_POLICY".equals(denied.get(5, TimeUnit.SECONDS)) || opened.size() != before + 1)
            throw new AssertionError("cross-origin headers");
        redirect = "https://media.example/b";
        CompletableFuture<Integer> redirected = new CompletableFuture<>();
        LapisAudio.openAudioPlayer(ctx, from, null, (i, code, message) -> redirected.complete(i));
        id = redirected.get(5, TimeUnit.SECONDS);
        MediaPlayer mp = MediaPlayer.ONE;
        if (id < 0 || !"media.example".equals(mp.address.getHost()) || !"/b".equals(mp.address.getPath()) ||
                !"0".equals(mp.headers.get("android-allow-cross-domain-redirect")) || opened.size() != before + 3 ||
                !ranges.subList(before, ranges.size()).equals(Collections.nCopies(3, "bytes=0-1")))
            throw new AssertionError("redirected probe");
        LapisAudio.closePlayer(ctx, id);
        CompletableFuture<Integer> shortStream = new CompletableFuture<>();
        LapisAudio.openAudioPlayer(ctx, "https://media.example/short", null, (i, code, message) -> shortStream.complete(i));
        id = shortStream.get(5, TimeUnit.SECONDS);
        var input = MediaPlayer.ONE.input;
        if (input.getSize() != -1 || LapisAudio.progress(id)[1] != -1 || !LapisAudio.seek(id, 1).startsWith("UNSUPPORTED_OPTION:"))
            throw new AssertionError("200 with length");
        if (input.readAt(0, new byte[2], 0, 2) != 2) throw new AssertionError("stream data");
        try { input.readAt(2, new byte[1], 0, 1); throw new AssertionError("early EOF"); }
        catch (java.io.IOException expected) {}
        if (!LapisAudio.playerStatus(id).startsWith("failed:INTERNAL:") || opened.size() != before + 4)
            throw new AssertionError("truncated stream");
        LapisAudio.closePlayer(ctx, id);
        CompletableFuture<String> busy = new CompletableFuture<>();
        LapisAudio.openAudioPlayer(ctx, "https://media.example/busy", null, (i, code, message) -> busy.complete(code + ":" + message));
        if (!busy.get(5, TimeUnit.SECONDS).matches("INTERNAL:.*429.*")) throw new AssertionError("HTTP status");
        CompletableFuture<Integer> stall = new CompletableFuture<>();
        LapisAudio.openAudioPlayer(ctx, "https://media.example/stall", null, (i, code, message) -> stall.complete(i));
        id = stall.get(5, TimeUnit.SECONDS);
        try { LapisAudio.player(id).current.source.readAt(0, new byte[1], 0, 1); throw new AssertionError("timeout"); }
        catch (java.io.IOException expected) {}
        if (!LapisAudio.playerStatus(id).startsWith("failed:TIMED_OUT:") ||
                !LapisAudio.play(ctx, id).startsWith("TIMED_OUT:")) throw new AssertionError("timeout code");
        LapisAudio.closePlayer(ctx, id);
        System.out.println("checked");
    }
}
