package lith.lapis;

import android.app.Application;
import android.content.Intent;

/** The fixed Application class of Lapis apps (manifest {@code android:name}). */
public class LapisApplication extends Application {
    @Override
    public void startActivity(Intent intent) {
        super.startActivity(intent);
        // createChooser copies the target's ClipData when granting read access.
        if (Intent.ACTION_CHOOSER.equals(intent.getAction())) LapisFileProvider.handedOff(this, intent.getClipData());
    }

    @Override
    public void onCreate() {
        super.onCreate();
        LapisContext.attach(this);
    }
}
