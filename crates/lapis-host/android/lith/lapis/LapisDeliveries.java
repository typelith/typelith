package lith.lapis;

import android.util.Log;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.UUID;
import java.util.function.BiConsumer;

/**
 * What Android tells the application, for a program that may not run yet: each delivery is a line of a file until the program acks it.
 * A line is the id of the delivery and its fields, escaped, with tabs between them. An update of the application finds the lines of
 * the version before it, so they stay as they are.
 */
final class LapisDeliveries<L> {
    private final String name;
    private final LinkedHashMap<Integer, L> listeners = new LinkedHashMap<>();
    private int next = 1;

    LapisDeliveries(String name) { this.name = name; }

    synchronized int add(L listener) {
        listeners.put(next, listener);
        return next++;
    }

    synchronized void remove(int token) { listeners.remove(token); }

    /** Every line that is not acked yet. */
    synchronized String[] pending(File dir) throws IOException {
        return LapisRecords.read(new File(dir, name)).toArray(new String[0]);
    }

    synchronized void ack(File dir, String id) throws IOException {
        if (id != null) LapisRecords.removeStartingWith(new File(dir, name), LapisRecords.escape(id) + "\t");
    }

    void record(File dir, BiConsumer<L, String> tell, String... fields) {
        String id = UUID.randomUUID().toString();
        StringBuilder row = new StringBuilder(LapisRecords.escape(id));
        for (String field : fields) row.append('\t').append(LapisRecords.escape(field));
        List<L> snap;
        synchronized (this) {
            try {
                LapisRecords.append(new File(dir, name), row.toString());
            } catch (IOException e) {
                // Who listens now still hears of it; it does not come again after a restart
                Log.e("lith", "a delivery could not be kept", e);
            }
            snap = new ArrayList<>(listeners.values());
        }
        for (L listener : snap) tell.accept(listener, id);
    }
}
