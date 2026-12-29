package android.content.pm;

public class PackageManager {
    public static final int GET_META_DATA = 128;
    public static class ApplicationInfo { public android.os.Bundle metaData; }
    public final ApplicationInfo info = new ApplicationInfo();
    public ApplicationInfo getApplicationInfo(String name, int flags) { return info; }
}
