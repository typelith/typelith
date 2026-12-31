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
import java.util.List;
import java.util.Map;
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
    private static final AtomicInteger nextRequestCode = new AtomicInteger(1000);
    private static final ConcurrentHashMap<Integer, LapisHost.ActivityResultCallback> activityResults = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<Integer, LapisHost.PermissionResultCallback> permissionResults = new ConcurrentHashMap<>();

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
                LapisHost.ActivityResultCallback cb = activityResults.remove(code);
                if (cb != null) cb.onResult(Activity.RESULT_CANCELED, null, t.toString());
            }
        });
    }

    void requestRuntimePermissions(final String[] permissions, final LapisHost.PermissionResultCallback callback) {
        final int code = allocateRequestCode();
        permissionResults.put(code, callback);
        runOnUiThread(() -> {
            try {
                requestPermissions(permissions, code);
            } catch (Throwable t) {
                LapisHost.PermissionResultCallback cb = permissionResults.remove(code);
                if (cb != null) {
                    int[] denied = new int[permissions.length];
                    for (int i = 0; i < denied.length; i++) denied[i] = PackageManager.PERMISSION_DENIED;
                    cb.onResult(permissions, denied);
                }
            }
        });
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
        LapisHost.ActivityResultCallback cb = activityResults.remove(requestCode);
        if (cb != null) {
            cb.onResult(resultCode, data, null);
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        LapisHost.PermissionResultCallback cb = permissionResults.remove(requestCode);
        if (cb != null) {
            cb.onResult(permissions, grantResults);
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
    }

    @Override
    protected void onPause() {
        resumed = false;
        updateBack();
        LapisWindow.paused();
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
                LapisHost.ActivityResultCallback cb = activityResults.remove(e.getKey());
                if (cb != null) cb.onResult(Activity.RESULT_CANCELED, null, null);
            }
            for (Map.Entry<Integer, LapisHost.PermissionResultCallback> e : permissionResults.entrySet()) {
                LapisHost.PermissionResultCallback cb = permissionResults.remove(e.getKey());
                if (cb != null) cb.onResult(new String[0], new int[0]);
            }
        }
        if (isFinishing()) LapisNative.nativeLifecycle(LapisNative.DESTROYED);
        if (LapisNative.activity == this) LapisNative.activity = null;
        LapisNfc.activityDestroyed(this);
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        LapisWindow.focusChanged(hasFocus, resumed);
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        view.sendLocale();
        view.sendMetrics();
        LapisWindow.emit("resize");
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (LapisShortcuts.dispatch(this, event)) return true;
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onProvideKeyboardShortcuts(List<KeyboardShortcutGroup> data, Menu menu, int deviceId) {
        super.onProvideKeyboardShortcuts(data, menu, deviceId);
        LapisShortcuts.provideShortcuts(data);
    }

    @Override
    @SuppressWarnings("deprecation") // OnBackInvokedCallback (API 33) routes here while targetSdk allows it
    public void onBackPressed() {
        if (leavesRunning()) moveTaskToBack(true);
        else if (!LapisNative.nativeBack(5, 0, 0)) super.onBackPressed();
    }
}
