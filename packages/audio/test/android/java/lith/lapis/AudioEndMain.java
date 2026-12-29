package lith.lapis;

import android.content.Context;
import android.media.MediaPlayer;
import android.media.session.MediaSession;

/** Run by ../../../../../android-status.test.mjs: what the system is told when a player has played to the end. */
final class AudioEndMain {
    public static void main(String[] args) {
        Context ctx = new Context();
        int[] id = new int[1];
        LapisAudio.openAudioPlayer(ctx, "a", null, (made, code, message) -> id[0] = made);
        LapisAudio.setNowPlaying(ctx, id[0], false, "title", null, null, null);
        LapisAudio.play(ctx, id[0]);
        System.out.println("playing: session " + MediaSession.ONE.state.state + " focus " + (ctx.audio.held != null));
        MediaPlayer.ONE.end();
        System.out.println("ended: session " + MediaSession.ONE.state.state + " focus " + (ctx.audio.held != null));
        LapisAudio.play(ctx, id[0]);
        System.out.println("again: session " + MediaSession.ONE.state.state + " focus " + (ctx.audio.held != null));
    }
}
