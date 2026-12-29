// Stand-in for androidx.annotation.MainThread (same name and CLASS retention: it lands in RuntimeInvisible*Annotations).
package androidx.annotation;

import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;

@Retention(RetentionPolicy.CLASS)
public @interface MainThread {}
