package com.shantalife.leadflow;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * In-app update (Mahadi, 2026-12-09): download the new APK inside
 * the app with progress events, then hand it to the Android
 * system installer. Android always shows its own install
 * confirmation sheet, and the first time the user must allow
 * "install unknown apps" for LeadFlow — install() reports that
 * state so the web layer can guide the user to the setting.
 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    private static final String UPDATE_DIR = "updates";
    private static final String UPDATE_FILE = "leadflow-update.apk";

    private File updateFile() {
        File dir = new File(getContext().getCacheDir(), UPDATE_DIR);
        if (!dir.exists()) dir.mkdirs();
        return new File(dir, UPDATE_FILE);
    }

    private boolean canInstallPackages() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        return getContext().getPackageManager().canRequestPackageInstalls();
    }

    /** Whether the app may trigger installs / a download is ready. */
    @PluginMethod
    public void getState(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("canInstall", canInstallPackages());
        File f = updateFile();
        ret.put("downloaded", f.exists() && f.length() > 0);
        ret.put("sizeBytes", f.exists() ? f.length() : 0);
        call.resolve(ret);
    }

    /**
     * Download the APK, emitting "downloadProgress" events
     * { downloaded, total, percent } (percent -1 when the server
     * sends no Content-Length). Resolves when complete.
     */
    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !url.startsWith("https://")) {
            call.reject("A https download URL is required.");
            return;
        }
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(60000);
                conn.setInstanceFollowRedirects(true);
                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) {
                    call.reject("Download failed (HTTP " + code + ").");
                    return;
                }
                long total = conn.getContentLengthLong();
                File target = updateFile();
                File tmp = new File(target.getParentFile(), UPDATE_FILE + ".part");
                long downloaded = 0;
                int lastPercent = -2;
                try (InputStream in = conn.getInputStream();
                     FileOutputStream out = new FileOutputStream(tmp)) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        out.write(buf, 0, n);
                        downloaded += n;
                        int percent = total > 0 ? (int) (downloaded * 100 / total) : -1;
                        if (percent != lastPercent) {
                            lastPercent = percent;
                            JSObject ev = new JSObject();
                            ev.put("downloaded", downloaded);
                            ev.put("total", total);
                            ev.put("percent", percent);
                            notifyListeners("downloadProgress", ev);
                        }
                    }
                }
                if (target.exists()) target.delete();
                if (!tmp.renameTo(target)) {
                    call.reject("Could not save the downloaded update.");
                    return;
                }
                JSObject ret = new JSObject();
                ret.put("sizeBytes", target.length());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Download failed: " + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    /**
     * Open the system installer for the downloaded APK. When the
     * install-unknown-apps permission is missing, opens that
     * settings page instead and resolves { needsPermission: true }
     * so the UI can explain and let the user tap Install again.
     */
    @PluginMethod
    public void install(PluginCall call) {
        File f = updateFile();
        if (!f.exists() || f.length() == 0) {
            call.reject("No downloaded update found.");
            return;
        }
        if (!canInstallPackages()) {
            Intent settings = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName())
            );
            settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(settings);
            JSObject ret = new JSObject();
            ret.put("needsPermission", true);
            call.resolve(ret);
            return;
        }
        Uri uri = FileProvider.getUriForFile(
            getContext(),
            getContext().getPackageName() + ".fileprovider",
            f
        );
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        JSObject ret = new JSObject();
        ret.put("needsPermission", false);
        call.resolve(ret);
    }
}
