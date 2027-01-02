package lith.lapis;

import android.content.Context;
import android.content.Intent;
import android.content.IntentSender;
import android.content.SharedPreferences;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Foreground Activity hooks exposed to {@code @lapisui/*} capability packages via {@code lith bindgen android}:
 * Activity-result launching ({@link #launchIntentForResult}), runtime-permission requests
 * ({@link #requestRuntimePermissions}), and Activity resume hooks; and what the program and its Workers share: locks, slots and
 * temporary files.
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

    private static final class ProcessLock {
        int token;
        Object holder;
    }

    private static final class Slot {
        int token;
        Object holder;
        boolean busy;
    }

    private static final ConcurrentHashMap<String, ProcessLock> locks = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, Slot> slots = new ConcurrentHashMap<>();

    /**
     * Acquires a named process-wide lock until {@link #releaseLock} is called or {@code holder}'s isolate ends.
     * Returns a positive ownership token, or {@code 0} on timeout or if {@code holder} is already dead.
     */
    public static int acquireLock(String name, Object holder, int timeoutMs) {
        if (holder == null || !LapisOwner.isAlive(holder)) return 0;
        ProcessLock lock = locks.computeIfAbsent(name, k -> new ProcessLock());
        long deadline = System.nanoTime() + Math.max(0L, (long) timeoutMs) * 1_000_000L;
        synchronized (lock) {
            while (true) {
                if (!LapisOwner.isAlive(holder)) return 0;
                if (lock.token == 0 || !LapisOwner.isAlive(lock.holder)) {
                    int token = LapisOwner.nextToken();
                    lock.token = token;
                    lock.holder = holder;
                    return token;
                }
                long remainingMs = (deadline - System.nanoTime() + 999_999L) / 1_000_000L;
                if (remainingMs <= 0) return 0;
                try {
                    // Bounded wait so a holder whose Worker terminated without calling releaseLock is noticed promptly.
                    lock.wait(Math.min(remainingMs, 25L));
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return 0;
                }
            }
        }
    }

    /** Releases a lock acquired with {@link #acquireLock} if {@code token} is still its owner. */
    public static void releaseLock(String name, int token) {
        if (token == 0) return;
        ProcessLock lock = locks.get(name);
        if (lock == null) return;
        synchronized (lock) {
            if (lock.token == token) {
                lock.token = 0;
                lock.holder = null;
                lock.notifyAll();
            }
        }
    }

    /**
     * Claims a named process-wide slot if no live holder is currently busy in it.
     * Returns a positive ownership token, or {@code 0} when a live busy holder owns the slot or {@code holder} is dead.
     */
    public static int claimSlot(String name, Object holder) {
        if (holder == null || !LapisOwner.isAlive(holder)) return 0;
        Slot slot = slots.computeIfAbsent(name, k -> new Slot());
        synchronized (slot) {
            if (slot.token != 0 && slot.busy && LapisOwner.isAlive(slot.holder)) return 0;
            int token = LapisOwner.nextToken();
            slot.token = token;
            slot.holder = holder;
            slot.busy = true;
            return token;
        }
    }

    /** Marks the slot owned by {@code token} as no longer busy while retaining ownership until another caller claims or releases it. */
    public static void yieldSlot(String name, int token) {
        if (token == 0) return;
        Slot slot = slots.get(name);
        if (slot == null) return;
        synchronized (slot) {
            if (slot.token == token) slot.busy = false;
        }
    }

    /** Releases the slot if {@code token} still owns it, returning {@code true} iff this call released ownership. */
    public static boolean releaseSlot(String name, int token) {
        if (token == 0) return false;
        Slot slot = slots.get(name);
        if (slot == null) return false;
        synchronized (slot) {
            if (slot.token != token) return false;
            slot.token = 0;
            slot.holder = null;
            slot.busy = false;
            return true;
        }
    }

    private static final HashSet<String> swept = new HashSet<>();

    /**
     * A new file in the cache directory. No such file is of use after its process, so the first call of a process for {@code prefix}
     * deletes those of earlier ones; here, because a Worker cannot know what the program and other Workers have made already.
     */
    public static synchronized String temporaryFile(String prefix, String suffix) throws IOException {
        File dir = LapisContext.application().getCacheDir();
        File[] left = swept.add(prefix) ? dir.listFiles((d, name) -> name.startsWith(prefix)) : null;
        if (left != null) for (File file : left) file.delete();
        return File.createTempFile(prefix, suffix, dir).getPath();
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
                if (!LapisOwner.notify(l, ResumeListener::onResumed)) removeResumeListener(tokens.get(i));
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

    static void recordPermissionsAsked(String[] names) {
        // Empty when the dialog was interrupted: the user has not answered.
        if (names == null || names.length == 0) return;
        SharedPreferences.Editor asked = askedStore().edit();
        for (String name : names) asked.putBoolean(name, true);
        asked.commit();
    }

    /** Requests runtime permissions on the foreground LapisActivity. Returns false when no Activity is alive. */
    public static boolean requestRuntimePermissions(String[] permissions, PermissionResultCallback callback) {
        LapisActivity a = LapisNative.activity;
        if (a == null || a.isFinishing() || a.isDestroyed()) return false;
        a.requestRuntimePermissions(permissions, callback);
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
