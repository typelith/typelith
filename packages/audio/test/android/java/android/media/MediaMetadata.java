package android.media;

public class MediaMetadata {
    public static final String METADATA_KEY_ALBUM_ART = "art", METADATA_KEY_TITLE = "title", METADATA_KEY_ARTIST = "artist", METADATA_KEY_ALBUM = "album";
    public android.graphics.Bitmap artwork;
    public static class Builder {
        private final MediaMetadata made = new MediaMetadata();
        public Builder putBitmap(String key, android.graphics.Bitmap bitmap) { made.artwork = bitmap; return this; }
        public Builder putString(String key, String value) { return this; }
        public MediaMetadata build() { return made; }
    }
}
