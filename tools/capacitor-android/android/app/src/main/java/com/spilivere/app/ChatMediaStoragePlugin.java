package com.spilivere.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.OutputStream;
import java.util.Locale;

/** Small Android bridge for accurate network classification and gallery saves. */
@CapacitorPlugin(name = "ChatMediaStorage")
public class ChatMediaStoragePlugin extends Plugin {
    private static final int MAX_GALLERY_BYTES = 32 * 1024 * 1024;

    @PluginMethod
    public void getNetworkStatus(PluginCall call) {
        ConnectivityManager manager =
            (ConnectivityManager) getContext().getSystemService(android.content.Context.CONNECTIVITY_SERVICE);
        Network active = manager == null ? null : manager.getActiveNetwork();
        NetworkCapabilities capabilities =
            manager == null || active == null ? null : manager.getNetworkCapabilities(active);

        boolean connected = capabilities != null
            && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        String type = "unknown";
        boolean roaming = false;
        if (capabilities != null && capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
            type = "wifi";
        } else if (capabilities != null && capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) {
            type = "mobile";
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                roaming = !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_ROAMING);
                if (roaming) type = "roaming";
            }
        }

        JSObject result = new JSObject();
        result.put("type", type);
        result.put("isRoaming", roaming);
        result.put("connected", connected);
        call.resolve(result);
    }

    @PluginMethod
    public void saveToGallery(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject("L’enregistrement automatique dans la galerie nécessite Android 10 ou une version ultérieure.");
            return;
        }

        String mime = call.getString("mime", "").toLowerCase(Locale.ROOT);
        boolean isImage = mime.startsWith("image/");
        boolean isVideo = mime.startsWith("video/");
        if (!isImage && !isVideo) {
            call.reject("Seules les photos et vidéos peuvent être enregistrées dans la galerie.");
            return;
        }

        String encoded = call.getString("base64", "");
        String requestedName = call.getString("name", "spiloveure-media");
        if (encoded.isEmpty()) {
            call.reject("Le média à enregistrer est vide.");
            return;
        }

        getActivity().runOnUiThread(() -> {
            new Thread(() -> writeGalleryFile(call, encoded, requestedName, mime, isImage)).start();
        });
    }

    private void writeGalleryFile(PluginCall call, String encoded, String requestedName, String mime, boolean isImage) {
        Uri inserted = null;
        try {
            byte[] bytes = Base64.decode(encoded, Base64.DEFAULT);
            if (bytes.length == 0 || bytes.length > MAX_GALLERY_BYTES) {
                call.reject("Le média dépasse la taille autorisée pour l’enregistrement automatique.");
                return;
            }

            String filename = safeFilename(requestedName, mime);
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            values.put(
                MediaStore.MediaColumns.RELATIVE_PATH,
                isImage ? Environment.DIRECTORY_PICTURES + "/SPILOVEURE"
                    : Environment.DIRECTORY_MOVIES + "/SPILOVEURE"
            );
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);

            ContentResolver resolver = getContext().getContentResolver();
            Uri collection = isImage
                ? MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                : MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            inserted = resolver.insert(collection, values);
            if (inserted == null) throw new IllegalStateException("Impossible de créer le fichier dans la galerie.");

            try (OutputStream output = resolver.openOutputStream(inserted, "w")) {
                if (output == null) throw new IllegalStateException("Impossible d’écrire le fichier dans la galerie.");
                output.write(bytes);
                output.flush();
            }

            ContentValues published = new ContentValues();
            published.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(inserted, published, null, null);

            JSObject result = new JSObject();
            result.put("uri", inserted.toString());
            result.put("name", filename);
            call.resolve(result);
        } catch (Exception error) {
            if (inserted != null) {
                try { getContext().getContentResolver().delete(inserted, null, null); } catch (Exception ignored) {}
            }
            call.reject(error.getMessage() == null ? "Enregistrement dans la galerie impossible." : error.getMessage());
        }
    }

    private static String safeFilename(String requestedName, String mime) {
        String name = requestedName == null ? "" : requestedName.replaceAll("[\\\\/\\r\\n\\t]", "_").trim();
        if (name.isEmpty() || ".".equals(name) || "..".equals(name)) name = "spiloveure-media";
        if (!name.contains(".")) {
            String extension = mime.contains("png") ? ".png"
                : mime.contains("webp") ? ".webp"
                    : mime.contains("gif") ? ".gif"
                        : mime.contains("jpeg") || mime.contains("jpg") ? ".jpg"
                            : mime.contains("3gpp") ? ".3gp"
                                : mime.contains("quicktime") ? ".mov" : ".mp4";
            name += extension;
        }
        return name;
    }
}
