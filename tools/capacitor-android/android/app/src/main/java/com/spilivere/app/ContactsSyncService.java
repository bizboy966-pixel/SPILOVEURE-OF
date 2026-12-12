package com.spilivere.app;

import android.accounts.Account;
import android.content.AbstractThreadedSyncAdapter;
import android.content.ContentResolver;
import android.content.Context;
import android.content.SyncResult;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.ContactsContract;
import android.util.Log;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

public class ContactsSyncService extends android.app.Service {
    private static final String TAG = "SpvContactsSync";
    private ContactsSyncAdapter adapter;

    @Override
    public void onCreate() {
        super.onCreate();
        adapter = new ContactsSyncAdapter(this, true);
    }

    @Override
    public android.os.IBinder onBind(android.content.Intent intent) {
        return adapter.getSyncAdapterBinder();
    }

    static final class ContactsSyncAdapter extends AbstractThreadedSyncAdapter {
        private final Context context;

        ContactsSyncAdapter(Context context, boolean autoInitialize) {
            super(context, autoInitialize);
            this.context = context.getApplicationContext();
        }

        @Override
        public void onPerformSync(
            Account account,
            Bundle extras,
            String authority,
            android.content.ContentProviderClient provider,
            SyncResult syncResult
        ) {
            try {
                syncCachedContacts(context, account);
            } catch (Exception error) {
                Log.e(TAG, "SPILOVEURE contacts sync failed", error);
                syncResult.stats.numIoExceptions++;
            }
        }
    }

    static int syncCachedContacts(Context context, Account account) throws Exception {
        android.content.SharedPreferences preferences = context.getSharedPreferences(
            PhoneContactsPlugin.PREFERENCES, Context.MODE_PRIVATE);
        if (!preferences.contains(PhoneContactsPlugin.PREF_MATCHES)) return 0;
        JSONArray matches = new JSONArray(preferences.getString(PhoneContactsPlugin.PREF_MATCHES, "[]"));
        ContentResolver resolver = context.getContentResolver();
        Uri rawContactsUri = syncAdapterUri(ContactsContract.RawContacts.CONTENT_URI);
        Uri dataUri = syncAdapterUri(ContactsContract.Data.CONTENT_URI);

        Map<String, String> existingBySourceId = new HashMap<>();
        try (Cursor cursor = resolver.query(
            syncAdapterUri(ContactsContract.RawContacts.CONTENT_URI),
            new String[] { ContactsContract.RawContacts._ID, ContactsContract.RawContacts.SOURCE_ID },
            ContactsContract.RawContacts.ACCOUNT_NAME + "=? AND " + ContactsContract.RawContacts.ACCOUNT_TYPE + "=?",
            new String[] { account.name, account.type },
            null
        )) {
            if (cursor != null) {
                while (cursor.moveToNext()) {
                    String id = cursor.getString(0);
                    String sourceId = cursor.getString(1);
                    if (id != null && sourceId != null) existingBySourceId.put(sourceId, id);
                }
            }
        }

        Set<String> retained = new HashSet<>();
        int synced = 0;
        for (int i = 0; i < matches.length(); i++) {
            JSONObject match = matches.getJSONObject(i);
            String sourceId = match.optString("sourceId", "");
            String displayName = match.optString("name", "SPILOVEURE Chat").trim();
            String phone = match.optString("phone", "").trim();
            String username = match.optString("username", "").trim();
            if (sourceId.isEmpty() || phone.isEmpty() || username.isEmpty()) continue;
            retained.add(sourceId);

            String rawContactId = existingBySourceId.get(sourceId);
            if (rawContactId == null) {
                android.content.ContentValues rawValues = new android.content.ContentValues();
                rawValues.put(ContactsContract.RawContacts.ACCOUNT_NAME, account.name);
                rawValues.put(ContactsContract.RawContacts.ACCOUNT_TYPE, account.type);
                rawValues.put(ContactsContract.RawContacts.SOURCE_ID, sourceId);
                Uri insertedRaw = resolver.insert(rawContactsUri, rawValues);
                if (insertedRaw == null) continue;
                rawContactId = insertedRaw.getLastPathSegment();
            } else {
                resolver.delete(
                    dataUri,
                    ContactsContract.Data.RAW_CONTACT_ID + "=?",
                    new String[] { rawContactId }
                );
            }

            addDataRow(resolver, dataUri, rawContactId, ContactsContract.CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE,
                ContactsContract.CommonDataKinds.StructuredName.DISPLAY_NAME, displayName.isEmpty() ? username : displayName);
            addDataRow(resolver, dataUri, rawContactId, ContactsContract.CommonDataKinds.Phone.CONTENT_ITEM_TYPE,
                ContactsContract.CommonDataKinds.Phone.NUMBER, phone);

            android.content.ContentValues chat = new android.content.ContentValues();
            chat.put(ContactsContract.Data.RAW_CONTACT_ID, rawContactId);
            chat.put(ContactsContract.Data.MIMETYPE, PhoneContactsPlugin.CHAT_MIME_TYPE);
            chat.put(ContactsContract.Data.DATA1, phone);
            chat.put(ContactsContract.Data.DATA2, username);
            resolver.insert(dataUri, chat);
            synced++;
        }

        for (Map.Entry<String, String> existing : existingBySourceId.entrySet()) {
            if (!retained.contains(existing.getKey())) {
                resolver.delete(rawContactsUri, ContactsContract.RawContacts._ID + "=?", new String[] { existing.getValue() });
            }
        }
        resolver.notifyChange(ContactsContract.Contacts.CONTENT_URI, null);
        preferences.edit().remove(PhoneContactsPlugin.PREF_MATCHES).apply();
        return synced;
    }

    private static void addDataRow(
        ContentResolver resolver,
        Uri dataUri,
        String rawContactId,
        String mimeType,
        String column,
        String value
    ) {
        android.content.ContentValues row = new android.content.ContentValues();
        row.put(ContactsContract.Data.RAW_CONTACT_ID, rawContactId);
        row.put(ContactsContract.Data.MIMETYPE, mimeType);
        row.put(column, value);
        if (ContactsContract.CommonDataKinds.Phone.CONTENT_ITEM_TYPE.equals(mimeType)) {
            row.put(ContactsContract.CommonDataKinds.Phone.TYPE, ContactsContract.CommonDataKinds.Phone.TYPE_MOBILE);
        }
        resolver.insert(dataUri, row);
    }

    private static Uri syncAdapterUri(Uri uri) {
        return uri.buildUpon()
            .appendQueryParameter(ContactsContract.CALLER_IS_SYNCADAPTER, "true")
            .build();
    }
}
