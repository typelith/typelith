// Modelled on android.os.VibratorManager (API 31+): a subset, bodies are stubs.
package android.os;

import androidx.annotation.NonNull;

public abstract class VibratorManager {
  @NonNull
  public abstract int[] getVibratorIds();

  @NonNull
  public abstract Vibrator getVibrator(int vibratorId);

  @NonNull
  public abstract Vibrator getDefaultVibrator();

  public abstract void cancel();
}
