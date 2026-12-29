package lith.lapis;

import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.session.MediaSession;
import java.lang.reflect.Field;
import java.util.Map;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.CountDownLatch;

/** Run by ../../../../../android-status.test.mjs: the statuses a watch is told, whoever causes them. */
final class AudioStatusMain {
    static final Context CTX = new Context();
    static final List<String> told = new ArrayList<>();

    static int open() {
        int[] id = new int[1];
        LapisAudio.openAudioPlayer(CTX, "a", null, (made, code, message) -> id[0] = made);
        LapisAudio.setNowPlaying(CTX, id[0], false, "title", null, null, null);
        return id[0];
    }

    static void say(String what) {
        synchronized (told) {
            System.out.println(what + ": " + String.join(" ", told));
            told.clear();
        }
    }

    static void tell(String state, String error) { synchronized (told) { told.add(error == null ? state : state + "=" + error); } }

    // Keep the actual registry across closePlayer(), which also removes the player from players.
    static Map<?, ?> watchers(int id) throws ReflectiveOperationException {
        Field players = LapisAudio.class.getDeclaredField("players");
        players.setAccessible(true);
        Object entry = ((Map<?, ?>) players.get(null)).get(id);
        Field watchers = entry.getClass().getDeclaredField("watchers");
        watchers.setAccessible(true);
        return (Map<?, ?>) watchers.get(entry);
    }

    public static void main(String[] args) throws Exception {
        int id = open();
        LapisAudio.watchPlayer(id, AudioStatusMain::tell);
        say("watched");
        CTX.audio.refuse = true;
        System.out.println("refused " + (LapisAudio.play(CTX, id) != null) + " " + LapisAudio.playerStatus(id));
        say("refused");
        CTX.audio.refuse = false;
        LapisAudio.play(CTX, id);
        LapisAudio.seek(id, 500);
        say("play and seek");
        MediaSession.ONE.callback.onPause();
        say("system pause");
        MediaSession.ONE.callback.onPlay();
        say("system play");
        CTX.audio.lose();
        say("focus lost");
        LapisAudio.play(CTX, id);
        CTX.receiver.onReceive(CTX, new Intent(AudioManager.ACTION_AUDIO_BECOMING_NOISY));
        say("play, unplugged");
        LapisAudio.play(CTX, id);
        MediaPlayer.ONE.end();
        LapisAudio.pause(id);
        say("play, end, pause");
        LapisAudio.seek(id, 0);
        say("seek after the end");
        LapisAudio.play(CTX, id);
        MediaPlayer.ONE.lateEnd();
        say("play, an earlier end arrives");

        LapisAudio.pause(id);
        MediaPlayer.ONE.lateEnd();
        System.out.println("after late end " + LapisAudio.playerStatus(id) + " focus " + (CTX.audio.held != null));
        say("pause");
        // The system's pause arrives while the application's play() has started the player and not told so yet.
        Thread[] system = new Thread[1];
        MediaPlayer.started = () -> {
            CountDownLatch over = new CountDownLatch(1);
            system[0] = new Thread(() -> { MediaSession.ONE.callback.onPause(); over.countDown(); });
            system[0].start();
            try { over.await(300, TimeUnit.MILLISECONDS); } catch (InterruptedException e) { throw new RuntimeException(e); }
        };
        LapisAudio.play(CTX, id);
        system[0].join();
        MediaPlayer.started = null;
        System.out.println("at once: plays " + MediaPlayer.ONE.isPlaying() + ", status " + LapisAudio.playerStatus(id) + ", session " + MediaSession.ONE.state.state);
        say("at once");

        MediaPlayer.ONE.broken = true;
        System.out.println("cannot start: " + LapisAudio.play(CTX, id) + ", status " + LapisAudio.playerStatus(id) + ", focus " + (CTX.audio.held != null));
        MediaPlayer.ONE.broken = false;
        LapisAudio.play(CTX, id);
        MediaPlayer.ONE.fail();
        System.out.println(LapisAudio.playerStatus(id) + " again " + LapisAudio.play(CTX, id));
        say("failed");
        LapisAudio.closePlayer(CTX, id);
        System.out.println("closed: " + LapisAudio.playerStatus(id) + " watch " + LapisAudio.watchPlayer(id, AudioStatusMain::tell));

        int other = open();
        int second = LapisAudio.watchPlayer(other, AudioStatusMain::tell);
        LapisAudio.unwatchPlayer(other, second);
        LapisAudio.play(CTX, other);
        LapisAudio.closePlayer(CTX, other);
        say("watch over");

        int last = open(), ended = open();
        Map<?, ?> removed = watchers(last), closed = watchers(ended);
        for (int i = 0; i < 100; i++) {
            LapisAudio.unwatchPlayer(last, LapisAudio.watchPlayer(last, (state, error) -> {}));
            LapisAudio.watchPlayer(ended, (state, error) -> {});
        }
        if (closed.size() != 100) throw new AssertionError("missing watches");
        LapisAudio.closePlayer(CTX, ended);
        System.out.println("listeners kept " + (removed.size() + closed.size()));
        LapisAudio.closePlayer(CTX, last);
        System.out.println("focus held " + (CTX.audio.held != null));
    }
}
