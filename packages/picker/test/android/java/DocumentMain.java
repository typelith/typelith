import android.content.Context;
import android.net.Uri;
import android.util.Log;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import lith.lapis.LapisDocument;

/**
 * Run by ../../android-document.test.mjs. One save per argument over a document that holds "the old text"; prints what each left behind.
 * "kill" [place] [directory] saves and dies there; "next" [directory] is the start of the application after that, which saves another document.
 */
public final class DocumentMain {
    static String[] save(Context ctx, Path file) throws Exception {
        LapisDocument document = LapisDocument.at(ctx, Uri.parse(file.toString()));
        document.write("something new".getBytes());
        CompletableFuture<String> done = new CompletableFuture<>();
        document.commit((chunk, code, message) -> done.complete(code + "|" + message));
        return done.get().split("\\|", 2);
    }

    static File[] saves(Context ctx) {
        File[] saves = new File(ctx.getNoBackupFilesDir(), "lith-saves").listFiles();
        return saves == null ? new File[0] : saves;
    }

    /** The contents of the copies, each "and told" when `message` names its path. */
    static String kept(Context ctx, String message) throws Exception {
        StringBuilder kept = new StringBuilder();
        for (File f : saves(ctx)) {
            if (f.getName().endsWith(".about")) continue;
            kept.append(" kept [").append(Files.readString(f.toPath())).append(message.contains(f.getPath()) ? "] and told" : "]");
        }
        return kept.toString();
    }

    /**
     * Releases a document while its provider keeps the reader waiting: in "open", which nothing ends but the provider; in a "read" that ends
     * when another thread closes the stream, as Android's do; in a "wait" that ends when its thread is interrupted. Prints what the caller hears.
     */
    static void cancel(String where) throws Exception {
        CountDownLatch waiting = new CountDownLatch(1), answer = new CountDownLatch(1), closed = new CountDownLatch(1);
        Context ctx = new Context(Files.createTempDirectory("cache").toFile());
        ctx.resolver.slow = () -> {
            if (where.equals("open")) { waiting.countDown(); uninterrupted(answer); }
            return new InputStream() {
                @Override public int read() { throw new AssertionError("one byte at a time"); }

                @Override public int read(byte[] to, int from, int count) throws IOException {
                    waiting.countDown();
                    if (where.equals("read")) uninterrupted(closed);
                    else try { Thread.sleep(60_000); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
                    throw new IOException("ended");
                }

                @Override public void close() { closed.countDown(); }
            };
        };
        LapisDocument document = LapisDocument.at(ctx, Uri.parse("slow"));
        CompletableFuture<String> said = new CompletableFuture<>();
        LapisDocument.Callback last = (chunk, code, message) -> said.complete(code + (Thread.currentThread().isInterrupted() ? " interrupted" : ""));
        if (where.equals("open")) document.open(last);
        else document.open((chunk, code, message) -> document.read(8, last));
        waiting.await();
        long start = System.nanoTime();
        document.release();
        boolean atOnce = System.nanoTime() - start < 1_000_000_000L;
        answer.countDown();
        String code = said.get(10, TimeUnit.SECONDS);
        System.out.println(where + " " + code + " at once " + atOnce + " closed " + closed.await(10, TimeUnit.SECONDS));
    }

    static void uninterrupted(CountDownLatch latch) {
        while (true) try { latch.await(); return; } catch (InterruptedException e) { /* a provider in another process does not see it */ }
    }

    static byte[] call(java.util.function.Consumer<LapisDocument.Callback> start) throws Exception {
        CompletableFuture<byte[]> result = new CompletableFuture<>();
        start.accept((chunk, code, message) -> {
            if (code == null) result.complete(chunk);
            else result.completeExceptionally(new IOException(message));
        });
        return result.get(5, TimeUnit.SECONDS);
    }

    static void ranges(boolean seekable, boolean online) throws Exception {
        Path file = Files.createTempFile("ranges", ".txt");
        Files.writeString(file, "abcdef");
        Context ctx = new Context(file.getParent().toFile());
        ctx.resolver.sized = seekable;
        ctx.resolver.online = online;
        LapisDocument doc = LapisDocument.at(ctx, Uri.parse(file.toString()));
        ByteBuffer stat = ByteBuffer.wrap(call(doc::stat));
        System.out.println(stat.getLong() + " " + stat.getLong());
        if (seekable) {
            System.out.println(new String(call(done -> doc.readAt(4, 5, done))) + new String(call(done -> doc.readAt(1, 2, done))));
            System.out.println(call(done -> doc.readAt(0, Integer.MAX_VALUE, done)).length); // a whole large file is asked for
        }
        doc.release();
        if (!online) return;
        for (int i = 0; i < 100 && !ctx.resolver.descriptor.closed; i++) Thread.sleep(10);
        if (!ctx.resolver.descriptor.closed) throw new AssertionError("descriptor leaked");
    }

    public static void main(String[] args) throws Exception {
        if (args[0].equals("ranges")) { ranges(true, true); ranges(false, true); ranges(false, false); return; }
        if (args[0].equals("cancel")) {
            for (int i = 1; i < args.length; i++) cancel(args[i]);
            return;
        }
        if (args[0].equals("kill")) {
            Path dir = Path.of(args[2]), file = dir.resolve("document");
            Files.createDirectories(dir.resolve("cache"));
            Files.writeString(file, "the old text");
            Context ctx = new Context(dir.resolve("cache").toFile());
            ctx.resolver.killAt = args[1];
            save(ctx, file);
        } else if (args[0].equals("next")) {
            Path dir = Path.of(args[1]), other = dir.resolve("other");
            Files.writeString(other, "another text");
            Context ctx = new Context(dir.resolve("cache").toFile());
            Files.writeString(new File(ctx.getNoBackupFilesDir(), "lith-saves/save-1.part").toPath(), "half a co");
            save(ctx, other);
            long end = System.nanoTime() + 20_000_000_000L;
            while (saves(ctx).length > 0 && Log.said == null && System.nanoTime() < end) Thread.sleep(5);
            System.out.println("[" + Files.readString(dir.resolve("document")) + "] [" + Files.readString(other) + "]" + kept(ctx, String.valueOf(Log.said)));
        } else for (String how : args) {
            Path file = Files.createTempFile("document", null), cache = Files.createTempDirectory("cache");
            Files.writeString(file, how.startsWith("new") ? "" : "the old text");
            Context ctx = new Context(cache.toFile());
            if (how.equals("full")) ctx.resolver.failures = 1;
            if (how.equals("dead")) ctx.resolver.failures = 2;
            if (how.equals("offline") || how.equals("new") || how.equals("new-unsized")) ctx.resolver.online = false;
            if (how.equals("new-unsized")) ctx.resolver.sized = false;
            if (how.endsWith("write-only")) ctx.resolver.readable = false;
            String[] result = save(ctx, file);
            System.out.println(how + " " + result[0] + " [" + Files.readString(file) + "] cache " + cache.toFile().list().length + kept(ctx, result[1]));
        }
    }
}
