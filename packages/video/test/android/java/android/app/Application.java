package android.app;
import android.os.Bundle;
public class Application extends android.content.Context {
    public interface ActivityLifecycleCallbacks {
        void onActivityPaused(Activity a);
        void onActivityResumed(Activity a);
        void onActivityDestroyed(Activity a);
        void onActivityCreated(Activity a, Bundle b);
        void onActivityStarted(Activity a);
        void onActivityStopped(Activity a);
        void onActivitySaveInstanceState(Activity a, Bundle b);
    }
    public void registerActivityLifecycleCallbacks(ActivityLifecycleCallbacks cb) {}
    public void unregisterActivityLifecycleCallbacks(ActivityLifecycleCallbacks cb) {}
}
