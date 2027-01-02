package org.example.words;

import java.io.IOException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;

/** What the edge cases of tests/jni/cases.ts need and Java itself does not have. */
public class Cases {
    public boolean z = true;
    public byte b = -1;
    public char c = '\u00e9';
    public short s = -2;
    public int i = -3;
    public long j = Long.MIN_VALUE;
    public float f = 0.5f;
    public double d = -0.0;
    public String text;

    public static String all(boolean z, byte b, char c, short s, int i, long j, float f, double d, String text) {
        return z + " " + b + " " + c + " " + s + " " + i + " " + j + " " + f + " " + d + " " + text;
    }

    public static String overload(int value) { return "int"; }
    public static String overload(long value) { return "long"; }
    public static String overload(Object value) { return value == null ? "null" : value.getClass().getName(); }

    public static int[][] table(int[][] of) {
        for (int[] row : of) for (int i = 0; i < row.length; i++) row[i] *= 2;
        return of;
    }

    /** Every kind of argument and result goes through a function of the program. */
    public interface Everything {
        boolean z(boolean v);
        byte b(byte v);
        char c(char v);
        short s(short v);
        int i(int v);
        long j(long v);
        float f(float v);
        double d(double v);
        String text(String v);
        int[] array(int[] v);
        Integer boxed(Integer v);
    }

    public static String through(Everything e) {
        return all(e.z(true), e.b((byte) -128), e.c('\u4e2d'), e.s((short) 32767), e.i(Integer.MIN_VALUE), e.j(Long.MAX_VALUE), e.f(1.5f), e.d(1e300), e.text("text"))
                + " " + e.array(new int[] {1, 2, 3}).length + " " + e.boxed(null);
    }

    /** A class whose constructor calls a method that can be overridden. */
    public abstract static class Early {
        public final String first;
        protected Early(long a, double b, String c) { first = describe(a, b, c); }
        protected abstract String describe(long a, double b, String c);
        public final String fixed() { return "fixed"; }
        String hidden() { return "hidden"; }
        public Object self() { return this; }
    }

    public interface Work { int run(int n) throws IOException; }

    /** An interface that inherits default methods with arguments and void return. */
    public interface Base {
        default String greet(String who, int times) { return who + "x" + times; }
        default void noop(Object arg) {}
    }
    public interface Derived extends Base {
        int value();
    }

    /** Runs work on a new thread and waits for it, whatever this thread is. */
    public static int elsewhere(Work work, int n) throws Exception {
        FutureTask<Integer> task = new FutureTask<>(() -> work.run(n));
        new Thread(task, "elsewhere").start();
        try {
            return task.get();
        } catch (ExecutionException e) {
            throw e.getCause() instanceof Exception ? (Exception) e.getCause() : e;
        }
    }

    /** Runs work on a new thread and does not wait for it. */
    public static void later(Work work, int n, int ms) {
        Thread t = new Thread(() -> {
            try {
                Thread.sleep(ms);
                work.run(n);
            } catch (Exception e) {
                System.out.println("later: " + e);
            }
        }, "later");
        t.setDaemon(true);
        t.start();
    }

    /** What a call of closed work gives Java. */
    public static String attempt(Work work) {
        try {
            return "result " + work.run(1);
        } catch (Throwable t) {
            return t.toString();
        }
    }

    public static int deep(int n) { return n == 0 ? 0 : 1 + deep(n - 1); }

    public static String thread() { return Thread.currentThread().getName(); }
}
