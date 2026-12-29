package lith.lapis;

import android.app.Activity;
import android.content.Context;

/**
 * The Android handles every {@code @lapisui/*} capability package needs, as two static getters that `lith bindgen android`
 * projects like any other class (the packages' bindgen input is android.jar plus this class). Not a
 * service locator: it only publishes the two objects Android itself owns for the process.
 *
 * <ul>
 * <li>{@link #application()}: the process-wide application Context ({@link LapisApplication} stores it before any
 * Activity exists, so headless entries such as JobService tasks have it too). Services, content resolvers,
 * system broadcasts and file directories all hang off it.</li>
 * <li>{@link #activity()}: the foreground {@link LapisActivity}, or null (UI-bound capabilities: pickers, biometric
 * prompts, permission requests and intents that need a task). The caller must handle null.</li>
 * </ul>
 */
public final class LapisContext {
    private LapisContext() {}

    private static volatile Context application;

    static void attach(Context app) {
        application = app;
    }

    /** The application Context; null only if the process was started without {@link LapisApplication}. */
    public static Context application() {
        return application;
    }

    /** The current LapisActivity, or null when none is alive. */
    public static Activity activity() {
        return LapisNative.activity;
    }
}
