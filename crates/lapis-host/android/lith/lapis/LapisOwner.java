package lith.lapis;

import java.util.concurrent.atomic.AtomicInteger;

/** Hosts guard the current owner and the corresponding Android operation with the same lock. */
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
}
