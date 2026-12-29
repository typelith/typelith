// Modelled on android.os.VibrationEffect (API 26+): a subset, bodies are stubs.
package android.os;

import androidx.annotation.NonNull;

public abstract class VibrationEffect {
  public static final int DEFAULT_AMPLITUDE = -1;
  public static final int EFFECT_CLICK = 0;
  public static final int EFFECT_TICK = 2;

  VibrationEffect() {}

  @NonNull
  public static VibrationEffect createOneShot(long milliseconds, int amplitude) { throw new RuntimeException("stub"); }

  @NonNull
  public static VibrationEffect createWaveform(@NonNull long[] timings, int repeat) { throw new RuntimeException("stub"); }

  @NonNull
  public static VibrationEffect createWaveform(@NonNull long[] timings, @NonNull int[] amplitudes, int repeat) { throw new RuntimeException("stub"); }

  @NonNull
  public static VibrationEffect createPredefined(int effectId) { throw new RuntimeException("stub"); }

  public abstract long getDuration();
}
