package android.content;

public class Context {
    public static final String AUDIO_SERVICE = "audio";
    public final android.media.AudioManager audio = new android.media.AudioManager();
    public BroadcastReceiver receiver;

    public Context getApplicationContext() { return this; }
    public String getPackageName() { return "test"; }
    private final android.content.pm.PackageManager pm = new android.content.pm.PackageManager();
    public android.content.pm.PackageManager getPackageManager() { return pm; }
    public Object getSystemService(String name) { return audio; }
    public Intent registerReceiver(BroadcastReceiver r, IntentFilter f) { receiver = r; return null; }
    public void unregisterReceiver(BroadcastReceiver r) { receiver = null; }
    public java.io.File getCacheDir() { return new java.io.File("."); }
}
