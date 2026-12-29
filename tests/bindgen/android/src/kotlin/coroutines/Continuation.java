// Stand-in for kotlin.coroutines.Continuation (a suspend function's trailing parameter).
package kotlin.coroutines;

public interface Continuation<T> {
  Object getContext();
  void resumeWith(Object result);
}
