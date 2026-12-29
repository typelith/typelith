package lith.lapis;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import java.io.IOException;
import java.util.Arrays;

/**
 * The foreground service of {@code @lapisui/notifications/foreground}: it does nothing itself, it only keeps the process and its
 * connections alive. Declared (with its types and permissions) by the applications that import the package. One at a time.
 */
public final class LapisService extends Service {
    private static final int ID = 1; // the notices of LapisReceiver and @lapisui/notifications carry a tag, this one does not
    private static final String STOP = "lith.service.stop";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    public interface Listener {
        /** {@code started}, then one of {@code app user timeout system}; or only {@code refused:<why>}. */
        void onState(String state);
    }

    private static LapisOwner<Listener> owner;
    private static Notification notification;
    private static int type;
    private static volatile LapisService running;

    /** Claim the service across Workers before consuming a possibly one-shot icon. */
    public static synchronized int reserve(Listener listener) {
        if (owner != null) return 0;
        owner = new LapisOwner<>(listener);
        return owner.token;
    }

    public static synchronized void cancelReservation(int token) {
        if (LapisOwner.owns(owner, token) && notification == null) owner = null;
    }

    /** {@code progress}: thousandths, -1 none, -2 indeterminate. {@code types}: ServiceInfo.FOREGROUND_SERVICE_TYPE_*. */
    public static void start(Context ctx, int types, String stopTitle, String id, String title, String body, String channelId,
            int progress, String[] actionRows, byte[] icon, int token) throws IOException {
        synchronized (LapisService.class) {
            if (!LapisOwner.owns(owner, token) || notification != null) throw new IllegalStateException("no service reservation");
            notification = build(ctx, token, stopTitle, id, title, body, channelId, progress, actionRows, icon);
            type = types;
        }
        try {
            ctx.startForegroundService(new Intent(ctx, LapisService.class));
        } catch (RuntimeException e) { // ForegroundServiceStartNotAllowedException: the application is in the background
            report("refused:" + e);
        }
    }

    public static synchronized void update(Context ctx, int token, String stopTitle, String id, String title, String body,
            String channelId, int progress, String[] actionRows, byte[] icon) throws IOException {
        if (running == null || !LapisOwner.owns(owner, token)) return;
        manager(ctx).notify(ID, build(ctx, token, stopTitle, id, title, body, channelId, progress, actionRows, icon));
    }

    public static void stop(int token) {
        MAIN.post(() -> {
            LapisService s = running;
            if (s != null) s.end("app", token);
        });
    }

    static boolean active() {
        return running != null;
    }

    private static void updateBack() {
        LapisActivity a = LapisNative.activity;
        if (a != null) a.updateBack();
    }

    private static NotificationManager manager(Context ctx) {
        return (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
    }

    private static Notification build(Context ctx, int token, String stopTitle, String id, String title, String body, String channelId, int progress, String[] actionRows, byte[] icon) throws IOException {
        LapisReceiver.setNoticeIcon(ctx, id, icon);
        Notification.Builder b = LapisReceiver.noticeBuilder(ctx, manager(ctx), id, title, body, channelId, Arrays.asList(actionRows))
                .setAutoCancel(false).setOngoing(true).setOnlyAlertOnce(true);
        if (progress != -1) b.setProgress(1000, Math.max(progress, 0), progress == -2);
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        PendingIntent stop = PendingIntent.getService(ctx, token, new Intent(ctx, LapisService.class).setAction(STOP).putExtra(STOP, token), PendingIntent.FLAG_IMMUTABLE);
        return b.addAction(new Notification.Action.Builder(null, stopTitle, stop).build()).build();
    }

    private static void report(String state) {
        Listener l;
        synchronized (LapisService.class) {
            if (owner == null) return;
            l = owner.value;
            if (!state.equals("started")) {
                owner = null;
                notification = null;
            }
        }
        if (l != null) l.onState(state);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) {
            end("user", intent.getIntExtra(STOP, 0));
            if (running != this) stopSelf(startId); // pressed twice, or in the notification of a process that is gone: this start is for nothing
            return START_NOT_STICKY;
        }
        try {
            synchronized (LapisService.class) {
                startForeground(ID, notification, type);
                running = this;
            }
        } catch (RuntimeException e) {
            report("refused:" + e);
            stopSelf();
            return START_NOT_STICKY;
        }
        updateBack();
        report("started");
        return START_NOT_STICKY; // a restarted process has lost what the program was doing
    }

    private void end(String why, int token) {
        synchronized (LapisService.class) {
            if (running != this || !LapisOwner.owns(owner, token)) return;
            running = null;
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
        updateBack();
        report(why);
    }

    /** The application was swiped away. */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        if (running == this) end("user", owner.token);
    }

    /** API 35: dataSync ran for 6 of the last 24 hours. Not stopping now crashes the application. */
    @Override
    public void onTimeout(int startId, int fgsType) {
        if (running == this) end("timeout", owner.token);
    }

    @Override
    public void onDestroy() {
        boolean ended;
        synchronized (LapisService.class) {
            ended = running != this;
            if (!ended) running = null;
        }
        if (!ended) report("system"); // after end() the listener may be that of the next service
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
