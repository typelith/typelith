package android.view.inputmethod;

public class CursorAnchorInfo {
    public static final int FLAG_HAS_VISIBLE_REGION = 1;

    public static class Builder {
        public Builder setSelectionRange(int a, int b) { return this; }
        public Builder setComposingText(int start, CharSequence text) { return this; }
        public Builder setInsertionMarkerLocation(float x, float top, float baseline, float bottom, int flags) { return this; }
        public Builder addCharacterBounds(int i, float l, float t, float r, float b, int flags) { return this; }
        public Builder setMatrix(android.graphics.Matrix m) { return this; }
        public CursorAnchorInfo build() { return null; }
    }
}
