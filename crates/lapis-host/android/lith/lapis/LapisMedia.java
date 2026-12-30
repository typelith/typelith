package lith.lapis;

import android.app.Activity;
import android.app.RecoverableSecurityException;
import android.content.ContentResolver;
import android.content.Context;
import android.content.IntentSender;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import org.json.JSONArray;

/** One MediaStore query and one callback per page, even when the provider ignores the limit. */
public final class LapisMedia {
    private static final String[] COLUMNS = {
        "_id", "date_added", "media_type", "_display_name", "mime_type", "_size", "date_modified", "datetaken", "generation_modified"
    };

    public static Uri original(Uri uri) {
        return MediaStore.setRequireOriginal(uri);
    }

    /**
     * Deletes a row. Media another application added needs the user's consent, which the system asks for itself: from API 30 it
     * then deletes, on API 29 the consent only allows the application to.
     */
    public static void deleteRow(Context app, Uri uri, LapisDocument.Callback done) {
        LapisDocument.IO.execute(() -> deleteRow(app, uri, done, true));
    }

    private static void deleteRow(Context app, Uri uri, LapisDocument.Callback done, boolean mayAsk) {
        // two levels: making the question, inside the SecurityException handler, can fail too
        try {
            try {
                if (app.getContentResolver().delete(uri, null, null) > 0) done.onResult(null, null, null);
                else done.onResult(null, "PERMISSION_DENIED", "could not delete " + uri);
            } catch (SecurityException e) {
                IntentSender consent = null;
                if (mayAsk && Build.VERSION.SDK_INT >= 30) {
                    consent = MediaStore.createDeleteRequest(app.getContentResolver(), Collections.singletonList(uri)).getIntentSender();
                } else if (mayAsk && e instanceof RecoverableSecurityException) {
                    consent = ((RecoverableSecurityException) e).getUserAction().getActionIntent().getIntentSender();
                }
                if (consent == null) {
                    done.onResult(null, "PERMISSION_DENIED", e.toString());
                    return;
                }
                boolean asked = LapisHost.launchSenderForResult(consent, (result, data, error) -> {
                    if (error != null) done.onResult(null, "INTERNAL", error);
                    else if (result != Activity.RESULT_OK) done.onResult(null, "USER_CANCELLED", "the user kept the media");
                    else if (Build.VERSION.SDK_INT >= 30) done.onResult(null, null, null);
                    else LapisDocument.IO.execute(() -> deleteRow(app, uri, done, false));
                });
                if (!asked) done.onResult(null, "PERMISSION_DENIED", "no activity to ask the user from");
            }
        } catch (RuntimeException e) {
            done.onResult(null, "INTERNAL", e.toString());
        }
    }

    /** A single id when only row is specified, or the page strictly after (added, row). */
    public static void query(Context app, long row, long added, int limit, LapisDocument.Callback done) {
        LapisDocument.IO.execute(() -> {
            byte[] data;
            try {
                data = page(app, row, added, limit);
            } catch (SecurityException e) {
                done.onResult(null, "PERMISSION_DENIED", e.toString());
                return;
            } catch (RuntimeException e) {
                done.onResult(null, "INTERNAL", e.toString());
                return;
            }
            done.onResult(data, null, null);
        });
    }

    private static byte[] page(Context app, long row, long added, int limit) {
        Bundle args = new Bundle();
        String where = "is_pending = 0 AND media_type IN (1, 3)";
        if (added >= 0) {
            where += " AND (date_added < ? OR (date_added = ? AND _id < ?))";
            String date = Long.toString(added);
            args.putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, new String[] {date, date, Long.toString(row)});
        } else if (row >= 0) {
            where += " AND _id = ?";
            args.putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, new String[] {Long.toString(row)});
        }
        args.putString(ContentResolver.QUERY_ARG_SQL_SELECTION, where);
        args.putString(ContentResolver.QUERY_ARG_SQL_SORT_ORDER, "date_added DESC, _id DESC");
        args.putInt(ContentResolver.QUERY_ARG_LIMIT, limit);
        String[] columns = Build.VERSION.SDK_INT >= 30 ? COLUMNS : Arrays.copyOf(COLUMNS, 8);
        JSONArray rows = new JSONArray();
        try (Cursor c = app.getContentResolver().query(MediaStore.Files.getContentUri("external"), columns, args, null)) {
            if (c == null) throw new IllegalStateException("MediaStore query failed");
            while (rows.length() < limit && c.moveToNext()) {
                // Keep row ids and generations lossless across JSON.
                rows.put(new JSONArray().put(c.getString(0)).put(c.getString(1)).put(c.getInt(2))
                    .put(c.getString(3)).put(c.getString(4)).put(c.getLong(5)).put(c.getLong(6))
                    .put(c.isNull(7) ? null : Long.valueOf(c.getLong(7)))
                    .put(columns.length == 9 ? c.getString(8) : null));
            }
        }
        return rows.toString().getBytes(StandardCharsets.UTF_8);
    }
}
