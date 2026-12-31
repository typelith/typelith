package lith.lapis;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;

/** Run by ../../../../../android-records.test.mjs; prints one line per case. */
final class DeliveriesMain {
    interface Heard { void on(String id, String text); }

    static String shown(String[] lines) { return Arrays.toString(lines).replace("\t", "|"); }

    public static void main(String[] args) throws Exception {
        File dir = Files.createTempDirectory("deliveries").toFile(), file = new File(dir, "log");
        LapisDeliveries<Heard> deliveries = new LapisDeliveries<>("log");
        // the bytes that the version before this class left on the disk
        Files.write(file.toPath(), "d1\tn3\tapprove\t\\0\nd2\tn3\treply\ta\\tb\\nc\\\\\n".getBytes(StandardCharsets.UTF_8));
        System.out.println("old " + shown(deliveries.pending(dir)));
        deliveries.ack(dir, "d1");
        deliveries.ack(dir, "d");
        deliveries.ack(dir, null);
        System.out.println("acked " + shown(deliveries.pending(dir)));

        String[] id = new String[1];
        int first = deliveries.add((i, text) -> System.out.println("first " + text));
        int second = deliveries.add((i, text) -> { id[0] = i; System.out.println("second " + text); });
        deliveries.remove(first);
        deliveries.record(dir, (l, i) -> l.on(i, "x"), "n", null, "a\tb\nc\\");
        String text = new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
        System.out.println("new " + text.substring(text.indexOf('\n') + 1).replace(id[0], "ID").replace("\t", "|").trim());
        System.out.println("kept " + new LapisDeliveries<Heard>("log").pending(dir).length);

        // a directory in the place of the file: it cannot be read
        Files.delete(file.toPath());
        Files.createDirectory(file.toPath());
        deliveries.record(dir, (l, i) -> l.on(i, "still"), "n");
        deliveries.remove(second);
        deliveries.record(dir, (l, i) -> l.on(i, "nobody"), "n");
    }
}
