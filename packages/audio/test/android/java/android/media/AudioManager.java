package android.media;

/** One focus; {@code refuse}: another application keeps it. */
public class AudioManager {
    public static final String ACTION_AUDIO_BECOMING_NOISY = "noisy";
    public static final int AUDIOFOCUS_GAIN = 1, AUDIOFOCUS_LOSS = -1, AUDIOFOCUS_LOSS_TRANSIENT = -2, AUDIOFOCUS_REQUEST_GRANTED = 1;
    public interface OnAudioFocusChangeListener { void onAudioFocusChange(int change); }
    public boolean refuse;
    public AudioFocusRequest held;

    public int requestAudioFocus(AudioFocusRequest r) {
        if (refuse) return 0;
        held = r;
        return AUDIOFOCUS_REQUEST_GRANTED;
    }
    public int abandonAudioFocusRequest(AudioFocusRequest r) { held = null; return 1; }
    public void lose() { held.listener.onAudioFocusChange(AUDIOFOCUS_LOSS); }
}
