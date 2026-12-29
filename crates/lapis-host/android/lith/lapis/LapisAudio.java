package lith.lapis;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.MediaPlayer;
import android.media.MediaRecorder;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Pure framework Android audio coordinator, playback ({@link MediaPlayer} + framework {@link MediaSession}),
 * and recording ({@link MediaRecorder}) adapter for {@code @lapisui/audio} & {@code @lapisui/audio/record}.
 * Zero AndroidX; audio-focus and becoming-noisy coordination across all players.
 */
public final class LapisAudio {
    private LapisAudio() {}

    public interface OpenCallback {
        void onResult(int id, String errorCode, String errorMessage);
    }

    public interface OpCallback {
        void onResult(String errorCode, String errorMessage);
    }

    /** {@code state}: paused, playing, ended or failed; {@code error} ("CODE:message") only for failed. */
    public interface StatusCallback {
        void onStatus(String state, String error);
    }

    public interface TrackCallback { void onTrack(int track); }
    public interface CommandCallback { void onCommand(String command); }

    public interface StopRecordCallback {
        void onResult(String path, String mimeType, long size, String errorCode, String errorMessage);
    }

    // ---- Process-wide audio focus ----
    private static final Object COORD_LOCK = new Object();
    private static final CopyOnWriteArrayList<Runnable> activePauseHooks = new CopyOnWriteArrayList<>();
    private static AudioFocusRequest focusRequest;
    private static BroadcastReceiver noisyReceiver;
    private static boolean hasFocus;

    private static final AudioManager.OnAudioFocusChangeListener FOCUS_LISTENER = focusChange -> {
        // Without the focus, the next play() asks for it again.
        if (focusChange == AudioManager.AUDIOFOCUS_GAIN) synchronized (COORD_LOCK) { hasFocus = focusRequest != null; }
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS
                || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            synchronized (COORD_LOCK) { hasFocus = false; }
            pauseAllActive();
        }
    };

    private static void pauseAllActive() {
        List<Runnable> hooks = new ArrayList<>(activePauseHooks);
        for (Runnable r : hooks) {
            try { r.run(); } catch (Throwable ignored) {}
        }
    }

    static boolean requestMediaFocus(Context ctx, Runnable onPause) {
        if (onPause != null && !activePauseHooks.contains(onPause)) activePauseHooks.add(onPause);
        synchronized (COORD_LOCK) {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return false;
            if (!hasFocus) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build();
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(attrs)
                        .setOnAudioFocusChangeListener(FOCUS_LISTENER, new Handler(Looper.getMainLooper()))
                        .build();
                int res = am.requestAudioFocus(focusRequest);
                hasFocus = (res == AudioManager.AUDIOFOCUS_REQUEST_GRANTED);
            }
            if (!hasFocus) return false;
            if (noisyReceiver == null) {
                noisyReceiver = new BroadcastReceiver() {
                    @Override
                    public void onReceive(Context context, Intent intent) {
                        if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                            pauseAllActive();
                        }
                    }
                };
                try {
                    ctx.getApplicationContext().registerReceiver(
                            noisyReceiver, new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY));
                } catch (Throwable ignored) {
                    noisyReceiver = null;
                }
            }
            return true;
        }
    }

    static void releaseMediaFocus(Context ctx, Runnable onPause) {
        if (onPause != null) activePauseHooks.remove(onPause);
        synchronized (COORD_LOCK) {
            if (!activePauseHooks.isEmpty()) return;
            if (noisyReceiver != null) {
                try { ctx.getApplicationContext().unregisterReceiver(noisyReceiver); } catch (Throwable ignored) {}
                noisyReceiver = null;
            }
            if (focusRequest != null) {
                AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
                if (am != null) am.abandonAudioFocusRequest(focusRequest);
                hasFocus = false;
                focusRequest = null;
            }
        }
    }

    // ---- MediaSession (framework android.media.session.MediaSession, 0 AndroidX) ----
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final Object SESSION_LOCK = new Object();
    private static MediaSession mediaSession;
    private static int nowPlayingOwner = -1;

    private static MediaSession ensureSession(Context ctx) {
        synchronized (SESSION_LOCK) {
            if (mediaSession == null) {
                mediaSession = new MediaSession(ctx.getApplicationContext(), "LapisAudio");
                mediaSession.setCallback(new MediaSession.Callback() {
                    @Override public void onPlay() {
                        PlayerEntry e = nowPlaying();
                        if (e != null) play(e.appCtx, e.id);
                    }
                    @Override public void onPause() {
                        PlayerEntry e = nowPlaying();
                        if (e != null) pause(e.id);
                    }
                    @Override public void onSkipToNext() { command("next"); }
                    @Override public void onSkipToPrevious() { command("previous"); }
                    private void command(String name) {
                        PlayerEntry e = nowPlaying();
                        if (e != null) for (CommandCallback cb : e.commands.values()) cb.onCommand(name);
                    }
                    @Override public void onSeekTo(long pos) {
                        PlayerEntry e = nowPlaying();
                        if (e != null) seek(e.id, (int) Math.max(0, Math.min(pos, Integer.MAX_VALUE)));
                    }
                }, MAIN);
            }
            return mediaSession;
        }
    }

    private static PlayerEntry nowPlaying() {
        synchronized (SESSION_LOCK) { return players.get(nowPlayingOwner); }
    }

    /** The session shows what the player that owns it does. */
    private static void updateSession(PlayerEntry e, long positionMs) {
        synchronized (SESSION_LOCK) {
            if (mediaSession == null || nowPlayingOwner != e.id) return;
            boolean playing = "playing".equals(e.status);
            int state = playing ? PlaybackState.STATE_PLAYING : e.error != null ? PlaybackState.STATE_ERROR : PlaybackState.STATE_PAUSED;
            mediaSession.setPlaybackState(new PlaybackState.Builder()
                    .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_SEEK_TO
                            | (e.commands.isEmpty() ? 0 : PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS))
                    .setState(state, positionMs, playing ? 1.0f : 0.0f)
                    .build());
        }
    }

    // ---- Players ----
    // The optional video firmware supplies a picture sink. Audio-only builds have no dependency on it.
    interface Output {
        default void probe(Uri uri, Map<String, String> headers, MediaHttp input) {}
        default void stop() {}
        void attach(PlayerEntry entry, MediaPlayer player, Uri uri, Map<String, String> headers);
        void prepared(MediaPlayer player);
        void start(MediaPlayer player);
        boolean receivedFrame();
        default String pendingError() { return null; }
        default String[] refusal() { return null; }
        default void decoderError(PlayerEntry entry, String message) { entry.current.fail("INTERNAL", message); }
        void seek(MediaPlayer player, int ms);
        void close();
    }

    // The application's thread and the main thread (the system's buttons, the focus, MediaPlayer's own events) both work a player.
    // Each holds the entry while it does and tells, so the last status told is what the player does. Taken before the other locks.
    static final class PlayerEntry {
        final int id = nextPlayerId.getAndIncrement();
        final Context appCtx;
        boolean closed, waiting;
        String error, status = "paused";
        Track current, next;
        Output output;
        int track;
        final ConcurrentHashMap<Integer, StatusCallback> watchers = new ConcurrentHashMap<>();
        final ConcurrentHashMap<Integer, TrackCallback> tracks = new ConcurrentHashMap<>();
        final ConcurrentHashMap<Integer, CommandCallback> commands = new ConcurrentHashMap<>();
        final Runnable pauseHook = () -> pause(id);

        PlayerEntry(Context ctx) { appCtx = ctx.getApplicationContext(); }

        void tell(String now) {
            if (now.equals(status)) return;
            status = now;
            for (StatusCallback w : watchers.values()) w.onStatus(status, error);
        }

        void refreshSession() {
            updateSession(this, error == null && current.ready ? current.mp.getCurrentPosition() : PlaybackState.PLAYBACK_POSITION_UNKNOWN);
        }

        void finish(String failure) {
            waiting = false;
            error = failure;
            tell(error == null ? "ended" : "failed");
            refreshSession();
            releaseMediaFocus(appCtx, pauseHook);
        }

        void discard(String code) {
            if (next == null) return;
            Track old = next;
            next = null;
            old.release();
            old.answer(code, "next track cancelled");
        }

        // The framework can start the linked player before delivering the old one's completion.
        void followHandoff() {
            if (next != null && next.linked && "playing".equals(status) && next.mp.isPlaying()) advance();
        }

        void advance() {
            if (next == null) { finish(null); return; }
            waiting = true;
            if (next.mp == null && next.source == null && next.pending == null) {
                next.prepare(); // A previously ready decoder failed. Retry once, at the boundary.
                return;
            }
            if (!next.ready || !"playing".equals(status)) return;
            if (!next.linked) {
                try { next.mp.start(); }
                catch (RuntimeException ex) { discard("INTERNAL"); finish("INTERNAL:cannot start next track"); return; }
            }
            Track old = current;
            current = next;
            current.linked = false;
            next = null;
            waiting = false;
            old.release();
            track++;
            synchronized (SESSION_LOCK) {
                if (nowPlayingOwner == id) mediaSession.setMetadata(null);
            }
            refreshSession();
            for (TrackCallback w : tracks.values()) w.onTrack(track);
        }

        // The track identity follows its decoder through promotion. Released decoders may still have events queued.
        final class Track {
            final String url;
            final Map<String, String> headers;
            OpCallback pending;
            MediaPlayer mp;
            MediaHttp source;
            int connection; // 0 local file, 1 HTTP, 2 HTTPS
            boolean ready, linked, live, loading;
            int percent, position;

            Track(String url, Map<String, String> headers, OpCallback pending) {
                this.url = url;
                this.headers = headers;
                this.pending = pending;
            }

            String operationError(Throwable t) {
                return "INTERNAL:" + (headers == null || headers.isEmpty() ? t.toString() : "media operation failed");
            }

            void answer(String code, String message) {
                OpCallback cb = pending;
                pending = null;
                if (cb != null) cb.onResult(code, message);
            }

            void release() {
                if (source != null) { source.close(); source = null; }
                if (mp == null) return;
                if (linked && current != this && current.mp != null) {
                    try { current.mp.setNextMediaPlayer(null); } catch (IllegalStateException ignored) {}
                }
                if (!loading) mp.release(); // The worker still owns it during setDataSource.
                linked = ready = loading = false;
                mp = null;
            }

            void fail(String code, String message) {
                if (source != null && source.failure != null) { code = source.failure[0]; message = source.failure[1]; }
                if (this == current && pending == null) {
                    discard("INTERNAL");
                    if (ready) try { position = Math.max(position, mp.getCurrentPosition()); } catch (RuntimeException ignored) {}
                    release();
                    if (output != null) output.stop();
                    finish(code + ":" + message);
                    return;
                }
                boolean wasReady = ready;
                release();
                if (this == next) {
                    if (wasReady && !waiting) return; // retain only the request until completion
                    next = null;
                    if (pending == null) finish(code + ":" + message);
                    else if (waiting) finish(null);
                }
                answer(code, message);
            }

            void prepare() {
                MAIN.post(() -> {
                    synchronized (PlayerEntry.this) {
                        if (closed || error != null || (this != current && this != next)) return;
                        try { load(); }
                        catch (Exception ex) { prepareFailed(ex); }
                    }
                });
            }

            void prepareFailed(Exception ex) {
                if (connection == 1 && ex instanceof SecurityException) fail("SYSTEM_POLICY", MediaHttp.REFUSED);
                else if (output == null) fail("INTERNAL", "cannot prepare audio");
                else output.decoderError(PlayerEntry.this, "cannot prepare video (" + ex.getClass().getSimpleName() + ")");
            }

            void load() throws Exception {
                Uri uri = Uri.parse(url);
                boolean http = "http".equalsIgnoreCase(uri.getScheme());
                boolean network = http || "https".equalsIgnoreCase(uri.getScheme());
                connection = http ? 1 : network ? 2 : 0;
                if (headers != null && !headers.isEmpty()) {
                    if (!network) { fail("UNSUPPORTED_OPTION", "headers require a network URL"); return; }
                    for (String key : headers.keySet()) {
                        if ("android-allow-cross-domain-redirect".equalsIgnoreCase(key) || "Host".equalsIgnoreCase(key)) {
                            fail("UNSUPPORTED_OPTION", "reserved media request option");
                            return;
                        }
                    }
                }
                if (network) {
                    Bundle data = http ? appCtx.getPackageManager().getApplicationInfo(appCtx.getPackageName(), PackageManager.GET_META_DATA).metaData : null;
                    String policy = data == null ? null : data.getString("android.cleartextMedia");
                    if (http && policy == null) throw new SecurityException();
                    MediaHttp input = new MediaHttp(new java.net.URL(url), policy, headers);
                    source = input;
                    new Thread(() -> {
                        try {
                            input.connect(0);
                            if (input.live() && output != null) output.probe(uri, headers, input);
                        } catch (Exception ex) { input.record(ex); }
                        MAIN.post(() -> connected(input));
                    }, "MediaHttp").start();
                } else decode(uri);
            }

            void connected(MediaHttp input) {
                synchronized (PlayerEntry.this) {
                    if (source != input) return; // cancelled during DNS or redirects
                    if (input.failure != null) { fail(input.failure[0], input.failure[1]); return; }
                    live = input.live();
                    if (input.encrypted()) connection = 2;
                    if (connection == 2 && !live) source = null;
                    else input.onFailure = () -> MAIN.post(() -> connected(input));
                    try { decode(Uri.parse(input.address())); } catch (Exception ex) { prepareFailed(ex); }
                }
            }

            void decode(Uri uri) throws IOException {
                percent = connection == 0 ? 100 : 0;
                mp = new MediaPlayer();
                mp.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build());
                if (connection == 0 && output != null) {
                    MediaPlayer local = mp;
                    new Thread(() -> {
                        try {
                            localSource(local, uri);
                            output.probe(uri, headers, null);
                        } catch (Exception ex) { MAIN.post(() -> localReady(local, uri, ex)); return; }
                        MAIN.post(() -> localReady(local, uri, null));
                    }, "LapisVideo-source").start();
                    loading = true;
                    return;
                }
                Map<String, String> fields = headers;
                if (source != null) mp.setDataSource(source);
                else if (connection == 2) {
                    // Keep framework buffering and forbid further cross-domain redirects for both consumers.
                    fields = new java.util.HashMap<>();
                    if (headers != null) fields.putAll(headers);
                    fields.put("android-allow-cross-domain-redirect", "0");
                    mp.setDataSource(appCtx, uri, fields);
                } else localSource(mp, uri);
                attach(uri, fields);
            }

            void localSource(MediaPlayer player, Uri uri) throws IOException {
                if ("content".equals(uri.getScheme())) player.setDataSource(appCtx, uri, headers);
                else player.setDataSource("file".equals(uri.getScheme()) ? uri.getPath() : url);
            }

            void localReady(MediaPlayer local, Uri uri, Exception failure) {
                synchronized (PlayerEntry.this) {
                    if (closed || (this != current && this != next) || mp != local) { local.release(); return; }
                    loading = false;
                    if (failure != null) { prepareFailed(failure); return; }
                    try { attach(uri, headers); } catch (Exception ex) { prepareFailed(ex); }
                }
            }

            void attach(Uri uri, Map<String, String> fields) {
                if (output != null) output.attach(PlayerEntry.this, mp, uri, fields);
                mp.setOnBufferingUpdateListener((player, value) -> {
                    synchronized (PlayerEntry.this) { if (mp == player) percent = value; }
                });
                mp.setOnErrorListener((player, what, extra) -> {
                    synchronized (PlayerEntry.this) {
                        if (mp == player) {
                            String message = "MediaPlayer error what=" + what + " extra=" + extra;
                            if (output == null) fail("INTERNAL", message);
                            else output.decoderError(PlayerEntry.this, message);
                        }
                    }
                    return true;
                });
                mp.setOnCompletionListener(player -> {
                    synchronized (PlayerEntry.this) {
                        if (mp != player || this != current || waiting || !"playing".equals(status) || mp.isPlaying()) return;
                        if (source != null && source.failure != null) fail(source.failure[0], source.failure[1]);
                        else if (output != null && !output.receivedFrame()) output.decoderError(PlayerEntry.this, "MediaPlayer ended without video frames");
                        else advance();
                    }
                });
                mp.setOnPreparedListener(player -> {
                    synchronized (PlayerEntry.this) {
                        if (mp != player) return;
                        if (source != null && source.failure != null) { fail(source.failure[0], source.failure[1]); return; }
                        if (output != null) {
                            if (output.pendingError() != null) return;
                            try { output.prepared(player); }
                            catch (RuntimeException ex) { output.decoderError(PlayerEntry.this, "MediaPlayer cannot prepare a video track"); return; }
                        }
                        if (this == next && !waiting) {
                            try { current.mp.setNextMediaPlayer(mp); linked = true; }
                            catch (RuntimeException ex) { fail("INTERNAL", "cannot queue next track"); return; }
                        }
                        ready = true;
                        if (this == current && pending == null && "playing".equals(status) && play(appCtx, id) != null)
                            fail("INTERNAL", "cannot restart stream");
                        answer(null, null);
                        if (waiting) advance();
                    }
                });
                mp.prepareAsync();
            }
        }
    }

    private static final AtomicInteger nextPlayerId = new AtomicInteger(1);
    private static final AtomicInteger nextWatch = new AtomicInteger(1);
    private static final String CLOSED = "HARDWARE_UNAVAILABLE:player is closed";
    private static final ConcurrentHashMap<Integer, PlayerEntry> players = new ConcurrentHashMap<>();

    public static void openAudioPlayer(Context ctx, String url, Map<String, String> headers, OpenCallback cb) {
        open(ctx, url, headers, null, cb);
    }

    static void open(Context ctx, String url, Map<String, String> headers, Output output, OpenCallback cb) {
        PlayerEntry e = new PlayerEntry(ctx);
        e.output = output;
        e.current = e.new Track(url, headers, (code, message) -> {
            if (code != null && players.remove(e.id, e) && output != null) output.close();
            cb.onResult(code == null ? e.id : -1, code, message);
        });
        players.put(e.id, e); // keep the player alive through prepareAsync
        e.current.prepare();
    }

    public static void setNext(int id, String url, Map<String, String> headers, OpCallback cb) {
        PlayerEntry e = players.get(id);
        if (e == null) { cb.onResult("HARDWARE_UNAVAILABLE", "player is closed"); return; }
        synchronized (e) {
            if (e.closed) { cb.onResult("HARDWARE_UNAVAILABLE", "player is closed"); return; }
            if (e.error != null) { cb.onResult("INTERNAL", "playback failed"); return; }
            e.followHandoff();
            e.discard("USER_CANCELLED");
            if (url == null) {
                if (e.waiting) e.finish(null);
                cb.onResult(null, null);
            } else {
                e.next = e.new Track(url, headers, cb);
                e.next.prepare();
            }
        }
    }

    public static int[] progress(int id) {
        PlayerEntry e = players.get(id);
        if (e == null) return null;
        synchronized (e) {
            if (e.closed) return null;
            e.followHandoff();
            PlayerEntry.Track t = e.current;
            int duration = t.live || !t.ready ? -1 : t.mp.getDuration();
            if (t.ready) t.position = Math.max(0, t.mp.getCurrentPosition());
            return new int[] {t.position, duration, (int) (Math.max(0, duration) * (long) t.percent / 100), e.track,
                    t.source != null && t.source.encrypted() ? 2 : t.connection};
        }
    }

    public static String play(Context ctx, int id) {
        PlayerEntry e = players.get(id);
        if (e == null) return CLOSED;
        synchronized (e) {
            if (e.closed) return CLOSED;
            if (e.error != null) return e.error;
            String pending = e.output == null ? null : e.output.pendingError();
            if (pending != null) return pending;
            try {
                e.followHandoff();
                if (!requestMediaFocus(ctx, e.pauseHook)) {
                    releaseMediaFocus(ctx, e.pauseHook);
                    return "SYSTEM_POLICY:Android gave the audio focus to another app (a call, for example)";
                }
                if (e.waiting) {
                    e.tell("playing");
                    if (e.next.ready) e.advance();
                    else e.refreshSession();
                    return e.error;
                }
                if ("ended".equals(e.status) && e.current.live) {
                    e.current.release();
                    e.current.position = 0;
                    e.tell("playing");
                    e.current.prepare();
                    return null;
                }
                if (!e.current.ready) { e.tell("playing"); return null; }
                if (e.output == null) e.current.mp.start();
                else e.output.start(e.current.mp);
                e.tell("playing");
                e.refreshSession();
                return null;
            } catch (Throwable t) {
                if (!"playing".equals(e.status)) releaseMediaFocus(ctx, e.pauseHook);
                String[] refusal = e.output == null ? null : e.output.refusal();
                if (refusal != null) return refusal[0] + ":" + refusal[1];
                return e.current.operationError(t);
            }
        }
    }

    public static String pause(int id) {
        PlayerEntry e = players.get(id);
        if (e == null) return CLOSED;
        synchronized (e) {
            if (e.closed) return CLOSED;
            try {
                e.followHandoff();
                if (e.error != null) return e.error;
                if (e.current.ready && e.current.mp.isPlaying()) e.current.mp.pause();
                if ("playing".equals(e.status)) e.tell("paused");
                e.refreshSession();
                return null;
            } catch (Throwable t) {
                return e.current.operationError(t);
            }
        }
    }

    public static String seek(int id, int positionMs) {
        PlayerEntry e = players.get(id);
        if (e == null) return CLOSED;
        synchronized (e) {
            if (e.closed) return CLOSED;
            try {
                e.followHandoff();
                if (e.error != null) return e.error;
                if (e.current.live) return "UNSUPPORTED_OPTION:Cannot seek in a stream. Open a new player at the desired time.";
                if (e.output == null) e.current.mp.seekTo(positionMs);
                else e.output.seek(e.current.mp, positionMs);
                if (e.waiting) {
                    e.waiting = false;
                    if (e.next.ready) {
                        e.current.mp.setNextMediaPlayer(e.next.mp);
                        e.next.linked = true;
                    }
                    if ("playing".equals(e.status)) e.current.mp.start();
                }
                if ("ended".equals(e.status)) e.tell("paused");
                updateSession(e, positionMs);
                return null;
            } catch (Throwable t) {
                return e.current.operationError(t);
            }
        }
    }

    /** paused, playing, ended or failed:CODE:message; CODE:message when it is closed. */
    public static String playerStatus(int id) {
        PlayerEntry e = players.get(id);
        if (e == null) return CLOSED;
        synchronized (e) { return e.closed ? CLOSED : e.error != null ? "failed:" + e.error : e.status; }
    }

    /** Tells the status now and each later one until {@link #unwatchPlayer} or the player is closed. Returns the watch, 0 when the player is closed. */
    public static int watchPlayer(int id, StatusCallback cb) {
        PlayerEntry e = players.get(id);
        if (e == null) return 0;
        synchronized (e) {
            if (e.closed) return 0;
            int watch = nextWatch.getAndIncrement();
            e.watchers.put(watch, cb);
            cb.onStatus(e.status, e.error);
            return watch;
        }
    }

    public static int watchTracks(int id, TrackCallback cb) {
        PlayerEntry e = players.get(id);
        if (e == null) return 0;
        synchronized (e) {
            if (e.closed) return 0;
            int watch = nextWatch.getAndIncrement();
            e.tracks.put(watch, cb);
            cb.onTrack(e.track);
            return watch;
        }
    }

    public static int watchCommands(int id, CommandCallback cb) {
        PlayerEntry e = players.get(id);
        if (e == null) return 0;
        synchronized (e) {
            if (e.closed) return 0;
            int watch = nextWatch.getAndIncrement();
            e.commands.put(watch, cb);
            e.refreshSession();
            return watch;
        }
    }

    public static void unwatchPlayer(int id, int watch) {
        PlayerEntry e = players.get(id);
        if (e == null) return;
        synchronized (e) {
            if (e.closed) return;
            e.watchers.remove(watch);
            e.tracks.remove(watch);
            if (e.commands.remove(watch) != null) e.refreshSession();
        }
    }

    private static Bitmap artwork(byte[] bytes) {
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);
        opts.inJustDecodeBounds = false;
        opts.inSampleSize = 1;
        int side = Math.max(opts.outWidth, opts.outHeight);
        while (side > 512L * opts.inSampleSize) opts.inSampleSize *= 2;
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);
    }

    private static void clearSession(int id) {
        synchronized (SESSION_LOCK) {
            if (nowPlayingOwner == id && mediaSession != null) {
                mediaSession.setMetadata(null);
                mediaSession.setActive(false);
                nowPlayingOwner = -1;
            }
        }
    }

    public static String setNowPlaying(Context ctx, int id, boolean clear, String title, String artist, String album, byte[] bytes) {
        PlayerEntry e = players.get(id);
        if (e == null) return CLOSED;
        synchronized (e) {
            if (e.closed) return CLOSED;
            if (clear) { clearSession(id); return null; }
            MediaMetadata.Builder b = new MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE, title != null ? title : "");
            if (artist != null) b.putString(MediaMetadata.METADATA_KEY_ARTIST, artist);
            if (album != null) b.putString(MediaMetadata.METADATA_KEY_ALBUM, album);
            if (bytes != null) {
                Bitmap art = artwork(bytes);
                if (art == null) return "UNSUPPORTED_OPTION:invalid artwork";
                b.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
            }
            synchronized (SESSION_LOCK) {
                MediaSession session = ensureSession(ctx);
                session.setMetadata(b.build());
                nowPlayingOwner = id;
                e.refreshSession();
                session.setActive(true);
            }
            return null;
        }
    }

    static PlayerEntry player(int id) { return players.get(id); }

    public static void closePlayer(Context ctx, int id) {
        PlayerEntry e = players.remove(id);
        if (e == null) return;
        synchronized (e) {
            e.closed = true;
            e.watchers.clear();
            e.tracks.clear();
            e.commands.clear();
            clearSession(id);
            releaseMediaFocus(ctx, e.pauseHook);
            e.discard("HARDWARE_UNAVAILABLE");
            e.current.release();
            if (e.output != null) e.output.close();
            e.current.answer("HARDWARE_UNAVAILABLE", "player is closed");
        }
    }

    // ---- Recording (@lapisui/audio/record) ----
    private static final class RecorderEntry {
        final MediaRecorder recorder;
        final File file;
        final String mimeType;

        RecorderEntry(MediaRecorder recorder, File file, String mimeType) {
            this.recorder = recorder;
            this.file = file;
            this.mimeType = mimeType;
        }
    }

    private static final AtomicInteger nextRecId = new AtomicInteger(1);
    private static final ConcurrentHashMap<Integer, RecorderEntry> recorders = new ConcurrentHashMap<>();
    private static boolean sweptRecordings;

    /** A finished recording belongs to the Source the application got; no Source outlives the process, so an earlier run's go now. */
    private static synchronized void sweepRecordings(File dir) {
        if (sweptRecordings) return;
        sweptRecordings = true;
        File[] old = dir.listFiles((d, name) -> name.startsWith("lith-rec-"));
        if (old != null) for (File f : old) f.delete();
    }

    @SuppressWarnings("deprecation")
    public static int startRecording(Context ctx, String requestedMime) {
        int id = nextRecId.getAndIncrement();
        String mime = (requestedMime != null && !requestedMime.isEmpty()) ? requestedMime : "audio/mp4";
        int outFormat = MediaRecorder.OutputFormat.MPEG_4;
        int encoder = MediaRecorder.AudioEncoder.AAC;
        int rate = 44100, bits = 96000;
        String ext = ".m4a";
        if ("audio/3gpp".equals(mime)) {
            outFormat = MediaRecorder.OutputFormat.THREE_GPP;
            encoder = MediaRecorder.AudioEncoder.AMR_NB;
            rate = 8000; // the only one of AMR-NB, and its best bit rate
            bits = 12200;
            ext = ".3gp";
        } else if ("audio/ogg".equals(mime)) {
            outFormat = MediaRecorder.OutputFormat.OGG;
            encoder = MediaRecorder.AudioEncoder.OPUS;
            rate = 48000; // Opus has no 44100
            ext = ".ogg";
        } else {
            mime = "audio/mp4";
        }
        sweepRecordings(ctx.getCacheDir());
        File outFile = new File(ctx.getCacheDir(), "lith-rec-" + id + ext);
        MediaRecorder mr = new MediaRecorder();
        try {
            mr.setAudioSource(MediaRecorder.AudioSource.MIC);
            mr.setOutputFormat(outFormat);
            mr.setAudioEncoder(encoder);
            mr.setAudioSamplingRate(rate);
            mr.setAudioEncodingBitRate(bits);
            mr.setOutputFile(outFile.getAbsolutePath());
            mr.prepare();
            mr.start();
            recorders.put(id, new RecorderEntry(mr, outFile, mime));
            return id;
        } catch (Throwable t) {
            try { mr.release(); } catch (Throwable ignored) {}
            outFile.delete();
            throw new RuntimeException(t);
        }
    }

    public static void stopRecording(int id, StopRecordCallback cb) {
        RecorderEntry entry = recorders.remove(id);
        if (entry == null) {
            cb.onResult(null, null, 0, "HARDWARE_UNAVAILABLE", "recorder is closed");
            return;
        }
        try {
            entry.recorder.stop();
        } catch (Throwable t) {
            try { entry.recorder.release(); } catch (Throwable ignored) {}
            entry.file.delete();
            cb.onResult(null, null, 0, "INTERNAL", t.toString());
            return;
        }
        try { entry.recorder.release(); } catch (Throwable ignored) {}
        cb.onResult(entry.file.getAbsolutePath(), entry.mimeType, entry.file.length(), null, null);
    }

    /** Ends a recording nobody stopped and deletes its file. */
    public static void discardRecording(int id) {
        RecorderEntry entry = recorders.remove(id);
        if (entry == null) return;
        try { entry.recorder.stop(); } catch (Throwable ignored) {}
        try { entry.recorder.release(); } catch (Throwable ignored) {}
        entry.file.delete();
    }

    /** Up to {@code length} bytes from {@code offset}; empty at the end. A file that is gone or unreadable throws. */
    public static byte[] readFileChunk(String path, long offset, int length) throws IOException {
        try (RandomAccessFile raf = new RandomAccessFile(path, "r")) {
            byte[] buf = new byte[(int) Math.max(0, Math.min(length, raf.length() - offset))];
            raf.seek(offset);
            raf.readFully(buf);
            return buf;
        }
    }
}
