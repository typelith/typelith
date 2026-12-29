package android.media;
public class MediaFormat {
    public static final String KEY_ROTATION = "rotation-degrees", KEY_COLOR_STANDARD = "color-standard",
            KEY_COLOR_RANGE = "color-range", KEY_COLOR_TRANSFER = "color-transfer", KEY_PROFILE = "profile",
            KEY_MIME = "mime", KEY_WIDTH = "width", KEY_HEIGHT = "height",
            MIMETYPE_VIDEO_HEVC = "video/hevc", MIMETYPE_VIDEO_AVC = "video/avc";
    public static final int COLOR_STANDARD_BT709 = 1, COLOR_STANDARD_BT2020 = 6, COLOR_RANGE_FULL = 1,
            COLOR_TRANSFER_ST2084 = 6, COLOR_TRANSFER_HLG = 7;
    private final java.util.Map<String, Integer> fields = new java.util.HashMap<>();
    public void setInteger(String key, int value) { fields.put(key, value); }
    public int getInteger(String key, int fallback) { return fields.getOrDefault(key, fallback); }
    public String getString(String key) { return MIMETYPE_VIDEO_HEVC; }
}
