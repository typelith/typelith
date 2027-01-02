package lith.lapis;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.KeyEvent;
import android.view.KeyboardShortcutGroup;
import android.view.Menu;
import android.view.View;
import android.view.Window;
import android.widget.EditText;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The fixed Lapis firmware Activity (API 29+). It hosts one {@link LapisSurfaceView},
 * loads the program's shared object and forwards the lifecycle, Activity results, runtime permission
 * results and incoming Intents; everything else is in the native kernel (crates/lapis-host/src/android/).
 * Not application code: apps never subclass it.
 */
public class LapisActivity extends Activity {
    private static final String TAG = "Lapis";
    private LapisSurfaceView view;
    private Runnable unregisterBack;
    boolean resumed;
    // Static: the system may destroy the Activity while another one (a picker, a permission dialog) is in front of it, and the
    // result then arrives at the recreated instance.
    private static final class PermissionRequest {
        final int code;
        final String[] permissions;
        final LapisHost.PermissionResultCallback callback;

        PermissionRequest(int code, String[] permissions, LapisHost.PermissionResultCallback callback) {
            this.code = code;
            this.permissions = permissions;
            this.callback = callback;
        }
    }

    private static final AtomicInteger nextRequestCode = new AtomicInteger(1000);
    private static final ConcurrentHashMap<Integer, LapisHost.ActivityResultCallback> activityResults = new ConcurrentHashMap<>();
    // Android shows one permission dialog at a time and cancels a second request made while one is open.
    // Serialize all isolates in this process through one static queue so Workers never cancel each other.
    private static final Object PERMISSION_LOCK = new Object();
    private static final ArrayDeque<PermissionRequest> permissionQueue = new ArrayDeque<>();
    private static PermissionRequest activePermission;

    private static int allocateRequestCode() {
        return 1000 + (nextRequestCode.getAndIncrement() & 0x7FFF);
    }

    interface Launch {
        void start(int requestCode) throws Exception;
    }

    void launchForResult(final Launch launch, final LapisHost.ActivityResultCallback callback) {
        final int code = allocateRequestCode();
        activityResults.put(code, callback);
        runOnUiThread(() -> {
            try {
                launch.start(code);
            } catch (Throwable t) {
                final LapisHost.ActivityResultCallback cb = activityResults.remove(code);
                if (cb != null) LapisOwner.notify(cb, c -> c.onResult(Activity.RESULT_CANCELED, null, t.toString()));
            }
        });
    }

    void requestRuntimePermissions(final String[] permissions, final LapisHost.PermissionResultCallback callback) {
        if (callback == null || !LapisOwner.isAlive(callback)) return;
        final String[] requested = permissions != null ? permissions : new String[0];
        synchronized (PERMISSION_LOCK) {
            permissionQueue.addLast(new PermissionRequest(allocateRequestCode(), requested, callback));
        }
        runOnUiThread(LapisActivity::drainPermissionQueue);
    }

    private static void drainPermissionQueue() {
        while (true) {
            final PermissionRequest next;
            final LapisActivity host;
            synchronized (PERMISSION_LOCK) {
                if (activePermission != null) return;
                host = LapisNative.activity;
                if (host == null || host.isFinishing() || host.isDestroyed()) return;
                next = permissionQueue.pollFirst();
                if (next == null) return;
                // Skip callers whose Worker terminated while waiting so we never open a dialog nobody hears.
                if (!LapisOwner.isAlive(next.callback)) continue;
                activePermission = next;
            }
            try {
                host.requestPermissions(next.permissions, next.code);
                return;
            } catch (Throwable t) {
                synchronized (PERMISSION_LOCK) {
                    if (activePermission == next) activePermission = null;
                }
                final int[] denied = new int[next.permissions.length];
                for (int i = 0; i < denied.length; i++) denied[i] = PackageManager.PERMISSION_DENIED;
                final LapisHost.PermissionResultCallback cb = next.callback;
                LapisOwner.notify(cb, c -> c.onResult(next.permissions, denied));
            }
        }
    }

    void updateBack() {
        if (Build.VERSION.SDK_INT < 33) return;
        boolean enabled = resumed && LapisNative.activity == this && LapisNative.backEnabled;
        if (enabled && unregisterBack == null) unregisterBack = Back33.install(this);
        else if (!enabled && unregisterBack != null) {
            unregisterBack.run();
            unregisterBack = null;
        }
    }

    /**
     * Back at the root ends the program, except while its foreground service works: then it goes to the background. Not left to the
     * system, which closes an activity that was not started from the home screen (a notification, a link).
     */
    private static boolean leavesRunning() {
        return !LapisNative.backTaken && LapisService.active();
    }

    // Keep classes introduced after minSdk out of the legacy Activity's signatures.
    @android.annotation.TargetApi(33)
    private static class Back33 implements android.window.OnBackInvokedCallback {
        final LapisActivity owner;
        Back33(LapisActivity owner) { this.owner = owner; }
        static Runnable install(LapisActivity a) {
            Back33 callback = Build.VERSION.SDK_INT >= 34 ? new Back34(a) : new Back33(a);
            android.window.OnBackInvokedDispatcher dispatcher = a.getOnBackInvokedDispatcher();
            dispatcher.registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
            return () -> { dispatcher.unregisterOnBackInvokedCallback(callback); callback.cancel(); };
        }
        void cancel() {}
        @Override public void onBackInvoked() { owner.onBackPressed(); }
    }

    @android.annotation.TargetApi(34)
    private static final class Back34 extends Back33 implements android.window.OnBackAnimationCallback {
        private boolean tracking;
        Back34(LapisActivity owner) { super(owner); }
        @Override public void onBackStarted(android.window.BackEvent e) {
            tracking = !leavesRunning() && LapisNative.nativeBack(1, 0, e.getSwipeEdge());
        }
        @Override public void onBackProgressed(android.window.BackEvent e) {
            if (tracking) LapisNative.nativeBack(2, e.getProgress(), e.getSwipeEdge());
        }
        @Override public void onBackCancelled() { cancel(); }
        @Override void cancel() {
            if (tracking) LapisNative.nativeBack(3, 0, 0);
            tracking = false;
        }
        @Override public void onBackInvoked() {
            if (!tracking) { super.onBackInvoked(); return; }
            tracking = false;
            LapisNative.nativeBack(4, 0, 0);
        }
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (LapisNative.closed) {
            // The program closed its window but still runs without one (a timer, a request). Opening the app is a new run: Android
            // starts this Activity again in a new process.
            android.os.Process.killProcess(android.os.Process.myPid());
            return;
        }
        String lib = "lith";
        try {
            ActivityInfo info = getPackageManager().getActivityInfo(getComponentName(), PackageManager.GET_META_DATA);
            if (info.metaData != null) lib = info.metaData.getString("lith.lapis.lib_name", lib);
        } catch (PackageManager.NameNotFoundException e) {
            Log.w(TAG, "no activity meta-data, loading lib" + lib + ".so");
        }
        System.loadLibrary(lib);
        LapisNative.activity = this;
        // A recreated Activity gets the launch Intent again, and one reopened from the recents list gets an old one.
        if (state == null && (getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0
                && !LapisReceiver.opened(this, getIntent())) LapisIntents.enqueue(getIntent());

        Window w = getWindow();
        w.requestFeature(Window.FEATURE_NO_TITLE); // the title bar would lie over the top of the interface
        if (Build.VERSION.SDK_INT >= 30) {
            w.setDecorFitsSystemWindows(false);
        } else {
            w.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
            w.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
        LapisWindow.apply(this);
        view = new LapisSurfaceView(this);
        setContentView(view);
        view.requestFocus();
        view.sendLocale();
        int started = LapisNative.nativeStart();
        if (started < 0) Log.e(TAG, "lith_ts_main not found in lib" + lib + ".so (" + started + ")");
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (LapisReceiver.opened(this, intent)) return;
        LapisIntents.onNewIntent(intent);
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        final LapisHost.ActivityResultCallback cb = activityResults.remove(requestCode);
        if (cb != null) {
            LapisOwner.notify(cb, c -> c.onResult(resultCode, data, null));
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        PermissionRequest finished = null;
        synchronized (PERMISSION_LOCK) {
            if (activePermission != null && activePermission.code == requestCode) {
                finished = activePermission;
                activePermission = null;
            }
        }
        if (finished != null) {
            final String[] names = permissions != null ? permissions : new String[0];
            final int[] results = grantResults != null ? grantResults : new int[0];
            LapisHost.recordPermissionsAsked(names);
            final LapisHost.PermissionResultCallback cb = finished.callback;
            LapisOwner.notify(cb, c -> c.onResult(names, results));
            runOnUiThread(LapisActivity::drainPermissionQueue);
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        updateBack();
        LapisNative.nativeLifecycle(LapisNative.RESUMED);
        LapisHost.notifyResumed();
        drainPermissionQueue();
    }

    @Override
    protected void onPause() {
        resumed = false;
        updateBack();
        LapisHost.notifyPaused();
        LapisNative.nativeLifecycle(LapisNative.PAUSED);
        super.onPause();
    }

    @Override
    protected void onStop() {
        LapisNative.nativeLifecycle(LapisNative.STOPPED);
        super.onStop();
    }

    /**
     * Finishing ends the window. Otherwise the system only recreates the Activity (a configuration change outside
     * configChanges, memory pressure): the program keeps running and the next instance's surface takes over its session.
     */
    @Override
    protected void onDestroy() {
        if (isFinishing()) {
            for (Map.Entry<Integer, LapisHost.ActivityResultCallback> e : activityResults.entrySet()) {
                final LapisHost.ActivityResultCallback cb = activityResults.remove(e.getKey());
                if (cb != null) LapisOwner.notify(cb, c -> c.onResult(Activity.RESULT_CANCELED, null, null));
            }
            List<PermissionRequest> cancelled = new ArrayList<>();
            synchronized (PERMISSION_LOCK) {
                if (activePermission != null) {
                    cancelled.add(activePermission);
                    activePermission = null;
                }
                while (!permissionQueue.isEmpty()) cancelled.add(permissionQueue.pollFirst());
            }
            for (PermissionRequest req : cancelled) {
                final LapisHost.PermissionResultCallback cb = req.callback;
                LapisOwner.notify(cb, c -> c.onResult(new String[0], new int[0]));
            }
        }
        if (isFinishing()) LapisNative.nativeLifecycle(LapisNative.DESTROYED);
        if (LapisNative.activity == this) LapisNative.activity = null;
        super.onDestroy();
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        view.sendLocale();
        view.sendMetrics();
    }

    public interface ShortcutListener {
        void onShortcut(int id);
    }

    public interface ShortcutProvider {
        void onProvideKeyboardShortcuts(List<KeyboardShortcutGroup> data);
    }

    private static final class ShortcutGroup {
        final int[] table;
        final ShortcutListener listener;
        final ShortcutProvider provider;

        ShortcutGroup(int[] table, ShortcutListener listener, ShortcutProvider provider) {
            this.table = table;
            this.listener = listener;
            this.provider = provider;
        }
    }

    private static final int SHORTCUT_MODIFIERS =
            KeyEvent.META_CTRL_ON | KeyEvent.META_ALT_ON | KeyEvent.META_SHIFT_ON | KeyEvent.META_META_ON;
    private static final java.util.LinkedHashMap<Integer, ShortcutGroup> shortcutGroups = new java.util.LinkedHashMap<>();
    private static final Set<Integer> shortcutTaken = new HashSet<>();

    /**
     * Replaces the shortcut table owned by {@code owner} (allocating an owner token when {@code owner == 0}, or
     * removing it when {@code table} is empty). Entries are 4 ints each: [id, keyCode, metaState, allowInTextInput (0|1)].
     * Main thread.
     */
    public static int setShortcuts(int owner, int[] table, ShortcutListener listener, ShortcutProvider provider) {
        int key = owner != 0 ? owner : LapisOwner.nextToken();
        if (table == null || table.length == 0) {
            shortcutGroups.remove(key);
            if (shortcutGroups.isEmpty()) shortcutTaken.clear();
            return 0;
        }
        shortcutGroups.put(key, new ShortcutGroup(table, listener, provider));
        return key;
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event != null && !shortcutGroups.isEmpty()) {
            int code = event.getKeyCode();
            if (event.getAction() != KeyEvent.ACTION_DOWN) {
                if (shortcutTaken.remove(code)) return true;
            } else if (event.getRepeatCount() != 0) {
                if (shortcutTaken.contains(code)) return true;
            } else {
                shortcutTaken.remove(code);
                int meta = event.getMetaState() & SHORTCUT_MODIFIERS;
                View focused = getCurrentFocus();
                boolean inText = focused instanceof EditText || (focused != null && focused.onCheckIsTextEditor());
                java.util.Iterator<Map.Entry<Integer, ShortcutGroup>> it = shortcutGroups.entrySet().iterator();
                while (it.hasNext()) {
                    ShortcutGroup group = it.next().getValue();
                    int[] table = group.table;
                    for (int i = 0; i + 3 < table.length; i += 4) {
                        if (table[i + 1] == code && (table[i + 2] & SHORTCUT_MODIFIERS) == meta) {
                            if (inText && table[i + 3] == 0) break;
                            final int hitId = table[i];
                            final ShortcutListener l = group.listener;
                            if (l != null && !LapisOwner.notify(l, x -> x.onShortcut(hitId))) {
                                it.remove();
                                break;
                            }
                            shortcutTaken.add(code);
                            return true;
                        }
                    }
                }
            }
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onProvideKeyboardShortcuts(List<KeyboardShortcutGroup> data, Menu menu, int deviceId) {
        super.onProvideKeyboardShortcuts(data, menu, deviceId);
        java.util.Iterator<Map.Entry<Integer, ShortcutGroup>> it = shortcutGroups.entrySet().iterator();
        while (it.hasNext()) {
            final ShortcutProvider p = it.next().getValue().provider;
            if (p != null && !LapisOwner.notify(p, x -> x.onProvideKeyboardShortcuts(data))) it.remove();
        }
    }

    @Override
    @SuppressWarnings("deprecation") // OnBackInvokedCallback (API 33) routes here while targetSdk allows it
    public void onBackPressed() {
        if (leavesRunning()) moveTaskToBack(true);
        else if (!LapisNative.nativeBack(5, 0, 0)) super.onBackPressed();
    }
}
