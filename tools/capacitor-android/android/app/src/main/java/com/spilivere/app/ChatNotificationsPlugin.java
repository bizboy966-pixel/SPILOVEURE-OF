package com.spilivere.app;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Native Android notifications for SPILOVEURE Chat:
 * - Android 13+ POST_NOTIFICATIONS runtime permission
 * - High-importance heads-up NotificationChannels (private & group)
 * - Real system phone ringtone picker (RingtoneManager)
 * - Direct link to Android system channel notification settings
 * - Real heads-up system notifications opening the target conversation on tap
 */
@CapacitorPlugin(
    name = "ChatNotifications",
    permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class ChatNotificationsPlugin extends Plugin {
    public static final String EXTRA_CONVERSATION_ID = "spv_chat_conversation_id";
    private static final String PREFS_NAME = "spv_chat_notifications_v1";
    private static final String CHANNEL_SILENT = "spv_chat_silent";

    @Override
    public void load() {
        super.load();
        ensureChannel("private");
        ensureChannel("group");
        ensureSilentChannel();
        if (getActivity() != null && getActivity().getIntent() != null) {
            handleNotificationIntent(getActivity().getIntent());
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        handleNotificationIntent(intent);
    }

    public void handleNotificationIntent(Intent intent) {
        if (intent == null) return;
        String conversationId = intent.getStringExtra(EXTRA_CONVERSATION_ID);
        if (conversationId == null || conversationId.trim().isEmpty()) return;
        intent.removeExtra(EXTRA_CONVERSATION_ID);
        JSObject payload = new JSObject();
        payload.put("conversationId", conversationId.trim());
        notifyListeners("notificationOpen", payload, true);
    }

    @PluginMethod
    public void checkPermission(PluginCall call) {
        call.resolve(buildPermissionPayload());
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (getPermissionState("notifications") != PermissionState.GRANTED) {
                requestPermissionForAlias("notifications", call, "notificationsPermissionCallback");
                return;
            }
        }
        call.resolve(buildPermissionPayload());
    }

    @PermissionCallback
    private void notificationsPermissionCallback(PluginCall call) {
        call.resolve(buildPermissionPayload());
    }

    @PluginMethod
    public void getChannelSettings(PluginCall call) {
        SharedPreferences prefs = prefs();
        JSObject result = new JSObject();
        result.put("privateSoundTitle", prefs.getString("private_title", "Sonnerie par défaut"));
        result.put("privateSoundUri", prefs.getString("private_uri", ""));
        result.put("groupSoundTitle", prefs.getString("group_title", "Sonnerie par défaut"));
        result.put("groupSoundUri", prefs.getString("group_uri", ""));
        result.put("osEnabled", NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
        call.resolve(result);
    }

    @PluginMethod
    public void pickRingtone(PluginCall call) {
        String channel = normalizeChannel(call.getString("channel"));
        String existingUri = prefs().getString(channel + "_uri", "");
        Intent intent = new Intent(RingtoneManager.ACTION_RINGTONE_PICKER);
        intent.putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, RingtoneManager.TYPE_NOTIFICATION);
        intent.putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true);
        intent.putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, true);
        intent.putExtra(
            RingtoneManager.EXTRA_RINGTONE_TITLE,
            "private".equals(channel) ? "Sonnerie — Messages privés" : "Sonnerie — Groupes & canaux"
        );
        if (!existingUri.isEmpty()) {
            intent.putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, Uri.parse(existingUri));
        } else {
            intent.putExtra(
                RingtoneManager.EXTRA_RINGTONE_EXISTING_URI,
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            );
        }
        call.getData().put("channel", channel);
        startActivityForResult(call, intent, "ringtonePickerCallback");
    }

    @ActivityCallback
    private void ringtonePickerCallback(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("Sélection de sonnerie annulée.");
            return;
        }
        String channel = normalizeChannel(call.getString("channel"));
        Uri pickedUri = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? result.getData().getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI, Uri.class)
            : result.getData().getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI);

        boolean silent = pickedUri == null;
        String uriValue = silent ? "silent" : pickedUri.toString();
        String title = "Silencieux";
        if (!silent) {
            try {
                Ringtone ringtone = RingtoneManager.getRingtone(getContext(), pickedUri);
                String resolved = ringtone != null ? ringtone.getTitle(getContext()) : null;
                title = (resolved != null && !resolved.trim().isEmpty()) ? resolved.trim() : "Sonnerie du téléphone";
            } catch (Exception ignored) {
                title = "Sonnerie du téléphone";
            }
        }

        SharedPreferences prefs = prefs();
        int nextVersion = prefs.getInt(channel + "_version", 1) + 1;
        String previousChannelId = channelIdFor(channel, prefs.getInt(channel + "_version", 1));
        prefs.edit()
            .putString(channel + "_uri", uriValue)
            .putString(channel + "_title", title)
            .putInt(channel + "_version", nextVersion)
            .apply();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = notificationManager();
            if (manager != null) {
                manager.deleteNotificationChannel(previousChannelId);
            }
        }
        ensureChannel(channel);

        JSObject payload = new JSObject();
        payload.put("channel", channel);
        payload.put("title", title);
        payload.put("uri", uriValue);
        payload.put("silent", silent);
        call.resolve(payload);
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        String channel = normalizeChannel(call.getString("channel"));
        String channelId = ensureChannel(channel);
        Context context = getContext();
        Intent intent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intent = new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, context.getPackageName());
            intent.putExtra(Settings.EXTRA_CHANNEL_ID, channelId);
        } else {
            intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + context.getPackageName()));
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            context.startActivity(intent);
            JSObject result = new JSObject();
            result.put("ok", true);
            call.resolve(result);
        } catch (Exception exception) {
            call.reject("Impossible d’ouvrir les paramètres système de notification.", exception);
        }
    }

    @PluginMethod
    public void showNotification(PluginCall call) {
        String conversationId = call.getString("conversationId", "");
        String title = call.getString("title", "SPILOVEURE Chat");
        String body = call.getString("body", "Nouveau message");
        boolean soundEnabled = Boolean.TRUE.equals(call.getBoolean("soundEnabled", true));
        String channel = normalizeChannel(call.getString("channel"));

        if (!isPermissionGranted()) {
            JSObject denied = new JSObject();
            denied.put("ok", false);
            call.resolve(denied);
            return;
        }

        String channelId = soundEnabled ? ensureChannel(channel) : ensureSilentChannel();
        Context context = getContext();
        Intent launchIntent = new Intent(context, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (conversationId != null && !conversationId.trim().isEmpty()) {
            launchIntent.putExtra(EXTRA_CONVERSATION_ID, conversationId.trim());
        }
        int notificationId = (conversationId != null && !conversationId.trim().isEmpty())
            ? Math.abs(conversationId.trim().hashCode())
            : (int) (System.currentTimeMillis() & 0x7fffffff);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(context, notificationId, launchIntent, flags);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.mipmap.ic_launcher_round)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(soundEnabled ? NotificationCompat.PRIORITY_HIGH : NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            .setContentIntent(contentIntent);

        if (!soundEnabled) {
            builder.setSilent(true);
        } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            Uri soundUri = resolveRingtoneUri(channel);
            if (soundUri != null) {
                builder.setSound(soundUri);
            }
            builder.setVibrate(new long[] { 0, 200, 100, 200 });
        }

        try {
            NotificationManagerCompat.from(context).notify(notificationId, builder.build());
            JSObject result = new JSObject();
            result.put("ok", true);
            call.resolve(result);
        } catch (SecurityException exception) {
            call.reject("Autorisation de notification Android requise.", exception);
        }
    }

    private JSObject buildPermissionPayload() {
        boolean osEnabled = NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
        String permission;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            PermissionState state = getPermissionState("notifications");
            if (state == PermissionState.GRANTED && osEnabled) {
                permission = "granted";
            } else if (state == PermissionState.DENIED) {
                permission = "denied";
            } else {
                permission = osEnabled ? "default" : "denied";
            }
        } else {
            permission = osEnabled ? "granted" : "denied";
        }
        JSObject result = new JSObject();
        result.put("permission", permission);
        result.put("osEnabled", osEnabled);
        return result;
    }

    private boolean isPermissionGranted() {
        boolean osEnabled = NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
        if (!osEnabled) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return getPermissionState("notifications") == PermissionState.GRANTED;
        }
        return true;
    }

    private String normalizeChannel(String raw) {
        return "group".equals(raw) ? "group" : "private";
    }

    private String channelIdFor(String channel, int version) {
        return "spv_chat_" + channel + "_v" + Math.max(1, version);
    }

    private Uri resolveRingtoneUri(String channel) {
        String stored = prefs().getString(channel + "_uri", "");
        if ("silent".equals(stored)) return null;
        if (!stored.isEmpty()) return Uri.parse(stored);
        return RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
    }

    private String ensureChannel(String channel) {
        int version = prefs().getInt(channel + "_version", 1);
        String channelId = channelIdFor(channel, version);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return channelId;
        NotificationManager manager = notificationManager();
        if (manager == null) return channelId;
        if (manager.getNotificationChannel(channelId) != null) return channelId;

        String label = "private".equals(channel)
            ? "SPILOVEURE Chat — Messages privés"
            : "SPILOVEURE Chat — Groupes & canaux";
        NotificationChannel created = new NotificationChannel(
            channelId,
            label,
            NotificationManager.IMPORTANCE_HIGH
        );
        created.setDescription("Alertes en temps réel des conversations SPILOVEURE Chat");
        created.enableVibration(true);
        created.setVibrationPattern(new long[] { 0, 200, 100, 200 });
        created.setShowBadge(true);
        created.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);

        Uri soundUri = resolveRingtoneUri(channel);
        if (soundUri == null) {
            created.setSound(null, null);
        } else {
            AudioAttributes attributes = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_COMMUNICATION_INSTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
            created.setSound(soundUri, attributes);
        }
        manager.createNotificationChannel(created);
        return channelId;
    }

    private String ensureSilentChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return CHANNEL_SILENT;
        NotificationManager manager = notificationManager();
        if (manager == null) return CHANNEL_SILENT;
        if (manager.getNotificationChannel(CHANNEL_SILENT) != null) return CHANNEL_SILENT;
        NotificationChannel silentChannel = new NotificationChannel(
            CHANNEL_SILENT,
            "SPILOVEURE Chat — Silencieux",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        silentChannel.setSound(null, null);
        silentChannel.enableVibration(false);
        manager.createNotificationChannel(silentChannel);
        return CHANNEL_SILENT;
    }

    private NotificationManager notificationManager() {
        return (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }
}
