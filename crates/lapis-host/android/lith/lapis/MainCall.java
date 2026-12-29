package lith.lapis;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * A call another thread waits for. Its answer is what happened: a call reported as not made is never made later. One that has begun is
 * waited for without a limit, so it must never wait for the calling thread: the calls of {@link LapisWindow} only set state and flags.
 */
final class MainCall {
    private static final int WAITING = 0, TAKEN = 1, DROPPED = 2;

    private MainCall() {}

    /** Runs {@code r} on {@code main} and waits for its end; false when it had not begun in time, or the wait was interrupted before. */
    static boolean run(Executor main, Runnable r, long millis) {
        AtomicInteger state = new AtomicInteger(WAITING);
        CountDownLatch done = new CountDownLatch(1);
        RuntimeException[] failed = new RuntimeException[1];
        main.execute(() -> {
            if (!state.compareAndSet(WAITING, TAKEN)) return;
            try {
                r.run();
            } catch (RuntimeException e) {
                failed[0] = e;
            } finally {
                done.countDown();
            }
        });
        boolean interrupted = false;
        try {
            boolean ended = false;
            try {
                ended = done.await(millis, TimeUnit.MILLISECONDS);
            } catch (InterruptedException e) {
                interrupted = true;
            }
            if (!ended && state.compareAndSet(WAITING, DROPPED)) return false;
            while (!ended) {
                try {
                    done.await();
                    ended = true;
                } catch (InterruptedException e) {
                    interrupted = true;
                }
            }
        } finally {
            if (interrupted) Thread.currentThread().interrupt();
        }
        if (failed[0] != null) throw failed[0];
        return true;
    }
}
