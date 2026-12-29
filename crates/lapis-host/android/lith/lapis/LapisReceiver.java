package lith.lapis;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.graphics.drawable.Icon;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.UUID;

/**
 * Firmware BroadcastReceiver for notification tap/action/inline-reply PendingIntents, exact alarm delivery
 * (works on cold start), and BOOT_COMPLETED alarm re-registration. Durable interaction and alarm state
 * is persisted under {@code filesDir} so cold-start interactions replay until explicitly acked.
 */
public final class LapisReceiver extends BroadcastReceiver {
    public static final String EXTRA_EVENT = "lith.event";
    public static final String EVENT_NOTIFICATION_ACTION = "notification_action";
    public static final String EVENT_EXACT_ALARM = "exact_alarm";
    public static final String EVENT_GEOFENCE_CROSSING = "geofence_crossing";
    public static final String EXTRA_NOTICE_ID = "lith.notice_id";
    public static final String EXTRA_FENCE_ID = "lith.fence_id";
    public static final String EXTRA_ACTION_ID = "lith.action_id";
    public static final String EXTRA_REPLY_KEY = "lith.reply";

    private static final String TAG = "lith";
    private static final String INTERACTIONS_FILE = "lith-notif-interactions.log";
    private static final String CROSSINGS_FILE = "lith-geofence-crossings.log";
    private static final String ALARMS_DIR = "lith-alarms";
    private static final String DEFAULT_CHANNEL_ID = "lith.default";
    private static final String DEFAULT_CHANNEL_NAME = "Notifications";

    public interface InteractionListener {
        void onInteraction(String deliveryId, String notificationId, String actionId, String reply);
    }

    public interface CrossingListener {
        void onCrossing(String deliveryId, String fenceId, boolean entering, long epochMs);
    }

    private static final Object LOCK = new Object();
    private static int nextListener = 1;
    private static final LinkedHashMap<Integer, InteractionListener> listeners = new LinkedHashMap<>();
    private static final LinkedHashMap<Integer, CrossingListener> crossingListeners = new LinkedHashMap<>();

    public static int addInteractionListener(InteractionListener listener) {
        synchronized (LOCK) {
            int token = nextListener++;
            listeners.put(token, listener);
            return token;
        }
    }

    public static void removeInteractionListener(int token) {
        synchronized (LOCK) {
            listeners.remove(token);
        }
    }

    public static int addCrossingListener(CrossingListener listener) {
        synchronized (LOCK) {
            int token = nextListener++;
            crossingListeners.put(token, listener);
            return token;
        }
    }

    public static void removeCrossingListener(int token) {
        synchronized (LOCK) {
            crossingListeners.remove(token);
        }
    }

    /** Returns every unacked geofence crossing line as tab-separated escaped fields: deliveryId\tfenceId\tenter|exit\tepochMs. */
    public static String[] pendingCrossings(Context ctx) throws IOException {
        synchronized (LOCK) {
            return LapisRecords.read(new File(ctx.getFilesDir(), CROSSINGS_FILE)).toArray(new String[0]);
        }
    }

    public static void ackCrossing(Context ctx, String deliveryId) throws IOException {
        if (deliveryId == null) return;
        synchronized (LOCK) {
            LapisRecords.removeStartingWith(new File(ctx.getFilesDir(), CROSSINGS_FILE), escape(deliveryId) + "\t");
        }
    }

    private static void recordCrossing(Context ctx, String fenceId, boolean entering) {
        String deliveryId = UUID.randomUUID().toString();
        long epochMs = System.currentTimeMillis();
        String row = escape(deliveryId) + "\t" + escape(fenceId) + "\t" + (entering ? "enter" : "exit") + "\t" + epochMs;
        List<CrossingListener> snap;
        synchronized (LOCK) {
            try {
                LapisRecords.append(new File(ctx.getFilesDir(), CROSSINGS_FILE), row);
            } catch (IOException e) {
                // Who listens now still hears of it; it does not come again after a restart
                Log.e(TAG, "a delivery could not be kept", e);
            }
            snap = new ArrayList<>(crossingListeners.values());
        }
        for (CrossingListener l : snap) {
            l.onCrossing(deliveryId, fenceId, entering, epochMs);
        }
    }

    private static final String EXTRA_TOKEN = "lith.receiver.token";
    private static final String TOKEN_FILE = "lith-receiver.token";
    private static byte[] token;

    /** The per-install secret of our own PendingIntents. Kept in no-backup storage so it outlives the process: alarms,
     *  notification actions and geofences armed before Android killed the app still authenticate after a restart. */
    private static byte[] token(Context ctx) {
        synchronized (LOCK) {
            if (token != null) return token;
            File file = new File(ctx.getNoBackupFilesDir(), TOKEN_FILE);
            try {
                byte[] saved = Files.readAllBytes(file.toPath());
                if (saved.length == 16) return token = saved;
            } catch (IOException ignored) {
            }
            byte[] fresh = new byte[16];
            new java.security.SecureRandom().nextBytes(fresh);
            File tmp = new File(file.getPath() + ".tmp");
            try {
                Files.write(tmp.toPath(), fresh);
                if (!tmp.renameTo(file)) Log.e(TAG, "the alarm token was not saved");
            } catch (IOException e) {
                Log.e(TAG, "the alarm token was not saved", e);
            }
            return token = fresh;
        }
    }

    private static Intent authenticatedIntent(Context ctx, Class<?> target) {
        return new Intent(ctx, target).putExtra(EXTRA_TOKEN, token(ctx));
    }

    private static boolean authentic(Context ctx, Intent intent) {
        return MessageDigest.isEqual(token(ctx), intent.getByteArrayExtra(EXTRA_TOKEN));
    }

    /** From LapisActivity (exported, hence the token): a tapped notification opened it. False: another kind of launch. */
    static boolean opened(Context ctx, Intent intent) {
        if (!intent.hasExtra(EXTRA_TOKEN) || !authentic(ctx, intent)) return false;
        String noticeId = intent.getStringExtra(EXTRA_NOTICE_ID);
        if (noticeId != null) recordInteraction(ctx, noticeId, null, null);
        return true;
    }

    private static final class Fence {
        final PendingIntent intent;
        final double latitude, longitude;
        final float radius;

        Fence(PendingIntent intent, double latitude, double longitude, float radius) {
            this.intent = intent;
            this.latitude = latitude;
            this.longitude = longitude;
            this.radius = radius;
        }

        void register(LocationManager manager) {
            manager.addProximityAlert(latitude, longitude, radius, -1L, intent);
        }
    }

    private static final LinkedHashMap<String, LapisOwner<Fence>> fences = new LinkedHashMap<>();

    /** Android keeps every circle of a PendingIntent, also those of an earlier process: the one this id had goes first. */
    public static int addGeofence(Context ctx, String fenceId, double latitude, double longitude, float radius) {
        if (!(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 && radius > 0 && Float.isFinite(radius)))
            throw new IllegalArgumentException("invalid geofence");
        LocationManager manager = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
        if (manager == null) return 0;
        Intent intent = authenticatedIntent(ctx, LapisReceiver.class);
        intent.setAction("lith.fence." + fenceId);
        intent.putExtra(EXTRA_EVENT, EVENT_GEOFENCE_CROSSING);
        intent.putExtra(EXTRA_FENCE_ID, fenceId);
        // Proximity alerts inject KEY_PROXIMITY_ENTERING extra into the PendingIntent, so FLAG_MUTABLE is required on API 31+.
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | 0x02000000;
        int req = ("fence\0" + fenceId).hashCode();
        synchronized (fences) {
            PendingIntent pi = PendingIntent.getBroadcast(ctx, req, intent, flags);
            if (pi == null) throw new IllegalStateException("failed to create geofence PendingIntent");
            LapisOwner<Fence> previous = fences.get(fenceId);
            Fence next = new Fence(pi, latitude, longitude, radius);
            manager.removeProximityAlert(pi);
            try {
                next.register(manager);
            } catch (RuntimeException failure) {
                if (previous != null) {
                    try { previous.value.register(manager); }
                    catch (RuntimeException rollback) { failure.addSuppressed(rollback); }
                }
                throw failure;
            }
            LapisOwner<Fence> owner = new LapisOwner<>(next);
            fences.put(fenceId, owner);
            return owner.token;
        }
    }

    public static void removeGeofence(Context ctx, String fenceId, int token) {
        synchronized (fences) {
            LapisOwner<Fence> owner = fences.get(fenceId);
            if (!LapisOwner.owns(owner, token)) return;
            LocationManager manager = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
            manager.removeProximityAlert(owner.value.intent);
            owner.value.intent.cancel();
            fences.remove(fenceId);
        }
    }

    private static String escape(String s) {
        if (s == null) return "\\0";
        return s.replace("\\", "\\\\").replace("\t", "\\t").replace("\n", "\\n").replace("\r", "\\r");
    }

    private static String unescape(String s) {
        if ("\\0".equals(s)) return null;
        StringBuilder out = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\' && i + 1 < s.length()) {
                char n = s.charAt(++i);
                if (n == 't') out.append('\t');
                else if (n == 'n') out.append('\n');
                else if (n == 'r') out.append('\r');
                else out.append(n);
            } else {
                out.append(c);
            }
        }
        return out.toString();
    }

    /** Returns every unacked interaction line as tab-separated escaped fields: deliveryId\tnoticeId\tactionId\treply. */
    public static String[] pendingInteractions(Context ctx) throws IOException {
        synchronized (LOCK) {
            return LapisRecords.read(new File(ctx.getFilesDir(), INTERACTIONS_FILE)).toArray(new String[0]);
        }
    }

    public static void ackInteraction(Context ctx, String deliveryId) throws IOException {
        if (deliveryId == null) return;
        synchronized (LOCK) {
            LapisRecords.removeStartingWith(new File(ctx.getFilesDir(), INTERACTIONS_FILE), escape(deliveryId) + "\t");
        }
    }

    private static void recordInteraction(Context ctx, String noticeId, String actionId, String reply) {
        String deliveryId = UUID.randomUUID().toString();
        String row = escape(deliveryId) + "\t" + escape(noticeId) + "\t" + escape(actionId) + "\t" + escape(reply);
        List<InteractionListener> snap;
        synchronized (LOCK) {
            try {
                LapisRecords.append(new File(ctx.getFilesDir(), INTERACTIONS_FILE), row);
            } catch (IOException e) {
                // Who listens now still hears of it; it does not come again after a restart
                Log.e(TAG, "a delivery could not be kept", e);
            }
            snap = new ArrayList<>(listeners.values());
        }
        for (InteractionListener l : snap) {
            l.onInteraction(deliveryId, noticeId, actionId, reply);
        }
    }

    /**
     * Builds the explicit PendingIntent for a notification body tap (actionId == null: it brings the application to the front;
     * Android does not let a receiver do that) or action button (the receiver records it, the application stays where it is).
     */
    public static PendingIntent notificationPendingIntent(Context ctx, String noticeId, String actionId, boolean mutable) {
        Intent intent = authenticatedIntent(ctx, actionId == null ? LapisActivity.class : LapisReceiver.class);
        intent.setAction("lith.notif." + noticeId + "." + (actionId == null ? "_tap" : actionId));
        intent.putExtra(EXTRA_EVENT, EVENT_NOTIFICATION_ACTION);
        intent.putExtra(EXTRA_NOTICE_ID, noticeId);
        if (actionId != null) intent.putExtra(EXTRA_ACTION_ID, actionId);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (mutable ? 0x02000000 : 0x04000000); // FLAG_MUTABLE : FLAG_IMMUTABLE
        int req = (noticeId + "\0" + (actionId == null ? "" : actionId)).hashCode();
        if (actionId == null) return PendingIntent.getActivity(ctx, req, intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags);
        return PendingIntent.getBroadcast(ctx, req, intent, flags);
    }

    /** Builds the explicit PendingIntent for an exact alarm. */
    public static PendingIntent alarmPendingIntent(Context ctx, String noticeId, boolean noCreate) {
        Intent intent = authenticatedIntent(ctx, LapisReceiver.class);
        intent.setAction("lith.alarm." + noticeId);
        intent.putExtra(EXTRA_EVENT, EVENT_EXACT_ALARM);
        intent.putExtra(EXTRA_NOTICE_ID, noticeId);
        int flags = (noCreate ? PendingIntent.FLAG_NO_CREATE : PendingIntent.FLAG_UPDATE_CURRENT) | 0x04000000;
        int req = ("alarm\0" + noticeId).hashCode();
        return PendingIntent.getBroadcast(ctx, req, intent, flags);
    }

    private static File alarmFile(Context ctx, String noticeId) { return noticeFile(ctx, noticeId, ".alarm"); }

    private static File iconFile(Context ctx, String noticeId) { return noticeFile(ctx, noticeId, ".png"); }

    /** The icon (a PNG) of the notice that Java posts next under this id; null: the system's. An alarm posts it after a restart too. */
    public static void setNoticeIcon(Context ctx, String noticeId, byte[] png) throws IOException {
        synchronized (LOCK) {
            File file = iconFile(ctx, noticeId);
            file.delete();
            if (png == null) return;
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(png);
            }
        }
    }

    /** The icon left by setNoticeIcon, which is used once. */
    private static Icon takeIcon(Context ctx, String noticeId) {
        synchronized (LOCK) {
            File file = iconFile(ctx, noticeId);
            try {
                byte[] png = Files.readAllBytes(file.toPath());
                return Icon.createWithData(png, 0, png.length);
            } catch (IOException e) {
                return Icon.createWithResource("android", android.R.drawable.ic_dialog_info);
            } finally {
                file.delete();
            }
        }
    }

    private static File noticeFile(Context ctx, String noticeId, String extension) {
        File dir = new File(ctx.getFilesDir(), ALARMS_DIR);
        dir.mkdirs();
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(noticeId.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(32);
            for (int i = 0; i < 16; i++) hex.append(String.format("%02x", hash[i] & 0xff));
            return new File(dir, hex + extension);
        } catch (Exception e) {
            return new File(dir, Integer.toHexString(noticeId.hashCode()) + extension);
        }
    }

    /** Persists a scheduled exact alarm for cold-start delivery and BOOT_COMPLETED re-registration. */
    public static void saveAlarm(Context ctx, String id, long epochMs, String title, String body, String channelId, String[] actionRows) throws IOException {
        List<String> lines = new ArrayList<>();
        lines.add(escape(id));
        lines.add(Long.toString(epochMs));
        lines.add(escape(title));
        lines.add(escape(body));
        lines.add(escape(channelId));
        if (actionRows != null) {
            for (String row : actionRows) lines.add(row);
        }
        synchronized (LOCK) {
            LapisRecords.write(alarmFile(ctx, id), lines);
        }
    }

    public static void removeAlarm(Context ctx, String id) throws IOException {
        synchronized (LOCK) {
            LapisRecords.delete(alarmFile(ctx, id));
            iconFile(ctx, id).delete();
        }
    }

    /** A press on a locked device asks for the unlock before the intent is sent. API 31. */
    public static void requireAuthentication(Notification.Action.Builder action) {
        action.setAuthenticationRequired(true);
    }

    /** The notice as Java posts it (exact alarms, the foreground service): the default channel is created on first use. */
    static Notification.Builder noticeBuilder(Context ctx, NotificationManager nm, String id, String title, String body, String channelId, List<String> actionRows) {
        String ch = (channelId == null || channelId.isEmpty()) ? DEFAULT_CHANNEL_ID : channelId;
        if (DEFAULT_CHANNEL_ID.equals(ch)) {
            nm.createNotificationChannel(new NotificationChannel(DEFAULT_CHANNEL_ID, DEFAULT_CHANNEL_NAME, NotificationManager.IMPORTANCE_DEFAULT));
        }
        Notification.Builder b = new Notification.Builder(ctx, ch)
                .setContentTitle(title)
                .setSmallIcon(takeIcon(ctx, id))
                .setAutoCancel(true)
                .setContentIntent(notificationPendingIntent(ctx, id, null, false));
        if (body != null) b.setContentText(body).setStyle(new Notification.BigTextStyle().bigText(body));
        for (String row : actionRows) {
            String[] parts = row.split("\t", -1);
            if (parts.length < 2) continue;
            String aId = unescape(parts[0]);
            String aTitle = unescape(parts[1]);
            String placeholder = parts.length >= 3 ? unescape(parts[2]) : null;
            if (aId == null || aTitle == null) continue;
            boolean locked = parts.length >= 4 && "locked".equals(parts[3]);
            if (locked && Build.VERSION.SDK_INT < 31) continue; // canRequireAuthentication() said so
            boolean hasReply = placeholder != null;
            PendingIntent pi = notificationPendingIntent(ctx, id, aId, hasReply);
            @SuppressWarnings("deprecation")
            Notification.Action.Builder ab = new Notification.Action.Builder(0, aTitle, pi);
            if (locked) requireAuthentication(ab);
            if (hasReply) {
                ab.addRemoteInput(new RemoteInput.Builder(EXTRA_REPLY_KEY).setLabel(placeholder).build());
            }
            b.addAction(ab.build());
        }
        return b;
    }

    /** Posts the notice of an alarm and forgets it. One that cannot be read now stays, for the next start of the device. */
    private static void fireAlarm(Context ctx, String noticeId) {
        synchronized (LOCK) {
            File file = alarmFile(ctx, noticeId);
            try {
                List<String> lines = LapisRecords.read(file);
                if (lines.size() < 5) {
                    LapisRecords.delete(file);
                    return;
                }
                String id = unescape(lines.get(0));
                String title = unescape(lines.get(2));
                NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
                if (id != null && title != null && nm != null) {
                    nm.notify(id, 0, noticeBuilder(ctx, nm, id, title, unescape(lines.get(3)), unescape(lines.get(4)), lines.subList(5, lines.size())).build());
                }
                LapisRecords.delete(file);
            } catch (IOException e) {
                Log.e(TAG, "the alarm of a notice", e);
            }
        }
    }

    private static void rescheduleAll(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        // Without the permission nothing can be scheduled; what is due is shown all the same.
        boolean exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
        File dir = new File(ctx.getFilesDir(), ALARMS_DIR);
        File[] files = dir.listFiles();
        if (files == null) return;
        long now = System.currentTimeMillis();
        for (File f : files) {
            if (!f.getName().endsWith(".alarm")) continue;
            List<String> lines;
            try {
                lines = LapisRecords.read(f);
            } catch (IOException e) {
                Log.e(TAG, "a saved alarm", e);
                continue;
            }
            if (lines.size() < 5) { f.delete(); continue; }
            String id = unescape(lines.get(0));
            long epochMs;
            try { epochMs = Long.parseLong(lines.get(1)); } catch (NumberFormatException e) { f.delete(); continue; }
            if (id == null) { f.delete(); continue; }
            if (epochMs <= now) {
                fireAlarm(ctx, id);
            } else if (exact) {
                PendingIntent pi = alarmPendingIntent(ctx, id, false);
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, epochMs, pi);
            }
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED".equals(action)) {
            rescheduleAll(context);
            return;
        }
        if (!authentic(context, intent)) return;
        String event = intent.getStringExtra(EXTRA_EVENT);
        if (EVENT_NOTIFICATION_ACTION.equals(event)) {
            String noticeId = intent.getStringExtra(EXTRA_NOTICE_ID);
            if (noticeId == null) return;
            String actionId = intent.getStringExtra(EXTRA_ACTION_ID);
            String reply = null;
            Bundle results = RemoteInput.getResultsFromIntent(intent);
            if (results != null) {
                CharSequence seq = results.getCharSequence(EXTRA_REPLY_KEY);
                if (seq != null) reply = seq.toString();
            }
            recordInteraction(context, noticeId, actionId, reply);
            if (reply != null) {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) nm.cancel(noticeId, 0);
            }
        } else if (EVENT_EXACT_ALARM.equals(event)) {
            String noticeId = intent.getStringExtra(EXTRA_NOTICE_ID);
            if (noticeId != null) fireAlarm(context, noticeId);
        } else if (EVENT_GEOFENCE_CROSSING.equals(event)) {
            String fenceId = intent.getStringExtra(EXTRA_FENCE_ID);
            if (fenceId != null) {
                boolean entering = intent.getBooleanExtra(LocationManager.KEY_PROXIMITY_ENTERING, true);
                recordCrossing(context, fenceId, entering);
            }
        }
    }
}
