package lith.lapis;

import android.content.Context;
import android.content.Intent;
import android.content.IntentSender;
import android.content.SharedPreferences;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Semaphore;

/**
 * Foreground Activity hooks exposed to {@code @lapisui/*} capability packages via {@code lith bindgen android}:
 * Activity-result launching ({@link #launchIntentForResult}), runtime-permission requests
 * ({@link #requestRuntimePermissions}), and Activity resume hooks.
 */
public final class LapisHost {
    private LapisHost() {}

    public interface ActivityResultCallback {
        void onResult(int resultCode, Intent data, String error);
    }

    public interface PermissionResultCallback {
        void onResult(String[] permissions, int[] grantResults);
    }

    public interface ResumeListener {
        void onResumed();
    }

    private static final class ResumeEntry {
        final ResumeListener listener;
        boolean sawPause;
        ResumeEntry(ResumeListener listener) { this.listener = listener; }
    }

    private static final ConcurrentHashMap<String, Semaphore> locks = new ConcurrentHashMap<>();

    /** A process-wide fair binary semaphore, so Workers (separate isolates) can serialize before taking a FileLock. */
    public static Semaphore lock(String name) {
        return locks.computeIfAbsent(name, k -> new Semaphore(1, true));
    }

    private static final Object RESUME_LOCK = new Object();
    private static int nextResumeToken = 1;
    private static final LinkedHashMap<Integer, ResumeEntry> resumeListeners = new LinkedHashMap<>();

    static void notifyPaused() {
        synchronized (RESUME_LOCK) {
            for (ResumeEntry e : resumeListeners.values()) e.sawPause = true;
        }
    }

    /** The application comes to the front for something that nobody waits for any more: the user has not come back to it. */
    static void ignoreReturn() {
        synchronized (RESUME_LOCK) {
            for (ResumeEntry e : resumeListeners.values()) e.sawPause = false;
        }
    }

    static void notifyResumed() {
        List<Integer> tokens = null;
        List<ResumeListener> snap = null;
        synchronized (RESUME_LOCK) {
            if (resumeListeners.isEmpty()) return;
            for (java.util.Map.Entry<Integer, ResumeEntry> e : resumeListeners.entrySet()) {
                if (e.getValue().sawPause) {
                    if (snap == null) {
                        tokens = new ArrayList<>();
                        snap = new ArrayList<>();
                    }
                    tokens.add(e.getKey());
                    snap.add(e.getValue().listener);
                }
            }
        }
        if (snap != null) {
            for (int i = 0; i < snap.size(); i++) {
                final ResumeListener l = snap.get(i);
                if (!LapisOwner.notify(l::onResumed)) removeResumeListener(tokens.get(i));
            }
        }
    }

    public static int addResumeListener(ResumeListener listener) {
        synchronized (RESUME_LOCK) {
            int token = nextResumeToken++;
            resumeListeners.put(token, new ResumeEntry(listener));
            return token;
        }
    }

    public static void removeResumeListener(int token) {
        synchronized (RESUME_LOCK) {
            resumeListeners.remove(token);
        }
    }

    /** Launches an Activity for result on the foreground LapisActivity. Returns false when no Activity is alive. */
    public static boolean launchIntentForResult(Intent intent, ActivityResultCallback callback) {
        LapisActivity a = LapisNative.activity;
        if (a == null || a.isFinishing() || a.isDestroyed()) return false;
        a.launchForResult(code -> a.startActivityForResult(intent, code), callback);
        return true;
    }

    /** The same for a system question that comes as an IntentSender. */
    public static boolean launchSenderForResult(IntentSender sender, ActivityResultCallback callback) {
        LapisActivity a = LapisNative.activity;
        if (a == null || a.isFinishing() || a.isDestroyed()) return false;
        a.launchForResult(code -> a.startIntentSenderForResult(sender, code, null, 0, 0, 0), callback);
        return true;
    }

    private static SharedPreferences askedStore() {
        return LapisContext.application().getSharedPreferences("lith.permissions", Context.MODE_PRIVATE);
    }

    /** Requests runtime permissions on the foreground LapisActivity. Returns false when no Activity is alive. */
    public static boolean requestRuntimePermissions(String[] permissions, PermissionResultCallback callback) {
        LapisActivity a = LapisNative.activity;
        if (a == null || a.isFinishing() || a.isDestroyed()) return false;
        a.requestRuntimePermissions(permissions, (names, results) -> {
            // Empty when the dialog was interrupted: the user has not answered.
            if (names.length > 0) {
                SharedPreferences.Editor asked = askedStore().edit();
                for (String name : names) asked.putBoolean(name, true);
                asked.commit();
            }
            callback.onResult(names, results);
        });
        return true;
    }

    /**
     * Whether the user has answered a request for {@code permission}, now or in an earlier run. Android itself does not tell "never
     * asked" from "declined for good": shouldShowRequestPermissionRationale is false for both.
     */
    public static boolean permissionAsked(String permission) {
        LapisActivity a = LapisNative.activity;
        return askedStore().getBoolean(permission, false) || a != null && a.shouldShowRequestPermissionRationale(permission);
    }
}
