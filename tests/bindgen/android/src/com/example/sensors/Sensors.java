// A callback-shaped API: listener interfaces (one Proxy method vs several), an enum, generics, nullability, @UiThread.
package com.example.sensors;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.UiThread;
import java.util.List;
import java.util.Map;

public class Sensors {
  public static final int MAX_LISTENERS = 3;
  public static String tag = "sensors";
  public final long createdAt = 0L;
  public double threshold;

  public interface Listener {
    void onReading(float value, @NonNull String unit, @NonNull Accuracy accuracy);
  }

  public interface MultiListener {
    void onStart();
    void onStop();
  }

  public interface Filter {
    boolean accept(float value);
  }

  public enum Accuracy { LOW, MEDIUM, HIGH }

  public Sensors(@NonNull String name) {}

  public Sensors(@NonNull String name, int rate) {}

  public void register(@NonNull Listener listener) {}

  public void registerAll(@NonNull MultiListener listener) {}

  public void setFilter(@Nullable Filter filter) {}

  @UiThread
  public static void showPanel(@NonNull String title) {}

  @Nullable
  public static String lastUnit() { return null; }

  @NonNull
  public List<String> units() { return null; }

  public Map<String, Integer> counts() { return null; }

  @NonNull
  public Accuracy accuracy() { return Accuracy.LOW; }

  public static <T> T pick(T a) { return a; }

  public Object raw() { return null; }

  @NonNull
  public byte[] snapshot() { return new byte[0]; }

  public void calibrate(@NonNull List<Double> offsets, @NonNull Map<Integer, String> labels) {}

  public void close() {}
}
