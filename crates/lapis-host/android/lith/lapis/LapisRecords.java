package lith.lapis;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * The lines of a small file of the application: what LapisReceiver must still have after the process is gone. Whatever cannot be read,
 * written or deleted is thrown, and leaves the file as it was: an unread file is not an empty one. The callers hold the lock.
 */
final class LapisRecords {
    private LapisRecords() {}

    /** No file: no lines. An empty line is a line. */
    static List<String> read(File file) throws IOException {
        String text;
        try {
            text = new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
        } catch (NoSuchFileException e) {
            return new ArrayList<>();
        }
        List<String> lines = new ArrayList<>(Arrays.asList(text.split("\n", -1)));
        if (lines.get(lines.size() - 1).isEmpty()) lines.remove(lines.size() - 1); // the end of the last one
        return lines;
    }

    static void write(File file, List<String> lines) throws IOException {
        StringBuilder text = new StringBuilder();
        for (String line : lines) text.append(line).append('\n');
        File staged = new File(file.getPath() + ".tmp");
        try {
            try (FileOutputStream out = new FileOutputStream(staged)) {
                out.write(text.toString().getBytes(StandardCharsets.UTF_8));
                out.getFD().sync(); // or a power cut may leave the new name on an empty file
            }
            Files.move(staged.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) {
            staged.delete();
            throw e;
        }
    }

    static void append(File file, String line) throws IOException {
        List<String> lines = read(file);
        lines.add(line);
        write(file, lines);
    }

    static void removeStartingWith(File file, String prefix) throws IOException {
        List<String> lines = read(file);
        if (lines.removeIf(line -> line.startsWith(prefix))) write(file, lines);
    }

    static void delete(File file) throws IOException {
        Files.deleteIfExists(file.toPath());
    }

    /** A field of a line that has several: no tab, no end of a line; null has a sign of its own. */
    static String escape(String s) {
        if (s == null) return "\\0";
        return s.replace("\\", "\\\\").replace("\t", "\\t").replace("\n", "\\n").replace("\r", "\\r");
    }

    static String unescape(String s) {
        if ("\\0".equals(s)) return null;
        StringBuilder out = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\' && i + 1 < s.length()) {
                char n = s.charAt(++i);
                if (n == 't') out.append('\t');
                else if (n == 'n') out.append('\n');
                else if (n == 'r') out.append('\r');
                else out.append(n);
            } else {
                out.append(c);
            }
        }
        return out.toString();
    }
}
