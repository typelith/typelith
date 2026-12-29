package lith.lapis;

import android.annotation.TargetApi;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.Build;
import android.os.Bundle;
import java.util.List;

/**
 * Pure framework Android 14+ ({@code android.credentials.CredentialManager}) adapter for {@code @lapisui/passkeys}.
 * Zero AndroidX credentials library; API 34+ classes are isolated in {@link Creds34} so
 * minSdk 29 devices load cleanly and report typed UNSUPPORTED_OS / HARDWARE_UNAVAILABLE when absent.
 */
public final class LapisCredentials {
    private static final String TYPE_PUBLIC_KEY = "androidx.credentials.TYPE_PUBLIC_KEY_CREDENTIAL";
    private static final String KEY_REQUEST_JSON = "androidx.credentials.BUNDLE_KEY_REQUEST_JSON";
    private static final String KEY_REG_RESPONSE = "androidx.credentials.BUNDLE_KEY_REGISTRATION_RESPONSE_JSON";
    private static final String KEY_AUTH_RESPONSE = "androidx.credentials.BUNDLE_KEY_AUTHENTICATION_RESPONSE_JSON";
    private static final String ACTION_CREDENTIAL_PROVIDER = "android.service.credentials.CredentialProviderService";

    private LapisCredentials() {}

    public interface Callback {
        void onResult(String responseJson, String errorCode, String errorMessage);
    }

    /** True only on API 34+ with CredentialManager present and at least one CredentialProviderService installed. */
    public static boolean isSupported(Context ctx) {
        if (Build.VERSION.SDK_INT < 34) return false;
        return Creds34.isSupported(ctx);
    }

    public static void createPasskey(Context ctx, String requestJson, Callback callback) {
        if (Build.VERSION.SDK_INT < 34) {
            callback.onResult(null, "UNSUPPORTED_OS", "Android CredentialManager requires API 34+");
            return;
        }
        if (!Creds34.isSupported(ctx)) {
            callback.onResult(null, "HARDWARE_UNAVAILABLE", "no CredentialProviderService installed (requires Google Play services or passkey provider)");
            return;
        }
        LapisActivity activity = LapisNative.activity;
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            callback.onResult(null, "INTERNAL", "no foreground Activity for CredentialManager");
            return;
        }
        Creds34.createPasskey(activity, requestJson, callback);
    }

    public static void getPasskey(Context ctx, String requestJson, Callback callback) {
        if (Build.VERSION.SDK_INT < 34) {
            callback.onResult(null, "UNSUPPORTED_OS", "Android CredentialManager requires API 34+");
            return;
        }
        if (!Creds34.isSupported(ctx)) {
            callback.onResult(null, "HARDWARE_UNAVAILABLE", "no CredentialProviderService installed (requires Google Play services or passkey provider)");
            return;
        }
        LapisActivity activity = LapisNative.activity;
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            callback.onResult(null, "INTERNAL", "no foreground Activity for CredentialManager");
            return;
        }
        Creds34.getPasskey(activity, requestJson, callback);
    }

    @TargetApi(34)
    private static final class Creds34 {
        static boolean isSupported(Context ctx) {
            android.credentials.CredentialManager cm = ctx.getSystemService(android.credentials.CredentialManager.class);
            if (cm == null) return false;
            PackageManager pm = ctx.getPackageManager();
            if (pm == null) return false;
            List<ResolveInfo> services = pm.queryIntentServices(new Intent(ACTION_CREDENTIAL_PROVIDER), 0);
            return services != null && !services.isEmpty();
        }

        private static String mapException(String type) {
            if (type == null) return "INTERNAL";
            if (type.contains("USER_CANCELED") || type.contains("USER_CANCELLED")) return "USER_CANCELLED";
            if (type.contains("UNSUPPORTED")) return "UNSUPPORTED_OS";
            if (type.contains("NO_CREATE_OPTIONS") || type.contains("NO_CREDENTIAL") || type.contains("PROVIDER_CONFIGURATION")) {
                return "HARDWARE_UNAVAILABLE";
            }
            return "INTERNAL";
        }

        static void createPasskey(LapisActivity activity, String requestJson, Callback cb) {
            android.credentials.CredentialManager cm = activity.getSystemService(android.credentials.CredentialManager.class);
            if (cm == null) {
                cb.onResult(null, "HARDWARE_UNAVAILABLE", "CredentialManager service unavailable");
                return;
            }
            Bundle data = new Bundle();
            data.putString(KEY_REQUEST_JSON, requestJson);
            Bundle candidate = new Bundle();
            candidate.putString(KEY_REQUEST_JSON, requestJson);
            android.credentials.CreateCredentialRequest req = new android.credentials.CreateCredentialRequest.Builder(
                    TYPE_PUBLIC_KEY, data, candidate).build();
            cm.createCredential(activity, req, null, activity.getMainExecutor(),
                    new android.os.OutcomeReceiver<android.credentials.CreateCredentialResponse, android.credentials.CreateCredentialException>() {
                        @Override
                        public void onResult(android.credentials.CreateCredentialResponse result) {
                            String json = result.getData().getString(KEY_REG_RESPONSE);
                            if (json == null) cb.onResult(null, "INTERNAL", "missing registration response JSON");
                            else cb.onResult(json, null, null);
                        }

                        @Override
                        public void onError(android.credentials.CreateCredentialException e) {
                            cb.onResult(null, mapException(e.getType()), e.getMessage() != null ? e.getMessage() : e.getType());
                        }
                    });
        }

        static void getPasskey(LapisActivity activity, String requestJson, Callback cb) {
            android.credentials.CredentialManager cm = activity.getSystemService(android.credentials.CredentialManager.class);
            if (cm == null) {
                cb.onResult(null, "HARDWARE_UNAVAILABLE", "CredentialManager service unavailable");
                return;
            }
            Bundle data = new Bundle();
            data.putString(KEY_REQUEST_JSON, requestJson);
            Bundle candidate = new Bundle();
            candidate.putString(KEY_REQUEST_JSON, requestJson);
            android.credentials.CredentialOption opt = new android.credentials.CredentialOption.Builder(
                    TYPE_PUBLIC_KEY, data, candidate).build();
            android.credentials.GetCredentialRequest req = new android.credentials.GetCredentialRequest.Builder(new Bundle())
                    .addCredentialOption(opt).build();
            cm.getCredential(activity, req, null, activity.getMainExecutor(),
                    new android.os.OutcomeReceiver<android.credentials.GetCredentialResponse, android.credentials.GetCredentialException>() {
                        @Override
                        public void onResult(android.credentials.GetCredentialResponse result) {
                            String json = result.getCredential().getData().getString(KEY_AUTH_RESPONSE);
                            if (json == null) cb.onResult(null, "INTERNAL", "missing authentication response JSON");
                            else cb.onResult(json, null, null);
                        }

                        @Override
                        public void onError(android.credentials.GetCredentialException e) {
                            cb.onResult(null, mapException(e.getType()), e.getMessage() != null ? e.getMessage() : e.getType());
                        }
                    });
        }
    }
}
