// Stand-in for kotlin.Metadata (RUNTIME retention, the element names kotlinc writes).
package kotlin;

import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;

@Retention(RetentionPolicy.RUNTIME)
public @interface Metadata {
  int k() default 1;
  int[] mv() default {};
  String[] d1() default {};
  String[] d2() default {};
  String xs() default "";
  String pn() default "";
  int xi() default 0;
}
