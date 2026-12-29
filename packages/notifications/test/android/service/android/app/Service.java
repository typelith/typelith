package android.app;

public class Service extends android.content.Context {
    public static final int START_NOT_STICKY = 2, STOP_FOREGROUND_REMOVE = 1;
    public int onStartCommand(android.content.Intent intent, int flags, int startId) { return START_NOT_STICKY; }
    public void onTaskRemoved(android.content.Intent root) {}
    public void onTimeout(int startId, int type) {}
    public void onDestroy() {}
    public android.os.IBinder onBind(android.content.Intent intent) { return null; }
    public final void startForeground(int id, Notification n, int type) {}
    public final void stopForeground(int flags) {}
    /** What the last stopSelf() was for: a start id, or 0 for all of them. */
    public int stopped = -1;
    public final void stopSelf() { stopped = 0; }
    public final void stopSelf(int startId) { stopped = startId; }
}
