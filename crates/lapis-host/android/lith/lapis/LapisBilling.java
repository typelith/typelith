package lith.lapis;

import android.content.Context;
import android.content.pm.PackageManager;

/**
 * Runtime availability probe for {@code @lapisui/play-billing}.
 * Play Billing requires Google Play Store ({@code com.android.vending}) and the optional
 * {@code com.android.billingclient:billing:9.x} Maven AAR.
 */
public final class LapisBilling {
    private LapisBilling() {}

    private static final String PLAY_STORE_PACKAGE = "com.android.vending";
    private static final String BILLING_CLIENT_CLASS = "com.android.billingclient.api.BillingClient";

    @SuppressWarnings("deprecation")
    public static boolean isPlayStoreInstalled(Context ctx) {
        if (ctx == null) return false;
        try {
            ctx.getPackageManager().getPackageInfo(PLAY_STORE_PACKAGE, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        } catch (Throwable t) {
            return false;
        }
    }

    public static boolean hasBillingClientLibrary() {
        try {
            Class.forName(BILLING_CLIENT_CLASS);
            return true;
        } catch (Throwable t) {
            return false;
        }
    }
}
