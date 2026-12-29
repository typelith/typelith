package android.media;

public class AudioFocusRequest {
    AudioManager.OnAudioFocusChangeListener listener;
    public static class Builder {
        private final AudioFocusRequest made = new AudioFocusRequest();
        public Builder(int gain) {}
        public Builder setAudioAttributes(AudioAttributes a) { return this; }
        public Builder setOnAudioFocusChangeListener(AudioManager.OnAudioFocusChangeListener l, android.os.Handler h) { made.listener = l; return this; }
        public AudioFocusRequest build() { return made; }
    }
}
