package lith.lapis;

import java.util.ArrayDeque;
import java.util.concurrent.CountDownLatch;

/** Drives MainCall with a main thread the test holds back. */
public final class MainCallMain {
    private static final ArrayDeque<Runnable> queue = new ArrayDeque<>();
    private static int calls;

    public static void main(String[] args) throws Exception {
        System.out.println("prompt " + MainCall.run(Runnable::run, () -> calls++, 1000) + " " + calls);

        boolean late = MainCall.run(queue::add, () -> calls++, 20);
        queue.remove().run();
        System.out.println("late " + late + " " + calls);

        Thread.currentThread().interrupt();
        boolean interrupted = MainCall.run(queue::add, () -> calls++, 1000);
        queue.remove().run();
        System.out.println("interrupted " + interrupted + " " + calls + " " + Thread.interrupted());

        // Begun before the time was up, ended after it: it was made.
        CountDownLatch begun = new CountDownLatch(1);
        boolean slow = MainCall.run(r -> {
            new Thread(r).start();
            try { begun.await(); } catch (InterruptedException e) { throw new AssertionError(e); }
        }, () -> {
            begun.countDown();
            try { Thread.sleep(100); } catch (InterruptedException e) { throw new AssertionError(e); }
            calls++;
        }, 10);
        System.out.println("slow " + slow + " " + calls);

        try {
            MainCall.run(Runnable::run, () -> { throw new IllegalStateException("no window"); }, 1000);
        } catch (IllegalStateException e) {
            System.out.println("failed " + e.getMessage());
        }
    }
}
