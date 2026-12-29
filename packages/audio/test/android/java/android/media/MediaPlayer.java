package android.media;

/** Plays nothing. {@code ONE} is the last one made, {@code started} runs inside start() when it already plays. */
public class MediaPlayer {
    public interface OnBufferingUpdateListener { void onBufferingUpdate(MediaPlayer mp, int percent); }
    public static boolean defer;
    public static int live;
    public boolean released;
    public Thread contentThread, surfaceThread, prepareThread;
    public MediaPlayer next;
    public OnBufferingUpdateListener buffering;
    public MediaDataSource input;
    public android.net.Uri address;
    public java.util.Map<String, String> headers;
    public interface OnPreparedListener { void onPrepared(MediaPlayer mp); }
    public interface OnErrorListener { boolean onError(MediaPlayer mp, int what, int extra); }
    public interface OnCompletionListener { void onCompletion(MediaPlayer mp); }
    public static MediaPlayer ONE;
    public static Runnable started;
    public boolean broken;
    private OnPreparedListener prepared;
    private OnErrorListener error;
    private OnCompletionListener completion;
    private volatile boolean playing;
    private int position;

    public MediaPlayer() { ONE = this; live++; }
    public void setAudioAttributes(AudioAttributes a) {}
    public void setDataSource(String url) {}
    public void setDataSource(MediaDataSource source) { input = source; }
    public void setDataSource(android.content.Context ctx, android.net.Uri uri, java.util.Map<String, String> fields) throws java.io.IOException {
        if ("content".equals(uri.getScheme())) contentThread = Thread.currentThread();
        else if ("https".equals(uri.getScheme())) {
            address = uri;
            headers = fields;
        } else throw new AssertionError("unexpected decoder URL");
    }
    public void setOnBufferingUpdateListener(OnBufferingUpdateListener listener) { buffering = listener; }
    public void setNextMediaPlayer(MediaPlayer following) { next = following; }
    public int getDuration() { return 8000; }
    public void setOnPreparedListener(OnPreparedListener l) { prepared = l; }
    public void setOnErrorListener(OnErrorListener l) { error = l; }
    public void setOnCompletionListener(OnCompletionListener l) { completion = l; }
    public void prepareAsync() { prepareThread = Thread.currentThread(); if (!defer) ready(); }
    public void ready() { prepared.onPrepared(this); }
    public void start() {
        if (broken) throw new IllegalStateException("start");
        playing = true;
        if (started != null) started.run();
    }
    public void pause() { playing = false; }
    public void stop() { playing = false; }
    public void release() {
        if (released) throw new AssertionError("double release");
        released = true;
        playing = false;
        live--;
    }
    public void seekTo(int ms) { position = ms; }
    public boolean isPlaying() { return playing; }
    public int getCurrentPosition() { return position; }

    public void handoff() {
        playing = false;
        if (next != null) next.start();
    }
    public void end() { handoff(); lateEnd(); }
    /** Its end is delivered when it was started again. */
    public void lateEnd() { if (completion != null) completion.onCompletion(this); }
    public void fail() { playing = false; error.onError(this, 100, 0); }

    public static final int SEEK_CLOSEST = 3;
    public static class TrackInfo {
        public static final int MEDIA_TRACK_TYPE_VIDEO = 1;
        public int getTrackType() { return MEDIA_TRACK_TYPE_VIDEO; }
    }
    public static class PlaybackParams {
        public PlaybackParams setSpeed(float speed) { return this; }
    }
    public interface OnInfoListener { boolean onInfo(MediaPlayer mp, int what, int extra); }
    public interface OnVideoSizeChangedListener { void onVideoSizeChanged(MediaPlayer mp, int w, int h); }
    public OnInfoListener info;
    public static boolean rejectSurface;
    public void setSurface(Object surface) {
        surfaceThread = Thread.currentThread();
        if (rejectSurface) throw new IllegalArgumentException();
    }
    public void setOnInfoListener(OnInfoListener l) { info = l; }
    public void setOnVideoSizeChangedListener(OnVideoSizeChangedListener l) {}
    public void setVolume(float left, float right) {}
    public PlaybackParams getPlaybackParams() { return new PlaybackParams(); }
    public void setPlaybackParams(PlaybackParams p) {}
    public TrackInfo[] getTrackInfo() { return new TrackInfo[] { new TrackInfo() }; }
    public int getVideoWidth() { return 640; }
    public int getVideoHeight() { return 360; }
    public void seekTo(long ms, int mode) { seekTo((int) ms); }
}
