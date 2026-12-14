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
import java.io.File;
import java.io.FileOutputStream;
import java.io.RandomAccessFile;
import java.security.MessageDigest;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.Locale;

/** Android bridge for network classification, private media caching, and gallery saves. */
@CapacitorPlugin(name = "ChatMediaStorage")
public class ChatMediaStoragePlugin extends Plugin {
    private static final int MAX_GALLERY_BYTES = 32 * 1024 * 1024;
    private static final int MAX_CACHE_CHUNK_BYTES = 512 * 1024;
    private final Map<String, FileOutputStream> cacheStreams = new ConcurrentHashMap<>();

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
    public void getStorageLocations(PluginCall call) {
        JSObject result = new JSObject();
        result.put("phoneAvailable", true);
        result.put("sdAvailable", findRemovableStorage() != null);
        call.resolve(result);
    }

    @PluginMethod
    public void beginCachedMedia(PluginCall call) {
        runStorageTask(call, () -> {
            String key = requiredCacheKey(call);
            String location = requestedLocation(call);
            File directory = storageDirectory(location);
            File temporary = new File(directory, cacheFilename(key) + ".tmp");
            String streamKey = streamKey(key, location);
            closeCacheStream(streamKey);
            cacheStreams.put(streamKey, new FileOutputStream(temporary, false));
            return new JSObject();
        });
    }

    @PluginMethod
    public void writeCachedMediaChunk(PluginCall call) {
        runStorageTask(call, () -> {
            String key = requiredCacheKey(call);
            String location = requestedLocation(call);
            String encoded = call.getString("base64", "");
            if (encoded.isEmpty()) throw new IllegalArgumentException("Le bloc de média est vide.");
            byte[] bytes = Base64.decode(encoded, Base64.DEFAULT);
            if (bytes.length == 0 || bytes.length > MAX_CACHE_CHUNK_BYTES) {
                throw new IllegalArgumentException("La taille du bloc de média n’est pas valide.");
            }
            FileOutputStream stream = cacheStreams.get(streamKey(key, location));
            if (stream == null) throw new IllegalStateException("L’écriture du cache n’a pas été initialisée.");
            synchronized (stream) {
                stream.write(bytes);
                stream.flush();
            }
            return new JSObject();
        });
    }

    @PluginMethod
    public void finishCachedMedia(PluginCall call) {
        runStorageTask(call, () -> {
            String key = requiredCacheKey(call);
            String location = requestedLocation(call);
            String streamKey = streamKey(key, location);
            FileOutputStream stream = cacheStreams.remove(streamKey);
            if (stream == null) throw new IllegalStateException("Aucun média n’est en cours d’écriture.");
            stream.close();
            File directory = storageDirectory(location);
            File temporary = new File(directory, cacheFilename(key) + ".tmp");
            File destination = new File(directory, cacheFilename(key) + ".bin");
            File backup = new File(directory, cacheFilename(key) + ".bak");
            if (backup.exists() && !backup.delete()) {
                throw new IllegalStateException("Impossible de nettoyer l’ancien fichier temporaire du cache.");
            }
            boolean hadDestination = destination.exists();
            if (hadDestination && !destination.renameTo(backup)) {
                throw new IllegalStateException("Impossible de remplacer l’ancien fichier du cache.");
            }
            if (!temporary.renameTo(destination)) {
                if (hadDestination) backup.renameTo(destination);
                throw new IllegalStateException("Impossible d’enregistrer le fichier dans l’emplacement choisi.");
            }
            if (backup.exists()) backup.delete();
            JSObject result = new JSObject();
            result.put("size", destination.length());
            return result;
        });
    }

    @PluginMethod
    public void abortCachedMedia(PluginCall call) {
        runStorageTask(call, () -> {
            String key = requiredCacheKey(call);
            String location = requestedLocation(call);
            closeCacheStream(streamKey(key, location));
            File temporary = new File(storageDirectory(location), cacheFilename(key) + ".tmp");
            if (temporary.exists()) temporary.delete();
            return new JSObject();
        });
    }

    @PluginMethod
    public void getCachedMediaInfo(PluginCall call) {
        runStorageTask(call, () -> {
            File file = cachedMediaFile(requiredCacheKey(call), requestedLocation(call));
            JSObject result = new JSObject();
            result.put("exists", file.isFile());
            result.put("size", file.isFile() ? file.length() : 0);
            return result;
        });
    }

    @PluginMethod
    public void readCachedMediaChunk(PluginCall call) {
        runStorageTask(call, () -> {
            File file = cachedMediaFile(requiredCacheKey(call), requestedLocation(call));
            if (!file.isFile()) throw new IllegalStateException("Le fichier du cache n’est plus disponible.");
            Object rawOffset = call.getData().get("offset");
            Object rawLength = call.getData().get("length");
            long offset = rawOffset instanceof Number ? ((Number) rawOffset).longValue() : -1;
            int length = rawLength instanceof Number ? ((Number) rawLength).intValue() : 0;
            if (offset < 0 || length < 1 || length > MAX_CACHE_CHUNK_BYTES || offset > file.length()) {
                throw new IllegalArgumentException("La plage de lecture du cache n’est pas valide.");
            }
            int bytesToRead = (int) Math.min(length, file.length() - offset);
            byte[] bytes = new byte[bytesToRead];
            try (RandomAccessFile input = new RandomAccessFile(file, "r")) {
                input.seek(offset);
                input.readFully(bytes);
            }
            JSObject result = new JSObject();
            result.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
            result.put("size", file.length());
            return result;
        });
    }

    @PluginMethod
    public void deleteCachedMedia(PluginCall call) {
        runStorageTask(call, () -> {
            String key = requiredCacheKey(call);
            String location = requestedLocation(call);
            closeCacheStream(streamKey(key, location));
            File directory = storageDirectory(location);
            File destination = new File(directory, cacheFilename(key) + ".bin");
            File temporary = new File(directory, cacheFilename(key) + ".tmp");
            if (destination.exists() && !destination.delete()) {
                throw new IllegalStateException("Impossible de supprimer le média du cache.");
            }
            if (temporary.exists()) temporary.delete();
            return new JSObject();
        });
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

    private interface StorageTask {
        JSObject run() throws Exception;
    }

    private void runStorageTask(PluginCall call, StorageTask task) {
        new Thread(() -> {
            try {
                call.resolve(task.run());
            } catch (Exception error) {
                call.reject(error.getMessage() == null ? "Opération de stockage impossible." : error.getMessage());
            }
        }).start();
    }

    private String requiredCacheKey(PluginCall call) {
        String key = call.getString("key", "").trim();
        if (key.isEmpty()) throw new IllegalArgumentException("Identifiant de média manquant.");
        return key;
    }

    private String requestedLocation(PluginCall call) {
        String location = call.getString("location", "phone");
        if (!"phone".equals(location) && !"sd".equals(location)) {
            throw new IllegalArgumentException("L’emplacement de stockage n’est pas valide.");
        }
        return location;
    }

    private File cachedMediaFile(String key, String location) throws Exception {
        return new File(storageDirectory(location), cacheFilename(key) + ".bin");
    }

    private File storageDirectory(String location) throws Exception {
        File directory;
        if ("sd".equals(location)) {
            File removable = findRemovableStorage();
            if (removable == null) throw new IllegalStateException("Aucune carte SD accessible n’est insérée.");
            directory = new File(removable, "SPILOVEURE/chat-cache");
        } else {
            directory = new File(getContext().getFilesDir(), "chat-cache");
        }
        if (!directory.isDirectory() && !directory.mkdirs()) {
            throw new IllegalStateException("Impossible de créer le dossier de cache.");
        }
        return directory;
    }

    private File findRemovableStorage() {
        File[] locations = getContext().getExternalFilesDirs(null);
        if (locations == null) return null;
        for (File location : locations) {
            if (location == null || !Environment.isExternalStorageRemovable(location)) continue;
            if (!Environment.MEDIA_MOUNTED.equals(Environment.getExternalStorageState(location))) continue;
            return location;
        }
        return null;
    }

    private String streamKey(String key, String location) throws Exception {
        return location + ":" + cacheFilename(key);
    }

    private void closeCacheStream(String key) {
        FileOutputStream stream = cacheStreams.remove(key);
        if (stream == null) return;
        try { stream.close(); } catch (Exception ignored) {}
    }

    private static String cacheFilename(String key) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(key.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        StringBuilder result = new StringBuilder(digest.length * 2);
        for (byte value : digest) result.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        return result.toString();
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
