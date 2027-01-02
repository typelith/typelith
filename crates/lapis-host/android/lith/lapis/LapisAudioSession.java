package lith.lapis;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Handler;
import android.os.Looper;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.function.Consumer;

/**
 * Process-wide Android audio focus, becoming-noisy receiver, and framework {@link MediaSession}
 * shared across isolates (main program and Workers) using {@link LapisOwner} liveness checks.
 */
public final class LapisAudioSession {
    public interface PauseHook { void onPause(); }
    public interface SessionCallback {
        void onPlay();
        void onPause();
        void onSkipToNext();
        void onSkipToPrevious();
        void onSeekTo(long positionMs);
    }

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final Map<Integer, PauseHook> active = new HashMap<>();
    private static AudioFocusRequest focusRequest;
    private static BroadcastReceiver noisyReceiver;
    private static boolean hasFocus;
    private static Context context;
    // One for all requests: the system takes a request with another listener for another player, and tells the old one that it lost the focus.
    private static final AudioManager.OnAudioFocusChangeListener FOCUS = LapisAudioSession::focusChanged;

    private static MediaSession session;
    private static LapisOwner<SessionCallback> owner;

    private static void pruneDeadHooks() {
        Iterator<Map.Entry<Integer, PauseHook>> it = active.entrySet().iterator();
        while (it.hasNext()) {
            if (!LapisOwner.isAlive(it.next().getValue())) it.remove();
        }
    }

    private static void pauseAllActive(Context app) {
        ArrayList<Map.Entry<Integer, PauseHook>> snap;
        synchronized (LapisAudioSession.class) {
            snap = new ArrayList<>(active.entrySet());
        }
        ArrayList<Integer> dead = null;
        for (Map.Entry<Integer, PauseHook> e : snap) {
            if (!LapisOwner.notify(e.getValue()::onPause)) {
                if (dead == null) dead = new ArrayList<>();
                dead.add(e.getKey());
            }
        }
        if (dead != null) {
            synchronized (LapisAudioSession.class) {
                for (Integer k : dead) active.remove(k);
                if (active.isEmpty()) abandonLocked(app);
            }
        }
    }

    private static void focusChanged(int change) {
        Context app;
        synchronized (LapisAudioSession.class) {
            if (change == AudioManager.AUDIOFOCUS_GAIN) hasFocus = focusRequest != null;
            if (change != AudioManager.AUDIOFOCUS_LOSS && change != AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) return;
            hasFocus = false;
            app = context;
        }
        pauseAllActive(app);
    }

    private static void abandonLocked(Context app) {
        if (noisyReceiver != null) {
            try { app.unregisterReceiver(noisyReceiver); } catch (RuntimeException ignored) {}
            noisyReceiver = null;
        }
        if (focusRequest != null) {
            AudioManager am = (AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                try { am.abandonAudioFocusRequest(focusRequest); } catch (RuntimeException ignored) {}
            }
            focusRequest = null;
            hasFocus = false;
        }
    }

    /**
     * Registers a playing hook and acquires process-wide audio focus + becoming-noisy receiver.
     * Reuses {@code existingToken} when non-zero; returns a token (> 0) or 0 if focus is denied.
     */
    public static synchronized int acquireFocus(Context ctx, int existingToken, PauseHook hook) {
        pruneDeadHooks();
        Context app = ctx.getApplicationContext();
        AudioManager am = (AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return 0;
        context = app;
        if (!hasFocus) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build();
            focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(attrs)
                .setOnAudioFocusChangeListener(FOCUS, MAIN)
                .build();
            hasFocus = am.requestAudioFocus(focusRequest) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        }
        if (!hasFocus) return 0;
        if (noisyReceiver == null) {
            noisyReceiver = new BroadcastReceiver() {
                @Override public void onReceive(Context c, Intent intent) {
                    if (intent != null && AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                        pauseAllActive(app);
                    }
                }
            };
            try {
                app.registerReceiver(noisyReceiver, new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY));
            } catch (RuntimeException ignored) {
                noisyReceiver = null;
            }
        }
        int token = existingToken != 0 ? existingToken : LapisOwner.nextToken();
        active.put(token, hook);
        return token;
    }

    public static synchronized void releaseFocus(Context ctx, int token) {
        if (token != 0) active.remove(token);
        pruneDeadHooks();
        if (active.isEmpty()) abandonLocked(ctx.getApplicationContext());
    }

    private static MediaSession ensureSessionLocked(Context app) {
        if (session != null) return session;
        session = new MediaSession(app, "LapisAudio");
        session.setCallback(new MediaSession.Callback() {
            private void dispatch(Consumer<SessionCallback> fn) {
                LapisOwner<SessionCallback> cur;
                synchronized (LapisAudioSession.class) { cur = owner; }
                if (cur != null && !LapisOwner.notify(() -> fn.accept(cur.value))) {
                    synchronized (LapisAudioSession.class) {
                        if (LapisOwner.owns(owner, cur.token)) clearSessionLocked();
                    }
                }
            }
            @Override public void onPlay() { dispatch(SessionCallback::onPlay); }
            @Override public void onPause() { dispatch(SessionCallback::onPause); }
            @Override public void onSkipToNext() { dispatch(SessionCallback::onSkipToNext); }
            @Override public void onSkipToPrevious() { dispatch(SessionCallback::onSkipToPrevious); }
            @Override public void onSeekTo(long pos) { dispatch(cb -> cb.onSeekTo(pos)); }
        }, MAIN);
        return session;
    }

    private static void clearSessionLocked() {
        if (session != null) {
            session.setMetadata(null);
            session.setActive(false);
        }
        owner = null;
    }

    /** Claims the single process-wide MediaSession, updates metadata and state, and activates it. */
    public static synchronized int claimSession(Context ctx, int existingToken, SessionCallback cb, MediaMetadata metadata, PlaybackState state) {
        MediaSession s = ensureSessionLocked(ctx.getApplicationContext());
        if (!LapisOwner.owns(owner, existingToken)) owner = new LapisOwner<>(cb);
        s.setMetadata(metadata);
        s.setPlaybackState(state);
        s.setActive(true);
        return owner.token;
    }

    public static synchronized void updateSession(int token, PlaybackState state) {
        if (session != null && LapisOwner.owns(owner, token)) session.setPlaybackState(state);
    }

    public static synchronized void clearSessionMetadata(int token) {
        if (session != null && LapisOwner.owns(owner, token)) session.setMetadata(null);
    }

    public static synchronized void clearSession(int token) {
        if (LapisOwner.owns(owner, token)) clearSessionLocked();
    }
}
