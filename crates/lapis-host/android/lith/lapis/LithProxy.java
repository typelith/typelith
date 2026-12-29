package lith.lapis;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.function.Predicate;

/**
 * The one InvocationHandler of `lith bindgen android`: every Java listener interface a generated
 * module passes a TS callback for, the Runnable that hops a main-thread call onto the main Looper, and the Kotlin
 * {@code Continuation} of a {@code suspend} call are {@link java.lang.reflect.Proxy} instances of this handler. Its
 * natives are registered by lith-core's JNI bridge (src/jni/, install() from JNI_OnLoad); the bridge calls the static
 * factories below, and {@link #unheard}. Kotlin's EmptyCoroutineContext is found by reflection.
 */
final class LithProxy implements InvocationHandler {
    static final int LISTENER = 0;
    static final int RUNNABLE = 1;
    static final int CONTINUATION = 2;

    private final int kind;
    private final long id;
    private final String method;

    private LithProxy(int kind, long id, String method) {
        this.kind = kind;
        this.id = id;
        this.method = method;
    }

    static Object listener(Class<?> iface, String method, long id) {
        return Proxy.newProxyInstance(iface.getClassLoader(), new Class<?>[] {iface}, new LithProxy(LISTENER, id, method));
    }

    static Runnable runnable(long token) {
        return (Runnable) Proxy.newProxyInstance(LithProxy.class.getClassLoader(), new Class<?>[] {Runnable.class},
                new LithProxy(RUNNABLE, token, "run"));
    }

    static Object continuation(long token) throws ClassNotFoundException {
        Class<?> c = Class.forName("kotlin.coroutines.Continuation", false, LithProxy.class.getClassLoader());
        return Proxy.newProxyInstance(c.getClassLoader(), new Class<?>[] {c}, new LithProxy(CONTINUATION, token, "resumeWith"));
    }

    /** The program thread that heard listener {@code id} has ended (a terminated Worker): what is kept for that listener alone is free again. */
    static void unheard(long id) {
        Predicate<Object> gone = l -> {
            if (l == null || !Proxy.isProxyClass(l.getClass()) || !(Proxy.getInvocationHandler(l) instanceof LithProxy)) return false;
            LithProxy p = (LithProxy) Proxy.getInvocationHandler(l);
            return p.kind == LISTENER && p.id == id;
        };
        LapisIntents.forget(gone);
        LapisNfc.forget(gone);
    }

    private static volatile Object context;

    private static Object emptyContext() throws ReflectiveOperationException {
        Object c = context;
        if (c == null) {
            c = Class.forName("kotlin.coroutines.EmptyCoroutineContext", true, LithProxy.class.getClassLoader())
                    .getField("INSTANCE").get(null);
            context = c;
        }
        return c;
    }

    @Override
    public Object invoke(Object proxy, Method m, Object[] args) throws Throwable {
        String name = m.getName();
        if (m.getDeclaringClass() == Object.class) {
            switch (name) {
                case "equals": return proxy == args[0];
                case "hashCode": return System.identityHashCode(proxy);
                default: return "LithProxy[" + kind + ":" + id + "]";
            }
        }
        switch (kind) {
            case RUNNABLE:
                nativeRun(id);
                return null;
            case CONTINUATION:
                if (name.equals("getContext")) return emptyContext();
                if (name.equals("resumeWith")) nativeResume(id, args[0]);
                return null;
            default:
                if (name.equals(method)) nativeInvoke(id, args == null ? new Object[0] : args);
                return zero(m.getReturnType());
        }
    }

    /** The default value a listener method returns (the projected listeners return void). */
    private static Object zero(Class<?> t) {
        if (!t.isPrimitive() || t == void.class) return null;
        if (t == boolean.class) return Boolean.FALSE;
        if (t == char.class) return (char) 0;
        if (t == byte.class) return (byte) 0;
        if (t == short.class) return (short) 0;
        if (t == int.class) return 0;
        if (t == long.class) return 0L;
        if (t == float.class) return 0f;
        return 0d;
    }

    @Override
    @SuppressWarnings({"deprecation", "removal"})
    protected void finalize() {
        nativeDrop(kind, id);
    }

    private static native void nativeInvoke(long id, Object[] args);
    private static native void nativeRun(long token);
    private static native void nativeResume(long token, Object result);
    private static native void nativeDrop(int kind, long id);
}
