package lith.lapis;
import android.app.Activity;
final class LapisContext {
    static Activity current = new Activity();
    static Activity activity() { return current; }
}
