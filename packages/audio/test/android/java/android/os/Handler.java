package android.os;

/** Posts run immediately unless a test holds worker tasks or advances a timer itself. */
public class Handler {
    private final Looper looper;
    public Handler(Looper looper) { this.looper = looper; }
    public Looper getLooper() { return looper; }
    public static java.util.Queue<Runnable> worker;
    public static java.util.concurrent.BlockingQueue<Runnable> network;
    private static final Thread main = Thread.currentThread();
    public boolean post(Runnable r) {
        if (network != null && Thread.currentThread() != main) return network.add(r);
        if (worker != null && looper != null) return worker.add(r);
        r.run();
        return true;
    }
    public static Runnable delayed;
    public boolean postDelayed(Runnable r, long ms) { delayed = r; return true; }
    public void removeCallbacksAndMessages(Object token) {}
}
