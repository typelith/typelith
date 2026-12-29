package lith.lapis;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.provider.MediaStore;
import android.util.AtomicFile;
import android.util.Log;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** One embedded program per :task process. Only the scheduler may bind this service. */
public final class LapisJobService extends JobService {
    private static final String TAG = "LapisJob";
    private static final int OK = 0, UNKNOWN = 1, REFUSED = 2;

    private static Bundle tasks(Context context) {
        try {
            return context.getPackageManager().getServiceInfo(new ComponentName(context, LapisJobService.class),
                    PackageManager.GET_META_DATA).metaData;
        } catch (PackageManager.NameNotFoundException e) {
            return null;
        }
    }

    private static boolean submit(Context context, int job, String id, long delay, long period,
                                  int network, boolean charging, boolean media) {
        PersistableBundle extras = new PersistableBundle();
        extras.putString("id", id);
        extras.putBoolean("media", media);
        extras.putInt("network", network);
        extras.putBoolean("charging", charging);
        JobInfo.Builder builder = new JobInfo.Builder(job, new ComponentName(context, LapisJobService.class))
                .setExtras(extras).setRequiredNetworkType(network).setRequiresCharging(charging);
        if (period > 0) builder.setPeriodic(period).setPersisted(true);
        else if (delay > 0 || !media) builder.setMinimumLatency(delay);
        if (media) {
            int descendants = JobInfo.TriggerContentUri.FLAG_NOTIFY_FOR_DESCENDANTS;
            builder.addTriggerContentUri(new JobInfo.TriggerContentUri(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, descendants));
            builder.addTriggerContentUri(new JobInfo.TriggerContentUri(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, descendants));
        }
        return context.getSystemService(JobScheduler.class).schedule(builder.build()) == JobScheduler.RESULT_SUCCESS;
    }

    // Android rejects persisted JobInfo with a TriggerContentUri. Keep just the
    // subscription in private storage, independent of either process's lifetime.
    private static AtomicFile subscription(Context context, String id) {
        return new AtomicFile(new File(context.getNoBackupFilesDir(), "media-" + id));
    }

    public static int schedule(String id, long delay, long period, int network, boolean charging, boolean media) {
        Context context = LapisContext.application();
        Bundle meta = tasks(context);
        int job = meta == null ? -1 : meta.getInt("task." + id, -1);
        if (job < 0) return UNKNOWN;
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        AtomicFile file = subscription(context, id);
        try {
            if (!submit(context, job, id, delay, period, network, charging, media)) return REFUSED;
            scheduler.cancel(~job);
            if (!media) file.delete();
            else {
                FileOutputStream stream = file.startWrite();
                try {
                    DataOutputStream out = new DataOutputStream(stream);
                    out.writeInt(network);
                    out.writeBoolean(charging);
                    out.writeLong(System.currentTimeMillis() + delay);
                    file.finishWrite(stream);
                } catch (IOException e) {
                    file.failWrite(stream);
                    throw e;
                }
            }
            return OK;
        } catch (IOException e) {
            scheduler.cancel(job);
            Log.e(TAG, "Saving media trigger", e);
            return REFUSED;
        } catch (RuntimeException e) {
            Log.e(TAG, "Scheduling " + id, e);
            return REFUSED;
        }
    }

    public static int cancel(String id) {
        Context context = LapisContext.application();
        Bundle meta = tasks(context);
        int job = meta == null ? -1 : meta.getInt("task." + id, -1);
        if (job < 0) return UNKNOWN;
        subscription(context, id).delete();
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        scheduler.cancel(job);
        scheduler.cancel(~job);
        return OK;
    }

    public static final class Boot extends BroadcastReceiver {
        @Override public void onReceive(Context context, Intent intent) {
            if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
            Bundle meta = tasks(context);
            if (meta == null) return;
            for (String key : meta.keySet()) {
                if (!key.startsWith("task.")) continue;
                String id = key.substring(5);
                AtomicFile file = subscription(context, id);
                if (!file.getBaseFile().exists()) continue;
                try (DataInputStream in = new DataInputStream(file.openRead())) {
                    int network = in.readInt();
                    boolean charging = in.readBoolean();
                    long delay = Math.max(0, in.readLong() - System.currentTimeMillis());
                    if (!submit(context, meta.getInt(key), id, delay, 0, network, charging, true))
                        Log.e(TAG, "Scheduler refused " + id);
                } catch (IOException | RuntimeException e) {
                    Log.e(TAG, "Restoring " + id, e);
                }
            }
        }
    }

    public interface StopListener { void onStop(); }
    private static volatile LapisJobService active;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final CountDownLatch done = new CountDownLatch(1);
    private JobParameters current;
    private StopListener listener;
    private volatile boolean stopped;

    /** Install the isolate's abort callback, including a stop during library or module loading. */
    public static String begin(StopListener callback) {
        LapisJobService service = active;
        if (service == null) return null;
        synchronized (service) {
            if (service.stopped) callback.onStop();
            else service.listener = callback;
        }
        return service.current.getExtras().getString("id");
    }

    @Override public boolean onStartJob(JobParameters params) {
        if (active != null) {
            // Program globals cannot be initialized twice. Retry in a fresh process.
            jobFinished(params, true);
            return true;
        }
        current = params;
        active = this;
        new Thread(null, () -> {
            boolean failed = true;
            try {
                System.loadLibrary("app");
                PersistableBundle extras = params.getExtras();
                String id = extras.getString("id");
                Bundle meta = tasks(this);
                int job = meta == null ? -1 : meta.getInt("task." + id, -1);
                int running = params.getJobId();
                if (job < 0 || (running != job && running != ~job)) throw new IllegalStateException("Unknown task " + id);
                String entry = meta.getString("job." + job);
                // Replacing a running id stops it. Alternate the nonnegative
                // public id with its negative complement for the next change.
                if (extras.getBoolean("media")) {
                    // A retry of a failed run may already have a live subscription.
                    if (stopped || !subscription(this, id).getBaseFile().exists()) return;
                    if (getSystemService(JobScheduler.class).getPendingJob(~running) == null &&
                            !submit(this, ~running, id, 0, 0, extras.getInt("network"), extras.getBoolean("charging"), true))
                        throw new IllegalStateException("Cannot renew " + id);
                }
                failed = LapisNative.nativeTask(entry) != 0;
            } catch (Throwable e) {
                Log.e(TAG, "Task crashed", e);
            } finally {
                done.countDown();
                boolean retry = failed;
                main.post(() -> {
                    if (stopped) return;
                    Log.i(TAG, "finished " + params.getJobId() + " failed=" + retry);
                    jobFinished(params, retry);
                    exitAfterReply();
                });
            }
        }, "lith-task", 8L << 20).start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        if (current == null || current.getJobId() != params.getJobId()) return true;
        synchronized (this) {
            stopped = true;
            if (listener != null) listener.onStop();
        }
        try { done.await(5, TimeUnit.SECONDS); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        exitAfterReply();
        return true;
    }

    // JobServiceEngine posts jobFinished to the main looper. Let it send
    // that message (or the stop acknowledgment) before ending this process.
    private void exitAfterReply() {
        main.post(() -> android.os.Process.killProcess(android.os.Process.myPid()));
    }
}
