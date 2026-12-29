package android.content;

/** LapisIntents asks it whose a shared content: URI is; this test shares none. */
public class Context {
    public android.content.pm.PackageManager getPackageManager() { return null; }
    public String getPackageName() { return "app"; }
}
