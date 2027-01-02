package lith.lapis;

import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

/**
 * Ownership tokens and listener liveness checks shared by firmware classes.
 * Hosts guard the current owner and the corresponding Android operation with the same lock.
 */
final class LapisOwner<T> {
    private static final AtomicInteger next = new AtomicInteger(1);

    static int nextToken() {
        return next.getAndUpdate(n -> n == Integer.MAX_VALUE ? 1 : n + 1);
    }

    final int token = nextToken();
    final T value;

    LapisOwner(T value) { this.value = value; }

    static boolean owns(LapisOwner<?> current, int token) {
        return current != null && current.token == token;
    }

    /**
     * False once the program or Worker of a {@code lith:ffi} callback has ended or closed it. Its own methods then do nothing when they
     * are {@code void}, so this asks for one without a function of the program: that throws {@link IllegalStateException}.
     */
    static boolean isAlive(Object listener) {
        try {
            listener.hashCode();
            return true;
        } catch (IllegalStateException e) {
            return false;
        }
    }

    /** Calls a listener; false when nobody listens any more. */
    static <T> boolean notify(T listener, Consumer<T> call) {
        if (!isAlive(listener)) return false;
        call.accept(listener);
        return true;
    }
}
