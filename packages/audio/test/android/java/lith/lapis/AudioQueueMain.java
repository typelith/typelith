package lith.lapis;

import android.content.Context;
import android.media.MediaPlayer;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

final class AudioQueueMain {
    static final Context ctx = new Context();
    static final String url = "https://example.invalid/secure";
    static final java.util.Map<String, String> headers = new java.util.HashMap<>();
    static {
        headers.put("Authorization", "Bearer example");
        headers.put("X-Empty", "");
    }
    static final List<String> answers = new ArrayList<>();
    static int id;

    static void check(boolean ok, String reason) {
        if (!ok) throw new AssertionError(reason);
    }

    static MediaPlayer open() {
        MediaPlayer.defer = false;
        LapisAudio.openAudioPlayer(ctx, url, headers, (made, code, message) -> {
            check(code == null, "open");
            id = made;
        });
        TestHttps.connected();
        check(LapisAudio.play(ctx, id) == null, "play");
        answers.clear();
        return MediaPlayer.ONE;
    }

    static MediaPlayer queue(String source) {
        LapisAudio.setNext(id, source, source == null ? null : headers, (code, message) -> {
            check(message == null || (!message.contains("Authorization") && !message.contains("Bearer")), "leaked header");
            answers.add(code == null ? "ready" : code);
        });
        if (source != null && source.startsWith("https:")) TestHttps.connected();
        return MediaPlayer.ONE;
    }

    static void close() {
        LapisAudio.closePlayer(ctx, id);
        LapisAudio.closePlayer(ctx, id);
        check(MediaPlayer.live == 0 && ctx.audio.held == null, "decoder or focus leaked");
    }

    public static void main(String[] args) {
        TestHttps.install();
        LapisAudio.openAudioPlayer(ctx, url, null, (made, code, message) -> check("INTERNAL".equals(code), "server requires authorization"));
        TestHttps.connected();
        int before = TestHttps.requests;
        MediaPlayer a = open();
        check(TestHttps.requests == before + 1 && TestHttps.disconnected == TestHttps.requests, "one closed probe");
        var expected = new java.util.HashMap<>(headers);
        expected.put("android-allow-cross-domain-redirect", "0");
        check(a.input == null && "example.invalid".equals(a.address.getHost()) && "/secure".equals(a.address.getPath())
                && expected.equals(a.headers) && headers.size() == 2, "framework HTTPS request");
        var first = TestHttps.last.getRequestProperties();
        check(!TestHttps.last.getInstanceFollowRedirects() && "".equals(TestHttps.last.getRequestProperty("X-Empty")), "request");
        List<Integer> tracks = new ArrayList<>();
        List<String> states = new ArrayList<>(), buttons = new ArrayList<>();
        LapisAudio.watchPlayer(id, (state, error) -> states.add(state));
        LapisAudio.watchTracks(id, tracks::add);
        check(LapisAudio.setNowPlaying(ctx, id, false, "a", null, null, new byte[] {1}) == null, "metadata");
        MediaSession session = MediaSession.ONE;
        check(session.metadata.artwork.width == 512, "artwork size");
        long skips = PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SKIP_TO_NEXT;
        check((session.state.actions & skips) == 0, "no reader");
        int watch = LapisAudio.watchCommands(id, buttons::add);
        check((session.state.actions & skips) == skips, "reader");
        session.callback.onSkipToNext();
        session.callback.onSkipToPrevious();
        check(buttons.equals(Arrays.asList("next", "previous")), "buttons");
        LapisAudio.unwatchPlayer(id, watch);
        session.callback.onSkipToNext();
        check(buttons.size() == 2 && (session.state.actions & skips) == 0, "reader left");

        MediaPlayer old = queue(url), b = queue(url);
        check(old.released && a.next == b && TestHttps.last.getRequestProperties().equals(first), "linked replacement");
        a.buffering.onBufferingUpdate(a, 75);
        LapisAudio.seek(id, 1500);
        check(Arrays.equals(LapisAudio.progress(id), new int[]{1500, 8000, 6000, 0, 2}), "snapshot");
        a.end();
        a.fail();
        check(a.released && b.isPlaying() && ctx.audio.held != null, "handoff");
        check(session.state.position == 0 && session.metadata == null, "session follows current");
        check(Arrays.equals(LapisAudio.progress(id), new int[]{0, 8000, 0, 1, 2}), "new position");
        MediaPlayer.defer = true;
        MediaPlayer stale = queue(url), c = queue(url);
        stale.ready();
        check(stale.released && answers.equals(Arrays.asList("ready", "ready", "USER_CANCELLED")), "stale preparation");
        b.end();
        check(states.equals(Arrays.asList("playing")) && ctx.audio.held != null, "no intermediate end");
        c.ready();
        check(c.isPlaying() && b.released && tracks.equals(Arrays.asList(0, 1, 2)), "late handoff");
        ctx.audio.lose();
        check(!c.isPlaying() && "paused".equals(LapisAudio.playerStatus(id)), "focus follows current");
        LapisAudio.play(ctx, id);
        c.end();
        check("ended".equals(LapisAudio.playerStatus(id)), "end");
        close();

        a = open();
        queue("http://example.invalid/secure");
        queue("https://example.invalid/broken");
        MediaPlayer.defer = true;
        queue(url).fail();
        check(answers.equals(Arrays.asList("SYSTEM_POLICY", "INTERNAL", "INTERNAL")) && a.isPlaying(), "prepare failures");
        MediaPlayer.defer = false;
        b = queue(url);
        b.fail();
        check(b.released && a.next == null && a.isPlaying(), "ready next failed");
        a.end();
        TestHttps.connected();
        check(MediaPlayer.ONE != b && MediaPlayer.ONE.isPlaying() && LapisAudio.progress(id)[3] == 1, "retry");
        a = MediaPlayer.ONE;
        queue(url).fail();
        MediaPlayer.defer = true;
        a.end();
        TestHttps.connected();
        b = MediaPlayer.ONE;
        b.fail();
        check(MediaPlayer.ONE == b && LapisAudio.playerStatus(id).startsWith("failed:"), "one retry only");
        close();

        a = open();
        b = queue(url);
        queue(null);
        check(b.released && a.next == null, "clear ready");
        MediaPlayer.defer = true;
        queue(url);
        a.end();
        queue(null);
        check("ended".equals(LapisAudio.playerStatus(id)) && answers.contains("USER_CANCELLED"), "clear late");
        close();

        a = open();
        b = queue(url);
        a.handoff();
        ctx.audio.lose();
        a.lateEnd();
        check(!b.isPlaying() && "paused".equals(LapisAudio.playerStatus(id)) && LapisAudio.progress(id)[3] == 1, "focus during handoff");
        close();

        a = open();
        MediaPlayer.defer = true;
        b = queue(url);
        a.end();
        ctx.audio.lose();
        b.ready();
        check(!b.isPlaying() && "paused".equals(LapisAudio.playerStatus(id)), "focus lost while waiting");
        LapisAudio.play(ctx, id);
        check(b.isPlaying() && LapisAudio.progress(id)[3] == 1, "resume late track");
        close();

        a = open();
        MediaPlayer.defer = true;
        b = queue(url);
        a.end();
        b.fail();
        check(answers.equals(Arrays.asList("INTERNAL")) && "ended".equals(LapisAudio.playerStatus(id)), "late failure");
        close();

        for (int i = 0; i < 4; i++) {
            a = open();
            MediaPlayer.defer = i >= 2;
            b = queue(url);
            if (i == 0) LapisAudio.pause(id);
            if (i == 3) a.end();
            close();
            b.ready();
            a.lateEnd();
            check(answers.equals(Arrays.asList(i >= 2 ? "HARDWARE_UNAVAILABLE" : "ready")), "answer exactly once");
        }
        // The activity can finish before the picture output's player has answered open().
        MediaPlayer.defer = true;
        answers.clear();
        LapisAudio.open(ctx, url, headers, new LapisAudio.Output() {
            public void attach(LapisAudio.PlayerEntry entry, MediaPlayer mp, android.net.Uri uri, java.util.Map<String, String> fields) {
                id = entry.id;
                check(fields.equals(expected) && fields.equals(mp.headers) && TestHttps.last.getRequestProperties().equals(first),
                        "same validated request");
            }
            public void prepared(MediaPlayer mp) { throw new AssertionError("late prepare"); }
            public void start(MediaPlayer mp) { throw new AssertionError("late start"); }
            public void seek(MediaPlayer mp, int ms) { throw new AssertionError("late seek"); }
            public boolean receivedFrame() { return false; }
            public void close() { answers.add("closed"); }
        }, (made, code, message) -> answers.add(code));
        TestHttps.connected();
        close();
        MediaPlayer.ONE.ready();
        MediaPlayer.ONE.fail();
        check(answers.equals(Arrays.asList("closed", "HARDWARE_UNAVAILABLE")), "close during prepare");
        System.out.println("queue complete");
    }
}
