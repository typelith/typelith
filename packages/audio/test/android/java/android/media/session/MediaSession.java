package android.media.session;

public class MediaSession {
    public static MediaSession ONE;
    public Callback callback;
    public PlaybackState state;
    public android.media.MediaMetadata metadata;
    public MediaSession(android.content.Context ctx, String tag) { ONE = this; }
    public void setCallback(Callback c, android.os.Handler h) { callback = c; }
    public void setPlaybackState(PlaybackState s) { state = s; }
    public void setMetadata(android.media.MediaMetadata m) { metadata = m; }
    public void setActive(boolean active) {}
    public abstract static class Callback {
        public void onSkipToNext() {}
        public void onSkipToPrevious() {}
        public void onPlay() {}
        public void onPause() {}
        public void onSeekTo(long pos) {}
    }
}
