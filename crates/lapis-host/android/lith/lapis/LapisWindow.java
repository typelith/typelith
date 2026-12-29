package lith.lapis;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * What {@code @lapisui/window} needs from Android for the application's window, the {@link LapisActivity}: its title, capture
 * protection, focus / blur / resize, and (for {@code @lapisui/device}'s keepAwake) the screen staying on. Closing belongs to the shared session (Back asks it, and it finishes the Activity). The
 * title and the protection are the window's: they outlive one Activity instance and are applied again to a recreated one.
 */
public final class LapisWindow {
    private LapisWindow() {}

    public interface EventListener {
        void onEvent(String kind);
    }

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final CopyOnWriteArrayList<EventListener> listeners = new CopyOnWriteArrayList<>();
    // Main thread only.
    private static String title;
    private static boolean secure;
    private static int awake;
    /** The application's color scheme; until it has one, the system's. */
    private static Boolean dark;
    private static boolean focused;
    private static final Runnable BLUR = () -> { focused = false; emit("blur"); };

    /** From onCreate, before the Activity shows anything. */
    static void apply(Activity a) {
        if (title != null) label(a);
        if (secure) a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        if (awake > 0) a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        bars(a);
    }

    /** From the kernel on Main: the application switched to its dark or light colors. */
    static void colorScheme(boolean isDark) {
        dark = isDark;
        Activity a = LapisNative.activity;
        if (a != null) bars(a);
    }

    /**
     * The interface draws behind both system bars: they are transparent and their icons contrast with the application's colors.
     * Three-button navigation keeps the system's translucent strip, which takes the color of the window's background.
     */
    @SuppressWarnings("deprecation") // the colors below API 35, the flags below API 30
    private static void bars(Activity a) {
        boolean d = dark != null ? dark
                : (a.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        Window w = a.getWindow();
        w.setBackgroundDrawable(new ColorDrawable(d ? Color.BLACK : Color.WHITE));
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 30) {
            int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            WindowInsetsController c = w.getDecorView().getWindowInsetsController();
            if (c != null) c.setSystemBarsAppearance(d ? 0 : light, light);
        } else {
            int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR, old = w.getDecorView().getSystemUiVisibility();
            w.getDecorView().setSystemUiVisibility(d ? old & ~light : old | light);
        }
    }

    /** One more (true) or one less reason to keep the screen on while the window is visible. */
    public static boolean keepScreenOn(boolean more) {
        return onMain(() -> {
            awake += more ? 1 : -1;
            Activity a = LapisNative.activity;
            if (a == null) return;
            if (awake > 0) a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
    }

    static void closed() {
        listeners.clear();
    }

    static void emit(String kind) {
        for (EventListener l : listeners) l.onEvent(kind);
    }

    /**
     * While the screen turns the system takes the focus away and gives it back (130 to 170 ms on API 35). The user never left, so
     * a loss in the foreground is reported once it has lasted; one that goes with a pause is reported at once.
     */
    static void focusChanged(boolean has, boolean resumed) {
        MAIN.removeCallbacks(BLUR);
        if (has == focused) return;
        if (has) {
            focused = true;
            emit("focus");
        } else if (resumed) MAIN.postDelayed(BLUR, 400);
        else BLUR.run();
    }

    static void paused() {
        if (!MAIN.hasCallbacks(BLUR)) return;
        MAIN.removeCallbacks(BLUR);
        BLUR.run();
    }

    public static void addEventListener(EventListener listener) {
        listeners.add(listener);
    }

    public static boolean setTitle(String value) {
        return onMain(() -> {
            title = value;
            Activity a = LapisNative.activity;
            if (a != null) label(a);
        });
    }

    /** Returns once the flag is set, so nothing drawn after it can be captured. */
    public static boolean setCaptureProtection(boolean enabled) {
        return onMain(() -> {
            secure = enabled;
            Activity a = LapisNative.activity;
            if (a == null) return;
            Window w = a.getWindow();
            if (enabled) w.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else w.clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        });
    }

    @SuppressWarnings("deprecation")
    private static void label(Activity a) {
        a.setTitle(title);
        a.setTaskDescription(Build.VERSION.SDK_INT >= 33
                ? new ActivityManager.TaskDescription.Builder().setLabel(title).build()
                : new ActivityManager.TaskDescription(title));
    }

    /** Runs {@code r} on the main thread and waits for it; false when the main thread did not get to it in time. */
    private static boolean onMain(Runnable r) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            r.run();
            return true;
        }
        return MainCall.run(MAIN::post, r, 5000);
    }
}
