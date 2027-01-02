package org.example.words;

/** Goes through the words of a text. The methods that change one are for a class that extends this one. */
public class Words {
    public static final int LIMIT = 100;
    /** How many texts were read, by all objects. */
    public static int read;
    public final String separator;
    public int found;

    public Words(String separator) {
        this.separator = separator;
    }

    /** What becomes of a word; null leaves it out. */
    protected String change(String word, int index) {
        return word.toUpperCase();
    }

    /** Waits for the listener after each word, and stops when it says so. */
    public String join(String text, Listener listener) {
        read++;
        StringBuilder out = new StringBuilder();
        for (String word : text.split(separator)) {
            String changed = change(word, found++);
            if (changed == null) continue;
            out.append(out.length() == 0 ? "" : separator).append(changed);
            if (listener != null && !listener.more(changed, out.length())) break;
        }
        return out.toString();
    }

    public String join(String text) {
        return join(text, null);
    }

    public interface Listener {
        boolean more(String word, long length);

        default String name() {
            return "a listener without a name";
        }
    }
}
