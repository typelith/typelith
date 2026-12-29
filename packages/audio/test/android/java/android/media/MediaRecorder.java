package android.media;

public class MediaRecorder {
    /** What the last recording was asked for. */
    public static String asked;
    public static final class OutputFormat { public static final int MPEG_4 = 2, THREE_GPP = 1, OGG = 11; }
    public static final class AudioEncoder { public static final int AAC = 3, AMR_NB = 1, OPUS = 7; }
    public static final class AudioSource { public static final int MIC = 1; }
    public void setAudioSource(int v) {}
    public void setOutputFormat(int v) {}
    public void setAudioEncoder(int v) { asked = "encoder " + v; }
    public void setAudioSamplingRate(int v) { asked += ", rate " + v; }
    public void setAudioEncodingBitRate(int v) { asked += ", bits " + v; }
    public void setOutputFile(String path) {}
    public void prepare() throws java.io.IOException {}
    public void start() {}
    public void stop() {}
    public void release() {}
}
