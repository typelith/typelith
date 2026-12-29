package lith.lapis;

import android.view.inputmethod.EditorInfo;

/** Run by ../../../input-connection.test.mjs: what the kernel hears while the keyboard is changed. */
final class InputMain {
    private static int open;

    private static boolean told(long ptr, String what) {
        System.out.println(ptr == 0 ? what + " (lost)" : what);
        return ptr != 0;
    }

    // The natives of LapisInput.
    static boolean editor(long ptr, int[] out) { return true; }
    static boolean compose(long ptr, String text, int cursor, boolean commit) { return told(ptr, "compose " + text); }
    static boolean finish(long ptr) { return told(ptr, "finish"); }
    static boolean batch(long ptr, int op) {
        if (ptr != 0) open = Math.max(0, open + op);
        return told(ptr, "batches " + open) && open > 0;
    }

    public static void main(String[] args) {
        LapisSurfaceView v = new LapisSurfaceView();
        LapisInput old = LapisInput.create(v, new EditorInfo());
        LapisInput.create(v, new EditorInfo()); // Android 15 makes one more and drops it
        old.beginBatchEdit();
        old.setComposingText("hel", 1);
        LapisInput next = LapisInput.create(v, new EditorInfo());
        System.out.println("- the old one closes");
        old.closeConnection();
        System.out.println("- the new one");
        next.beginBatchEdit();
        next.setComposingText("p", 1);
        System.out.println("- the old one, late");
        old.endBatchEdit();
        old.closeConnection();
        System.out.println("- the new one");
        next.endBatchEdit();
        next.endBatchEdit();
    }
}
