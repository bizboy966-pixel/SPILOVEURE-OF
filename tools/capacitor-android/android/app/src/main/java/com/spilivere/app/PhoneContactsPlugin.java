package com.spilivere.app;

import android.Manifest;
import android.accounts.Account;
import android.accounts.AccountManager;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.provider.ContactsContract;
import android.os.Bundle;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Connects verified SPILOVEURE Chat members to Android's real Contacts app.
 * Phone numbers are read only after the user requests a sync in the Chat UI.
 */
@CapacitorPlugin(
    name = "PhoneContacts",
    permissions = {
        @Permission(
            alias = "contacts",
            strings = { Manifest.permission.READ_CONTACTS }
        )
    }
)
public class PhoneContactsPlugin extends Plugin {
    static final String CHAT_MIME_TYPE = "vnd.android.cursor.item/vnd.com.spilivere.app.chat";
    static final String PREFERENCES = "spiloveure_contacts_sync";
    static final String PREF_MATCHES = "pending_chat_matches";
    private static final String EXTRA_PHONE = "spv_chat_phone";

    @Override
    public void load() {
        super.load();
        handlePhoneIntent(getActivity() == null ? null : getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        handlePhoneIntent(intent);
    }

    @PluginMethod
    public void checkPermission(PluginCall call) {
        call.resolve(permissionPayload());
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (hasContactsPermissions()) {
            call.resolve(permissionPayload());
            return;
        }
        requestPermissionForAlias("contacts", call, "contactsPermissionCallback");
    }

    @PermissionCallback
    private void contactsPermissionCallback(PluginCall call) {
        call.resolve(permissionPayload());
    }

    @PluginMethod
    public void readPhoneContacts(PluginCall call) {
        if (!hasContactsPermissions()) {
            call.reject("Autorisez l’accès aux contacts avant de lancer la synchronisation.");
            return;
        }
        JSArray contacts = new JSArray();
        Set<String> unique = new HashSet<>();
        String[] projection = {
            ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
            ContactsContract.CommonDataKinds.Phone.NUMBER
        };
        try (Cursor cursor = getContext().getContentResolver().query(
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
            projection,
            null,
            null,
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " COLLATE LOCALIZED ASC"
        )) {
            if (cursor != null) {
                int idColumn = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.CONTACT_ID);
                int nameColumn = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME);
                int numberColumn = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.NUMBER);
                while (cursor.moveToNext()) {
                    String contactId = cursor.getString(idColumn);
                    String name = cursor.getString(nameColumn);
                    String phone = cursor.getString(numberColumn);
                    String digits = digits(phone);
                    if (contactId == null || digits.length() < 7 || digits.length() > 15) continue;
                    String key = contactId + ":" + digits;
                    if (!unique.add(key)) continue;
                    JSObject row = new JSObject();
                    row.put("contactId", contactId);
                    row.put("name", name == null ? "" : name);
                    row.put("phone", phone == null ? "" : phone.trim());
                    contacts.put(row);
                }
            }
            JSObject result = new JSObject();
            result.put("contacts", contacts);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Impossible de lire les numéros des contacts du téléphone.", error);
        }
    }

    @PluginMethod
    public void syncChatActions(PluginCall call) {
        if (!hasContactsPermissions()) {
            call.reject("Autorisez l’accès aux contacts avant de lancer la synchronisation.");
            return;
        }
        JSArray matches = call.getArray("matches", new JSArray());
        try {
            JSONArray pendingMatches = new JSONArray();
            for (int index = 0; index < matches.length(); index++) {
                JSONObject match = matches.getJSONObject(index);
                String contactId = match.optString("contactId", "").trim();
                String phone = match.optString("phone", "").trim();
                String username = match.optString("username", "").trim();
                if (contactId.isEmpty() || phone.isEmpty() || username.isEmpty()) continue;
                String numberDigits = digits(phone);
                if (numberDigits.length() < 7 || numberDigits.length() > 15) continue;
                JSONObject storedMatch = new JSONObject();
                storedMatch.put("sourceId", "spv-" + contactId + "-" + numberDigits);
                storedMatch.put("contactId", contactId);
                storedMatch.put("name", match.optString("name", "").trim());
                storedMatch.put("phone", phone);
                storedMatch.put("username", username);
                pendingMatches.put(storedMatch);
            }

            Account account = new Account(AuthenticatorService.ACCOUNT_NAME, AuthenticatorService.ACCOUNT_TYPE);
            AccountManager accountManager = AccountManager.get(getContext());
            boolean added = accountManager.addAccountExplicitly(account, null, null);
            boolean exists = false;
            for (Account existing : accountManager.getAccountsByType(AuthenticatorService.ACCOUNT_TYPE)) {
                if (account.equals(existing)) {
                    exists = true;
                    break;
                }
            }
            if (!added && !exists) {
                call.reject("Impossible d’activer le compte Contacts SPILOVEURE.");
                return;
            }
            getContext().getSharedPreferences(PREFERENCES, 0).edit()
                .putString(PREF_MATCHES, pendingMatches.toString())
                .apply();
            ContentResolver.setIsSyncable(account, ContactsContract.AUTHORITY, 1);
            ContentResolver.setSyncAutomatically(account, ContactsContract.AUTHORITY, true);
            Bundle syncOptions = new Bundle();
            syncOptions.putBoolean(ContentResolver.SYNC_EXTRAS_MANUAL, true);
            syncOptions.putBoolean(ContentResolver.SYNC_EXTRAS_EXPEDITED, true);
            ContentResolver.requestSync(account, ContactsContract.AUTHORITY, syncOptions);
            JSObject result = new JSObject();
            result.put("contactsScanned", matches.length());
            result.put("matches", pendingMatches.length());
            result.put("syncScheduled", true);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Impossible de préparer la synchronisation avec les contacts Android.", error);
        }
    }

    private boolean hasContactsPermissions() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED;
    }

    private JSObject permissionPayload() {
        boolean canRead = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED;
        JSObject result = new JSObject();
        result.put("read", canRead ? "granted" : "denied");
        return result;
    }

    private void handlePhoneIntent(Intent intent) {
        if (intent == null) return;
        String phone = intent.getStringExtra(EXTRA_PHONE);
        Uri data = intent.getData();
        if ((phone == null || phone.trim().isEmpty())
            && CHAT_MIME_TYPE.equals(intent.getType())
            && data != null) {
            try (Cursor cursor = getContext().getContentResolver().query(
                data,
                new String[] { ContactsContract.Data.DATA1 },
                null,
                null,
                null
            )) {
                if (cursor != null && cursor.moveToFirst()) phone = cursor.getString(0);
            } catch (Exception error) {
                android.util.Log.e("SpvPhoneContacts", "Could not read the selected contact action", error);
            }
        }
        if ((phone == null || phone.trim().isEmpty()) && data != null && "imto".equalsIgnoreCase(data.getScheme())) {
            String target = data.getSchemeSpecificPart();
            if (target != null) {
                int separator = target.lastIndexOf('@');
                phone = Uri.decode(separator >= 0 ? target.substring(0, separator) : target);
            }
        }
        if (phone == null || phone.trim().isEmpty()) return;
        intent.removeExtra(EXTRA_PHONE);
        intent.setData(null);
        intent.setType(null);
        JSObject payload = new JSObject();
        payload.put("phone", phone.trim());
        notifyListeners("openChat", payload, true);
    }

    private static String digits(String phone) {
        return phone == null ? "" : phone.replaceAll("\\D+", "");
    }
}
