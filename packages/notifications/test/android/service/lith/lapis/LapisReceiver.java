package lith.lapis;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import java.util.List;

final class LapisReceiver {
    static int builds;
    static void setNoticeIcon(Context ctx, String id, byte[] icon) { builds++; }
    static Notification.Builder noticeBuilder(Context c, NotificationManager m, String id, String title, String body, String channel, List<String> actions) {
        return new Notification.Builder();
    }
}
