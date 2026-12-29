package lith.lapis;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Arrays;
import java.util.List;

/** Run by ../../../../../android-records.test.mjs; prints one line per case. */
final class RecordsMain {
    interface Work { void run() throws IOException; }

    static String outcome(Work work) {
        try {
            work.run();
            return "ok";
        } catch (IOException e) {
            return "thrown";
        }
    }

    static void allow(File file, String mode) throws IOException {
        Files.setPosixFilePermissions(file.toPath(), PosixFilePermissions.fromString(mode));
    }

    public static void main(String[] args) throws Exception {
        File dir = Files.createTempDirectory("records").toFile(), file = new File(dir, "log");
        System.out.println("none " + LapisRecords.read(file));
        // id, time, title, an empty body, no channel, an action: as saveAlarm writes them
        List<String> alarm = Arrays.asList("a", "12", "Title", "", "\\0", "ok\tOK");
        LapisRecords.write(file, alarm);
        System.out.println("empty body " + LapisRecords.read(file).equals(alarm));
        LapisRecords.write(file, Arrays.asList("x", ""));
        System.out.println("empty end " + LapisRecords.read(file).size());
        LapisRecords.write(file, Arrays.asList());
        System.out.println("no lines " + LapisRecords.read(file).size());

        LapisRecords.write(file, Arrays.asList("1\tone", "2\ttwo"));
        allow(dir, "r-x------");
        System.out.println("full disk: append " + outcome(() -> LapisRecords.append(file, "3\tthree")) + ", remove " + outcome(() -> LapisRecords.removeStartingWith(file, "1\t"))
            + ", delete " + outcome(() -> LapisRecords.delete(file)));
        allow(dir, "rwx------");
        System.out.println("kept " + LapisRecords.read(file).size());

        allow(file, "---------");
        System.out.println("unreadable: read " + outcome(() -> LapisRecords.read(file)) + ", append " + outcome(() -> LapisRecords.append(file, "3\tthree")));
        allow(file, "rw-------");
        System.out.println("kept " + LapisRecords.read(file).size());

        File taken = new File(dir, "taken");
        Files.createDirectories(taken.toPath().resolve("child"));
        System.out.println("no rename: write " + outcome(() -> LapisRecords.write(taken, alarm)) + ", left over " + new File(dir, "taken.tmp").exists());
        LapisRecords.removeStartingWith(file, "1\t");
        LapisRecords.append(file, "3\tthree");
        System.out.println("after all " + LapisRecords.read(file).toString().replace('\t', ' '));
        LapisRecords.delete(file);
        System.out.println("twice " + outcome(() -> LapisRecords.delete(file)));
    }
}
