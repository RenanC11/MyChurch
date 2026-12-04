package br.mychurch.tv;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Baixa o APK novo publicado no GitHub e abre o instalador do sistema.
 * O progresso e os erros são avisados ao painel (JavaScript) pelo Listener.
 */
public class Updater {

    public interface Listener {
        void progress(int percent);
        void ready();
        void needsPermission();
        void error(String message);
    }

    private final Activity activity;
    private final Listener listener;
    private volatile boolean busy;

    public Updater(Activity activity, Listener listener) {
        this.activity = activity;
        this.listener = listener;
    }

    /** Arquivo baixado: na pasta interna (Android 7+, entregue pelo ApkProvider) ou na pasta externa do app (Android 5/6). */
    static File apkFile(Activity a) {
        File dir = Build.VERSION.SDK_INT >= 24 ? new File(a.getCacheDir(), "update") : a.getExternalFilesDir(null);
        if (dir == null) dir = new File(a.getCacheDir(), "update");
        if (!dir.exists()) dir.mkdirs();
        return new File(dir, "mychurch.apk");
    }

    public void download(final String url) {
        if (busy) return;
        busy = true;
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    File out = apkFile(activity);
                    File tmp = new File(out.getParentFile(), "download.tmp");
                    fetch(url, tmp);
                    if (out.exists()) out.delete();
                    if (!tmp.renameTo(out)) throw new IOException("não consegui salvar o arquivo");
                    out.setReadable(true, false);
                    activity.runOnUiThread(new Runnable() { @Override public void run() { install(); } });
                } catch (Exception e) {
                    listener.error(e.getMessage() == null ? e.toString() : e.getMessage());
                } finally {
                    busy = false;
                }
            }
        }, "painel-update").start();
    }

    private void fetch(String address, File dest) throws IOException {
        HttpURLConnection c = null;
        for (int hop = 0; hop < 6; hop++) {
            c = (HttpURLConnection) new URL(address).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(30000);
            c.setRequestProperty("User-Agent", "MyChurch");
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null) throw new IOException("redirecionamento sem destino");
                address = new URL(new URL(address), loc).toString();
                continue;
            }
            if (code != 200) { c.disconnect(); throw new IOException("o servidor respondeu " + code); }
            break;
        }
        long total = c.getContentLength();
        InputStream in = c.getInputStream();
        OutputStream os = new FileOutputStream(dest);
        try {
            byte[] buf = new byte[65536];
            long done = 0;
            int n, last = -1;
            while ((n = in.read(buf)) > 0) {
                os.write(buf, 0, n);
                done += n;
                if (total > 0) {
                    int p = (int) (done * 100 / total);
                    if (p != last) { last = p; listener.progress(p); }
                }
            }
        } finally {
            os.close();
            in.close();
            c.disconnect();
        }
        if (dest.length() < 100000) throw new IOException("arquivo baixado incompleto");
    }

    /** Abre o instalador. Se o Fire TV ainda não permite este app instalar outros, abre a tela de permissão. */
    public boolean install() {
        File f = apkFile(activity);
        if (!f.exists()) { listener.error("arquivo da atualização não encontrado"); return false; }
        if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
            listener.needsPermission();
            try {
                activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.getPackageName())));
            } catch (Exception ignored) {
                try { activity.startActivity(new Intent(Settings.ACTION_SECURITY_SETTINGS)); } catch (Exception ignored2) { }
            }
            return false;
        }
        Uri uri;
        Intent i = new Intent(Intent.ACTION_VIEW);
        if (Build.VERSION.SDK_INT >= 24) {
            uri = Uri.parse("content://" + ApkProvider.AUTHORITY + "/mychurch.apk");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } else {
            uri = Uri.fromFile(f);
        }
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            activity.startActivity(i);
            listener.ready();
            return true;
        } catch (Exception e) {
            listener.error("não consegui abrir o instalador");
            return false;
        }
    }

    public boolean hasDownload() { return apkFile(activity).exists(); }
}
