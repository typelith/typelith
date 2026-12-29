package android.app;

public class Notification {
    public static final int FOREGROUND_SERVICE_IMMEDIATE = 1;
    public static class Action {
        public static class Builder {
            public Builder(android.graphics.drawable.Icon icon, CharSequence title, PendingIntent intent) {}
            public Action build() { return null; }
        }
    }
    public static class Builder {
        public Builder setAutoCancel(boolean v) { return this; }
        public Builder setOngoing(boolean v) { return this; }
        public Builder setOnlyAlertOnce(boolean v) { return this; }
        public Builder setProgress(int max, int now, boolean unknown) { return this; }
        public Builder setForegroundServiceBehavior(int v) { return this; }
        public Builder addAction(Action a) { return this; }
        public Notification build() { return new Notification(); }
    }
}
