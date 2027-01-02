package lith.lapis;

import java.util.concurrent.atomic.AtomicInteger;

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
     * False once a {@code lith:ffi} callback's program or Worker has ended or closed it: every proxy call
     * (including {@link Object#hashCode()}) goes through {@code lith.ffi.Callback.invoke}, which throws
     * {@link IllegalStateException} after the callback is removed from the native registry.
     */
    static boolean isAlive(Object listener) {
        try {
            listener.hashCode();
            return true;
        } catch (IllegalStateException e) {
            return false;
        }
    }

    /**
     * Runs {@code call} against a listener proxy, returning {@code false} if its program or Worker has ended
     * or closed it (signalled by {@link IllegalStateException} from {@code lith.ffi.Callback.invoke}).
     */
    static boolean notify(Runnable call) {
        try {
            call.run();
            return true;
        } catch (IllegalStateException e) {
            return false;
        }
    }
}
