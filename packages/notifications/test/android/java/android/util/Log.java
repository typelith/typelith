package android.util;

public final class Log {
    public static int e(String tag, String message, Throwable error) { System.out.println("log " + message); return 0; }
}
