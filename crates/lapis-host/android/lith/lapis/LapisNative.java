package lith.lapis;

import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.HapticFeedbackConstants;

import android.view.Surface;

/**
 * The Lapis Android Surface Kernel's natives. The kernel's {@code JNI_OnLoad}
 * (crates/lapis-host/src/android/jni.rs) registers every method below with RegisterNatives, so
 * no {@code Java_*} symbol is exported; names and signatures must match its table exactly.
 * All calls are made on the UI thread (OS Main) unless noted.
 */
final class LapisNative {
    private LapisNative() {}

    /** Starts the UI worker (T1, an 8 MiB pthread running lith_ts_main). 0 ok, 1 already running, negative on error. */
    static native int nativeStart();

    /** Run one named entry synchronously on the job's own 8 MiB worker. */
    static native int nativeTask(String name);

    static native long nativeSurfaceCreated(Surface surface, android.view.View view);

    static native void nativeSurfaceChanged(Surface surface, int format, int width, int height);

    /** Returns only after the kernel released the window (bounded wait for the render worker). */
    static native void nativeSurfaceDestroyed(long ptr);

    static final int RESUMED = 0, PAUSED = 1, STOPPED = 2, DESTROYED = 3;

    static native void nativeLifecycle(int state);

    /** See {@link LapisSurfaceView#sendMetrics}: 15 floats, pixels unless noted. */
    static native void nativeMetrics(float[] values);

    /** {@code LocaleList.getDefault().toLanguageTags()}. */
    static native void nativeLocale(String tags);

    /** The IME's bottom inset in pixels, every WindowInsetsAnimation frame and when settled. */
    static native void nativeImeInset(float bottomPx);

    /** Floats per pointer in {@link #nativeMotion}'s array: id, x, y, pressure, touchMajor. */
    static final int STRIDE = 5;
    static final int MAX_POINTERS = 32;

    static native void nativeMotion(long timeNs, int action, int actionIndex, int toolType, int buttons, int meta, int count, float[] data);

    static native void nativeScroll(float x, float y, float hscroll, float vscroll, int meta);

    /** True when the kernel consumed the key (a window is open and the key maps). */
    static native boolean nativeKey(long ptr, int action, int keyCode, int unicode, int meta, int repeat);

    /** Begin, progress, cancel, commit or discrete invoke. */
    static native boolean nativeBack(int phase, float progress, int edge);

    private static native void nativeMenuResult(long session, int request, int row);

    private static volatile android.os.Handler main;
    private static volatile boolean exiting;

    /** Lazy so loading the class for RegisterNatives never fails if Looper is not ready yet. */
    private static android.os.Handler main() {
        android.os.Handler h = main;
        if (h == null) {
            android.os.Looper looper = android.os.Looper.getMainLooper();
            if (looper == null) return null;
            main = h = new android.os.Handler(looper);
        }
        return h;
    }

    /** Runs a queued native callback on the main (UI) thread. */
    private static native void nativeRun(long token);

    /** Posts {@code token} to the Android main Looper for {@link #nativeRun}. */
    static boolean post(long token) {
        if (exiting) return false;
        android.os.Handler h = main();
        return h != null && h.post(() -> {
            if (!exiting) nativeRun(token);
        });
    }

    /** From the kernel on Main. */
    static void colorScheme(int dark) {
        LapisWindow.colorScheme(dark != 0);
    }

    // No override flags. View respects system haptic preferences and hardware.
    static void haptic(int kind) {
        LapisActivity a = activity;
        if (a == null || a.isFinishing() || a.isDestroyed() || !a.hasWindowFocus()
                || !android.animation.ValueAnimator.areAnimatorsEnabled()) return;
        int feedback;
        switch (kind) {
            case 0: feedback = HapticFeedbackConstants.CLOCK_TICK; break;
            case 1: feedback = HapticFeedbackConstants.CONTEXT_CLICK; break;
            case 2: feedback = HapticFeedbackConstants.VIRTUAL_KEY; break;
            case 3: feedback = HapticFeedbackConstants.LONG_PRESS; break;
            case 4:
            case 6:
                if (android.os.Build.VERSION.SDK_INT < 30) return;
                feedback = kind == 4 ? HapticFeedbackConstants.CONFIRM : HapticFeedbackConstants.REJECT;
                break;
            case 5:
                if (android.os.Build.VERSION.SDK_INT < 34) return;
                feedback = HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE;
                break;
            default: return;
        }
        a.getWindow().getDecorView().performHapticFeedback(feedback);
    }

    // Called by the kernel on Main. The content view shares the SurfaceView origin.
    static boolean showMenu(long session, int request, float x, float y, int[] rows, String[] titles) {
        LapisActivity a = activity;
        if (a == null || a.isFinishing() || a.isDestroyed()) return false;
        android.widget.FrameLayout root = a.findViewById(android.R.id.content);
        if (root == null || !root.isAttachedToWindow()) return false;
        android.view.View anchor = new android.view.View(a);
        float scale = a.getResources().getDisplayMetrics().density;
        anchor.setX(x * scale);
        anchor.setY(y * scale);
        android.widget.PopupMenu popup = new android.widget.PopupMenu(a, anchor);
        android.view.Menu[] levels = new android.view.Menu[titles.length + 1];
        levels[0] = popup.getMenu();
        int group = 1;
        boolean radio = false;
        for (int i = 0; i < titles.length; i++) {
            android.view.Menu menu = levels[rows[i*2] + 1];
            int flags = rows[i*2+1];
            if ((flags & 1) != 0) { menu.setGroupDividerEnabled(true); group++; continue; }
            if (radio != ((flags & 32) != 0)) { radio = !radio; group++; }
            CharSequence label = titles[i];
            if ((flags & 16) != 0) {
                android.text.SpannableString styled = new android.text.SpannableString(label);
                styled.setSpan(new android.text.style.ForegroundColorSpan(0xffd32f2f), 0, label.length(), 0);
                label = styled;
            }
            android.view.MenuItem item;
            if ((flags & 2) != 0) {
                android.view.SubMenu sub = menu.addSubMenu(group, i+1, i, label);
                levels[i+1] = sub;
                item = sub.getItem();
            } else {
                item = menu.add(group, i+1, i, label);
                if (radio) menu.setGroupCheckable(group, true, true);
                if ((flags & 64) != 0) {
                    item.setCheckable(true);
                    if ((flags & 8) != 0) item.setChecked(true);
                }
            }
            item.setEnabled((flags & 4) == 0);
        }
        popup.setOnMenuItemClickListener(item -> {
            if (item.hasSubMenu()) return false;
            nativeMenuResult(session, request, item.getItemId());
            return true;
        });
        popup.setOnDismissListener(p -> {
            root.removeView(anchor);
            nativeMenuResult(session, request, 0);
        });
        root.addView(anchor, 0, 0);
        try { popup.show(); return true; }
        catch (RuntimeException e) { root.removeView(anchor); return false; }
    }

    /** The accent of a dead key that waits for its letter; 0: none. */
    private static int accent;

    /**
     * A key of a hardware keyboard or the input method. With Ctrl, Alt or Meta held most layouts have no character for a letter:
     * the kernel then gets the plain one with the modifiers, so it sees Ctrl+C. AltGr characters do have one and come first.
     */
    static boolean key(long input, KeyEvent e) {
        int meta = e.getMetaState();
        int unicode = e.getUnicodeChar(meta);
        if (unicode == 0) unicode = e.getUnicodeChar(meta & ~(KeyEvent.META_CTRL_MASK | KeyEvent.META_ALT_MASK | KeyEvent.META_META_MASK));
        // Right Alt is AltGr where it picks a character: that one is text, and no Alt chord.
        if ((meta & KeyEvent.META_ALT_RIGHT_ON) != 0 && unicode != e.getUnicodeChar(meta & ~KeyEvent.META_ALT_MASK)) meta &= ~KeyEvent.META_ALT_MASK;
        // A dead key waits for the letter that it goes on.
        if (e.getAction() == KeyEvent.ACTION_DOWN && unicode != 0) {
            if ((unicode & KeyCharacterMap.COMBINING_ACCENT) != 0) {
                accent = unicode & KeyCharacterMap.COMBINING_ACCENT_MASK;
                return true;
            }
            int composed = accent == 0 ? 0 : KeyCharacterMap.getDeadChar(accent, unicode);
            if (composed != 0) unicode = composed;
            accent = 0;
        }
        return nativeKey(input, e.getAction(), e.getKeyCode(), unicode, meta, e.getRepeatCount());
    }

    static volatile boolean backEnabled;
    /** A page or a dialog of the program takes the next Back. */
    static volatile boolean backTaken;
    /** The program closed its window. */
    static volatile boolean closed;

    /** Upcall from the UI worker: the program closed (0) or opened (1) its window, or something in it takes Back (2). The Activity ends with the window. */
    static void onWindow(int open) {
        closed = open == 0 && (closed || backEnabled);
        backEnabled = open != 0;
        backTaken = open == 2;
        LapisActivity a = activity;
        if (a != null) a.runOnUiThread(() -> { a.updateBack(); if (closed) finish(a); });
        if (!closed) return;
        Runtime.getRuntime().gc();
    }

    private static void finish(LapisActivity a) {
        if (!a.isFinishing()) a.finishAndRemoveTask();
    }

    static volatile LapisActivity activity;

    /**
     * Upcall from the exiting UI worker thread (attached for the call): lith_ts_main returned. The process ends with the program:
     * its globals cannot run a second time, and Android would otherwise keep the process and reopen it on a window nobody draws.
     */
    static void onExit(int code) {
        exiting = true;
        if (code != 0) android.util.Log.w("Lapis", "lith_ts_main exited with " + code);
        android.os.Handler h = main();
        Runnable stop = () -> {
            LapisActivity a = activity;
            if (a != null) finish(a);
            android.os.Process.killProcess(android.os.Process.myPid());
        };
        if (h != null) h.post(stop);
        else stop.run();
    }
}
