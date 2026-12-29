package android.view.inputmethod;

/** As in AOSP: closing ends the composition. */
public abstract class BaseInputConnection implements InputConnection {
    public BaseInputConnection(android.view.View v, boolean fullEditor) {}
    public void closeConnection() { finishComposingText(); }
}
