package android.content;

public class Intent {
    private int token;
    public Intent putExtra(String key, int value) { token = value; return this; }
    public int getIntExtra(String key, int fallback) { return token; }
    private String action;
    public Intent(Context ctx, Class<?> target) {}
    public Intent setAction(String a) { action = a; return this; }
    public String getAction() { return action; }
}
