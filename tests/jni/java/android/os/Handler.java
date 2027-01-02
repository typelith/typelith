package android.os;

public class Handler {
    private final Looper looper;

    public Handler(Looper looper) { this.looper = looper; }

    public final boolean post(Runnable r) { return looper.queue.offer(r); }
}
