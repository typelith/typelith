package android.os;

import java.util.concurrent.LinkedBlockingQueue;

/** As much of the real one as `thread: "main"` needs: a thread that runs what a Handler is given. */
public final class Looper {
    private static final Looper MAIN = new Looper();
    final LinkedBlockingQueue<Runnable> queue = new LinkedBlockingQueue<>();

    private Looper() {
        Thread t = new Thread(() -> {
            try {
                while (true) queue.take().run();
            } catch (InterruptedException e) {
                // the end
            }
        }, "main of Android");
        t.setDaemon(true);
        t.start();
    }

    public static Looper getMainLooper() { return MAIN; }
}
