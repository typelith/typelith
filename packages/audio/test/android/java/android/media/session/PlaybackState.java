package android.media.session;

public class PlaybackState {
    public static final long ACTION_SKIP_TO_NEXT = 32, ACTION_SKIP_TO_PREVIOUS = 16, ACTION_PLAY = 4, ACTION_PAUSE = 2, ACTION_SEEK_TO = 256, PLAYBACK_POSITION_UNKNOWN = -1;
    public static final int STATE_PAUSED = 2, STATE_PLAYING = 3, STATE_ERROR = 7;
    public long actions, position;
    public int state;
    public static class Builder {
        private final PlaybackState made = new PlaybackState();
        public Builder setActions(long actions) { made.actions = actions; return this; }
        public Builder setState(int state, long position, float speed) { made.state = state; made.position = position; return this; }
        public PlaybackState build() { return made; }
    }
}
