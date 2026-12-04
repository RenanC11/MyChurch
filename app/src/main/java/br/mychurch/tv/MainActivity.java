package br.mychurch.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Collections;
import java.util.Enumeration;

public class MainActivity extends Activity implements PhoneServer.Backend {

    private static final int PORT = 8765;
    private WebView web;
    private PhoneServer server;
    private SharedPreferences prefs;
    private Updater updater;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("mychurch", Context.MODE_PRIVATE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_FULLSCREEN);

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0a0e13"));
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        WebView.setWebContentsDebuggingEnabled(true);
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient());
        web.addJavascriptInterface(new Bridge(), "PainelAndroid");
        setContentView(web);
        hideSystemUi();

        server = new PhoneServer(this, PORT);
        server.start();

        updater = new Updater(this, new Updater.Listener() {
            @Override public void progress(int p) { js("window.painelUpdateProgress && window.painelUpdateProgress(" + p + ")"); }
            @Override public void ready() { js("window.painelUpdateReady && window.painelUpdateReady()"); }
            @Override public void needsPermission() { js("window.painelUpdatePermission && window.painelUpdatePermission()"); }
            @Override public void error(String m) { js("window.painelUpdateError && window.painelUpdateError(" + quote(m) + ")"); }
        });

        web.loadUrl("file:///android_asset/index.html");
        web.requestFocus();
    }

    private void hideSystemUi() {
        View d = getWindow().getDecorView();
        d.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemUi();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) { web.onResume(); web.resumeTimers(); js("window.painelResume && window.painelResume()"); }
    }

    @Override
    protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (server != null) server.stop();
        if (web != null) web.destroy();
        super.onDestroy();
    }

    /** Voltar fecha as configurações; se já estiver na tela principal, sai do app. Menu abre as configurações. */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        if (code == KeyEvent.KEYCODE_BACK) {
            if (event.getAction() == KeyEvent.ACTION_UP) {
                web.evaluateJavascript("(window.painelBack && window.painelBack()) ? 'yes' : 'no'", new ValueCallback<String>() {
                    @Override public void onReceiveValue(String v) {
                        if (v == null || !v.contains("yes")) finish();
                    }
                });
            }
            return true;
        }
        if (code == KeyEvent.KEYCODE_MENU) {
            if (event.getAction() == KeyEvent.ACTION_UP) js("window.painelMenu && window.painelMenu()");
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    private void js(final String code) {
        runOnUiThread(new Runnable() {
            @Override public void run() { if (web != null) web.evaluateJavascript(code, null); }
        });
    }

    private static String quote(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (char c : s.toCharArray()) {
            switch (c) {
                case '"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case ' ': b.append("\\u2028"); break;
                case ' ': b.append("\\u2029"); break;
                default:
                    if (c < 0x20) b.append(String.format("\\u%04x", (int) c)); else b.append(c);
            }
        }
        return b.append('"').toString();
    }

    // ------------------------------------------------------------------ PhoneServer.Backend

    @Override
    public byte[] asset(String name) throws IOException {
        InputStream in = getAssets().open(name);
        try {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
            return b.toByteArray();
        } finally { in.close(); }
    }

    @Override
    public synchronized String token() {
        String t = prefs.getString("token", null);
        if (t == null) {
            SecureRandom r = new SecureRandom();
            String abc = "abcdefghjkmnpqrstuvwxyz23456789";
            StringBuilder b = new StringBuilder();
            for (int i = 0; i < 10; i++) b.append(abc.charAt(r.nextInt(abc.length())));
            t = b.toString();
            prefs.edit().putString("token", t).apply();
        }
        return t;
    }

    @Override
    public String getSettings() { return prefs.getString("settings", "{}"); }

    @Override
    public void setSettings(String json) {
        prefs.edit().putString("settings", json).apply();
        js("window.painelRemote && window.painelRemote(" + quote(json) + ")");
    }

    @Override
    public File photosDir() {
        File d = new File(getFilesDir(), "photos");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    @Override
    public File mediaDir() {
        File d = new File(getFilesDir(), "midia");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    @Override
    public void onPhotosChanged() { js("window.painelPhotosChanged && window.painelPhotosChanged()"); }

    private static String localIp() {
        try {
            String fallback = null;
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (!(a instanceof Inet4Address) || a.isLoopbackAddress()) continue;
                    String ip = a.getHostAddress();
                    String name = ni.getName().toLowerCase();
                    if (name.startsWith("wlan") || name.startsWith("eth")) return ip;
                    if (fallback == null && a.isSiteLocalAddress()) fallback = ip;
                }
            }
            return fallback;
        } catch (Exception e) {
            return null;
        }
    }

    // ------------------------------------------------------------------ ponte com o painel (JavaScript)

    public class Bridge {
        @JavascriptInterface
        public String listPhotos() {
            File[] fs = photosDir().listFiles();
            StringBuilder b = new StringBuilder("[");
            if (fs != null) {
                Arrays.sort(fs);
                boolean first = true;
                for (File f : fs) {
                    if (!f.isFile() || !PhoneServer.isImage(f.getName())) continue;
                    if (!first) b.append(',');
                    first = false;
                    b.append(quote("file://" + f.getAbsolutePath()));
                }
            }
            return b.append(']').toString();
        }

        /** Endereço da pasta com as fotos dos missionários e imagens dos avisos (termina com /). */
        @JavascriptInterface
        public String mediaBase() { return "file://" + mediaDir().getAbsolutePath() + "/"; }

        @JavascriptInterface
        public String serverInfo() {
            String ip = localIp();
            if (ip == null) return "{}";
            return "{\"url\":" + quote("http://" + ip + ":" + PORT + "/?k=" + token()) + ",\"ip\":" + quote(ip) + ",\"port\":" + PORT + "}";
        }

        @JavascriptInterface
        public void saveSettings(String json) {
            if (json != null && json.startsWith("{")) prefs.edit().putString("settings", json).apply();
        }

        @JavascriptInterface
        public String version() {
            try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; }
            catch (Exception e) { return ""; }
        }

        /** Fim da contagem regressiva: fecha a tela de apresentação (o app). */
        @JavascriptInterface
        public void closeApp() {
            runOnUiThread(new Runnable() { @Override public void run() { finish(); } });
        }

        @JavascriptInterface
        public String device() { return Build.MANUFACTURER + " " + Build.MODEL; }

        @JavascriptInterface
        public int versionCode() {
            try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionCode; }
            catch (Exception e) { return 0; }
        }

        /** Repositório do GitHub onde o APK é publicado (definido na hora de compilar). */
        @JavascriptInterface
        public String updateRepo() { return BuildConfig.UPDATE_REPO; }

        @JavascriptInterface
        public void installUpdate(String url) {
            if (url != null && url.startsWith("https://")) updater.download(url);
        }

        /** Depois de liberar a permissão de instalar, tenta de novo com o arquivo já baixado. */
        @JavascriptInterface
        public boolean retryInstall() {
            if (!updater.hasDownload()) return false;
            runOnUiThread(new Runnable() { @Override public void run() { updater.install(); } });
            return true;
        }
    }
}
