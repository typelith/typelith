package lith.lapis;

import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Handler;
import android.os.HandlerThread;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Pure framework {@link SensorManager} adapter for {@code @lapisui/sensors}:
 * high-frequency IMU streams (accelerometer, gyroscope, game/rotation vector) run on a dedicated
 * {@link HandlerThread} and publish atomic 5-word snapshots ({@code [timestampNs, f32(x), f32(y), f32(z), f32(w)]})
 * for zero-tearing polling via {@link #readSnapshot(int)}, avoiding JS event-loop flooding.
 */
public final class LapisSensors {
    private LapisSensors() {}

    public interface StepListener {
        void onSteps(float steps);
    }

    private static final class ImuStream {
        final SensorManager manager;
        final SensorEventListener listener;
        final boolean computeW;
        volatile long[] snapshot;

        ImuStream(SensorManager manager, SensorEventListener listener, boolean computeW) {
            this.manager = manager;
            this.listener = listener;
            this.computeW = computeW;
        }
    }

    private static final class StepStream {
        final SensorManager manager;
        final SensorEventListener listener;

        StepStream(SensorManager manager, SensorEventListener listener) {
            this.manager = manager;
            this.listener = listener;
        }
    }

    private static final AtomicInteger nextId = new AtomicInteger(1);
    private static final ConcurrentHashMap<Integer, ImuStream> imuStreams = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<Integer, StepStream> stepStreams = new ConcurrentHashMap<>();
    private static HandlerThread sensorThread;
    private static Handler sensorHandler;

    private static synchronized Handler handler() {
        if (sensorThread == null || !sensorThread.isAlive()) {
            sensorThread = new HandlerThread("LapisSensors");
            sensorThread.setDaemon(true);
            sensorThread.start();
            sensorHandler = new Handler(sensorThread.getLooper());
        }
        return sensorHandler;
    }

    /**
     * Opens a SensorManager stream for {@code sensorType} (e.g. TYPE_ACCELEROMETER=1, TYPE_GYROSCOPE=4,
     * TYPE_GAME_ROTATION_VECTOR=15, TYPE_ROTATION_VECTOR=11). Returns stream id > 0, or -1 if hardware is absent.
     */
    public static int openImu(Context ctx, int sensorType, int samplingPeriodUs) {
        SensorManager sm = (SensorManager) ctx.getSystemService(Context.SENSOR_SERVICE);
        if (sm == null) return -1;
        Sensor sensor = sm.getDefaultSensor(sensorType);
        if (sensor == null && sensorType == Sensor.TYPE_GAME_ROTATION_VECTOR) {
            sensor = sm.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR);
        }
        if (sensor == null) return -1;
        final boolean isQuat = sensor.getType() == Sensor.TYPE_GAME_ROTATION_VECTOR
                || sensor.getType() == Sensor.TYPE_ROTATION_VECTOR;
        final int id = nextId.getAndIncrement();
        final ImuStream[] holder = new ImuStream[1];
        SensorEventListener listener = new SensorEventListener() {
            @Override
            public void onSensorChanged(SensorEvent event) {
                ImuStream st = holder[0];
                if (st == null || event == null || event.values == null || event.values.length < 3) return;
                float x = event.values[0];
                float y = event.values[1];
                float z = event.values[2];
                float w = 0.0f;
                if (st.computeW) {
                    if (event.values.length >= 4 && event.values[3] != 0.0f) {
                        w = event.values[3];
                    } else {
                        float sq = 1.0f - (x * x + y * y + z * z);
                        w = sq > 0.0f ? (float) Math.sqrt(sq) : 0.0f;
                    }
                }
                st.snapshot = new long[] {
                    event.timestamp,
                    Float.floatToRawIntBits(x) & 0xffffffffL,
                    Float.floatToRawIntBits(y) & 0xffffffffL,
                    Float.floatToRawIntBits(z) & 0xffffffffL,
                    Float.floatToRawIntBits(w) & 0xffffffffL,
                };
            }

            @Override
            public void onAccuracyChanged(Sensor sensor, int accuracy) {}
        };
        ImuStream stream = new ImuStream(sm, listener, isQuat);
        holder[0] = stream;
        int period = samplingPeriodUs > 0 ? samplingPeriodUs : SensorManager.SENSOR_DELAY_GAME;
        boolean ok = sm.registerListener(listener, sensor, period, handler());
        if (!ok) return -1;
        imuStreams.put(id, stream);
        return id;
    }

    /** Returns {@code [timestampNs, f32(x), f32(y), f32(z), f32(w)]} or null until a sample arrives. */
    public static long[] readSnapshot(int id) {
        ImuStream st = imuStreams.get(id);
        return st == null ? null : st.snapshot;
    }

    public static void closeImu(int id) {
        ImuStream st = imuStreams.remove(id);
        if (st != null) st.manager.unregisterListener(st.listener);
    }

    /** Opens TYPE_STEP_COUNTER (19). Returns stream id > 0, or -1 if no hardware step counter exists. */
    public static int openStepCounter(Context ctx, final StepListener cb) {
        SensorManager sm = (SensorManager) ctx.getSystemService(Context.SENSOR_SERVICE);
        if (sm == null) return -1;
        Sensor sensor = sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER);
        if (sensor == null) return -1;
        final int id = nextId.getAndIncrement();
        SensorEventListener listener = new SensorEventListener() {
            @Override
            public void onSensorChanged(SensorEvent event) {
                if (event != null && event.values != null && event.values.length >= 1) {
                    cb.onSteps(event.values[0]);
                }
            }

            @Override
            public void onAccuracyChanged(Sensor sensor, int accuracy) {}
        };
        boolean ok = sm.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_NORMAL, handler());
        if (!ok) return -1;
        stepStreams.put(id, new StepStream(sm, listener));
        return id;
    }

    public static void closeStepCounter(int id) {
        StepStream st = stepStreams.remove(id);
        if (st != null) st.manager.unregisterListener(st.listener);
    }
}
