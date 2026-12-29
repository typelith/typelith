// Modelled on android.os.Vibrator: a subset, bodies are stubs.
package android.os;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

public abstract class Vibrator {
  public Vibrator() {}

  public abstract boolean hasVibrator();

  public abstract boolean hasAmplitudeControl();

  public int getId() { return -1; }

  @Deprecated
  public void vibrate(long milliseconds) {}

  @Deprecated
  public void vibrate(long[] pattern, int repeat) {}

  public void vibrate(@NonNull VibrationEffect vibe) {}

  public abstract void cancel();

  @Nullable
  public int[] areEffectsSupported(@NonNull int... effectIds) { return null; }

  private void secret() {}

  protected void forSubclasses() {}
}
