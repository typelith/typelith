package lith.lapis;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

import java.util.concurrent.LinkedBlockingQueue;

/**
 * A receiver whose work is done by TypeScript. Android makes it by its name, so the build writes a class that extends this one for each
 * entry of android.receivers, with the name of the entry and a process of its own: a program runs once in a process. There it waits for
 * the next broadcast, so one that comes while the process is still there does not start the program again.
 */
public abstract class LapisBroadcast extends BroadcastReceiver {
    private static final String TAG = "LapisBroadcast";

    /** What the program takes, and has to finish: Android counts the time until then. */
    public static final class Broadcast {
        public final Context context;
        public final Intent intent;
        private final PendingResult result;

        Broadcast(Context context, Intent intent, PendingResult result) {
            this.context = context;
            this.intent = intent;
            this.result = result;
        }

        /** {@code failure} is what the program threw, or null. */
        public void finish(String failure) {
            if (failure != null) Log.e(TAG, intent + ": " + failure);
            result.finish();
        }
    }

    private static final LinkedBlockingQueue<Broadcast> WAITING = new LinkedBlockingQueue<>();
    private static boolean started;

    public static Broadcast next() throws InterruptedException {
        return WAITING.take();
    }

    @Override public final void onReceive(Context context, Intent intent) {
        WAITING.add(new Broadcast(context.getApplicationContext(), intent, goAsync()));
        if (started) return; // on the main thread, as every call of this
        started = true;
        String entry = getClass().getSimpleName();
        new Thread(null, () -> {
            try {
                System.loadLibrary("app");
                Log.e(TAG, entry + " ended with " + LapisNative.nativeTask(entry));
            } catch (Throwable e) {
                Log.e(TAG, entry, e);
            }
            // Nobody takes a broadcast any more. The next one starts a new process.
            android.os.Process.killProcess(android.os.Process.myPid());
        }, "lith-receiver", 8L << 20).start();
    }
}
