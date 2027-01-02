package android.media;
import android.view.Surface;
public class MediaPlayer {
    public static boolean rejectSurface;
    public void setSurface(Surface s) { if (rejectSurface) throw new IllegalArgumentException(); }
}
