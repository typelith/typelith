package android.util;

public final class Log {
    public static volatile String said;

    public static int w(String tag, String message) {
        said = message;
        return 0;
    }
}
