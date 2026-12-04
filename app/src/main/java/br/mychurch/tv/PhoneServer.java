package br.mychurch.tv;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Servidor HTTP mínimo que roda dentro do app da TV.
 * O celular (na mesma rede Wi-Fi) abre a página de configuração, cadastra avisos e missionários e envia fotos por aqui.
 * Todas as chamadas exigem o código de acesso (parâmetro k) que vai dentro do QR code.
 * Não depende de nada do Android, para poder ser testado fora dele.
 */
public class PhoneServer {

    /** O que o servidor precisa do app. */
    public interface Backend {
        byte[] asset(String name) throws IOException;
        String token();
        String getSettings();
        void setSettings(String json);
        File photosDir();
        /** Fotos dos missionários e imagens dos avisos (não entram no carrossel de fotos). */
        File mediaDir();
        void onPhotosChanged();
    }

    private static final int MAX_UPLOAD = 30 * 1024 * 1024;
    private final Backend backend;
    private final int port;
    private volatile ServerSocket socket;
    private volatile boolean running;

    public PhoneServer(Backend backend, int port) {
        this.backend = backend;
        this.port = port;
    }

    public int port() { return port; }

    public void start() {
        if (running) return;
        running = true;
        Thread t = new Thread(new Runnable() {
            @Override public void run() { loop(); }
        }, "mychurch-http");
        t.setDaemon(true);
        t.start();
    }

    public void stop() {
        running = false;
        try { if (socket != null) socket.close(); } catch (IOException ignored) { }
    }

    private void loop() {
        while (running) {
            try {
                ServerSocket ss = new ServerSocket();
                ss.setReuseAddress(true);
                ss.bind(new InetSocketAddress((InetAddress) null, port));
                socket = ss;
                while (running) {
                    final Socket c = ss.accept();
                    Thread w = new Thread(new Runnable() {
                        @Override public void run() { handle(c); }
                    }, "painel-http-conn");
                    w.setDaemon(true);
                    w.start();
                }
            } catch (IOException e) {
                if (!running) return;
                try { Thread.sleep(2000); } catch (InterruptedException ie) { return; }
            }
        }
    }

    // ------------------------------------------------------------------ HTTP

    private static final class Request {
        String method, path;
        Map<String, String> query = new HashMap<>();
        Map<String, String> headers = new HashMap<>();
        byte[] body = new byte[0];
    }

    private void handle(Socket c) {
        try {
            c.setSoTimeout(60000);
            InputStream in = new BufferedInputStream(c.getInputStream());
            OutputStream out = c.getOutputStream();
            Request r = read(in);
            if (r == null) { c.close(); return; }
            route(r, out);
            out.flush();
        } catch (Exception e) {
            // conexão perdida ou pedido inválido: só fecha
        } finally {
            try { c.close(); } catch (IOException ignored) { }
        }
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int ch;
        while ((ch = in.read()) != -1) {
            if (ch == '\n') break;
            if (ch != '\r') b.write(ch);
            if (b.size() > 16384) throw new IOException("linha longa");
        }
        if (ch == -1 && b.size() == 0) return null;
        return new String(b.toByteArray(), StandardCharsets.UTF_8);
    }

    private static Request read(InputStream in) throws IOException {
        String first = readLine(in);
        if (first == null || first.isEmpty()) return null;
        String[] parts = first.split(" ");
        if (parts.length < 2) return null;
        Request r = new Request();
        r.method = parts[0].toUpperCase(Locale.ROOT);
        String target = parts[1];
        int q = target.indexOf('?');
        r.path = urlDecode(q >= 0 ? target.substring(0, q) : target);
        if (q >= 0) {
            for (String kv : target.substring(q + 1).split("&")) {
                if (kv.isEmpty()) continue;
                int e = kv.indexOf('=');
                if (e < 0) r.query.put(urlDecode(kv), "");
                else r.query.put(urlDecode(kv.substring(0, e)), urlDecode(kv.substring(e + 1)));
            }
        }
        String line;
        while ((line = readLine(in)) != null && !line.isEmpty()) {
            int i = line.indexOf(':');
            if (i > 0) r.headers.put(line.substring(0, i).trim().toLowerCase(Locale.ROOT), line.substring(i + 1).trim());
        }
        String cl = r.headers.get("content-length");
        if (cl != null) {
            int len = Integer.parseInt(cl.trim());
            if (len < 0 || len > MAX_UPLOAD) throw new IOException("muito grande");
            byte[] body = new byte[len];
            int off = 0;
            while (off < len) {
                int n = in.read(body, off, len - off);
                if (n < 0) throw new IOException("corpo incompleto");
                off += n;
            }
            r.body = body;
        }
        return r;
    }

    private static String urlDecode(String s) {
        try { return URLDecoder.decode(s, "UTF-8"); } catch (Exception e) { return s; }
    }

    private static void send(OutputStream out, int code, String type, byte[] body) throws IOException {
        String status = code == 200 ? "OK" : code == 403 ? "Forbidden" : code == 404 ? "Not Found" : code == 400 ? "Bad Request" : "Error";
        String head = "HTTP/1.1 " + code + " " + status + "\r\n" +
                "Content-Type: " + type + "\r\n" +
                "Content-Length: " + body.length + "\r\n" +
                "Cache-Control: no-store\r\n" +
                "Connection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.UTF_8));
        out.write(body);
    }

    private static void text(OutputStream out, int code, String type, String body) throws IOException {
        send(out, code, type + "; charset=utf-8", body.getBytes(StandardCharsets.UTF_8));
    }

    private static void json(OutputStream out, String body) throws IOException {
        text(out, 200, "application/json", body);
    }

    // ------------------------------------------------------------------ rotas

    private void route(Request r, OutputStream out) throws IOException {
        if ("GET".equals(r.method) && ("/".equals(r.path) || "/index.html".equals(r.path))) {
            send(out, 200, "text/html; charset=utf-8", backend.asset("phone.html"));
            return;
        }
        if ("/favicon.ico".equals(r.path)) { send(out, 404, "text/plain", new byte[0]); return; }
        // Arquivos de apoio do editor (mapa e lista de lugares): públicos, não têm dados da igreja
        if ("GET".equals(r.method) && ("/mapa.js".equals(r.path) || "/lugares.js".equals(r.path))) {
            send(out, 200, "application/javascript; charset=utf-8", backend.asset(r.path.substring(1)));
            return;
        }

        if (!backend.token().equals(r.query.get("k"))) {
            text(out, 403, "application/json", "{\"error\":\"codigo\"}");
            return;
        }

        if ("/api/settings".equals(r.path)) {
            if ("GET".equals(r.method)) {
                String s = backend.getSettings();
                json(out, s == null || s.isEmpty() ? "{}" : s);
            } else if ("POST".equals(r.method)) {
                String body = new String(r.body, StandardCharsets.UTF_8).trim();
                if (!body.startsWith("{")) { text(out, 400, "application/json", "{\"error\":\"json\"}"); return; }
                backend.setSettings(body);
                json(out, "{\"ok\":true}");
            } else text(out, 400, "application/json", "{}");
            return;
        }

        if ("/api/photos".equals(r.path) && "GET".equals(r.method)) {
            json(out, photoList());
            return;
        }

        if ("/api/photos".equals(r.path) && "POST".equals(r.method)) {
            File f = saveUpload(r, out, backend.photosDir());
            if (f == null) return;
            backend.onPhotosChanged();
            json(out, "{\"ok\":true,\"name\":\"" + jsonEsc(f.getName()) + "\"}");
            return;
        }

        if ("/api/photos/delete".equals(r.path) && "POST".equals(r.method)) {
            File f = imageIn(backend.photosDir(), r.query.get("name"));
            boolean ok = f != null && f.delete();
            if (ok) backend.onPhotosChanged();
            json(out, "{\"ok\":" + ok + "}");
            return;
        }

        if (r.path.startsWith("/photo/") && "GET".equals(r.method)) {
            serveImage(out, imageIn(backend.photosDir(), r.path.substring("/photo/".length())));
            return;
        }

        // Fotos dos missionários e imagens dos avisos
        if ("/api/media".equals(r.path) && "POST".equals(r.method)) {
            File f = saveUpload(r, out, backend.mediaDir());
            if (f == null) return;
            json(out, "{\"ok\":true,\"name\":\"" + jsonEsc(f.getName()) + "\"}");
            return;
        }

        if ("/api/media/delete".equals(r.path) && "POST".equals(r.method)) {
            File f = imageIn(backend.mediaDir(), r.query.get("name"));
            boolean ok = f != null && f.delete();
            json(out, "{\"ok\":" + ok + "}");
            return;
        }

        if (r.path.startsWith("/media/") && "GET".equals(r.method)) {
            serveImage(out, imageIn(backend.mediaDir(), r.path.substring("/media/".length())));
            return;
        }

        send(out, 404, "text/plain", new byte[0]);
    }

    // ------------------------------------------------------------------ fotos

    static boolean isImage(String n) {
        return n.toLowerCase(Locale.ROOT).matches(".*\\.(jpe?g|png|webp|gif)$");
    }

    private static File imageIn(File dir, String name) {
        if (name == null || name.isEmpty() || name.contains("/") || name.contains("\\") || name.startsWith(".")) return null;
        return isImage(name) ? new File(dir, name) : null;
    }

    private File saveUpload(Request r, OutputStream out, File dir) throws IOException {
        if (r.body.length == 0) { text(out, 400, "application/json", "{\"error\":\"vazio\"}"); return null; }
        String name = safeName(r.query.get("name"));
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("sem pasta");
        File f = new File(dir, System.currentTimeMillis() + "_" + name);
        FileOutputStream fo = new FileOutputStream(f);
        try { fo.write(r.body); } finally { fo.close(); }
        return f;
    }

    private static void serveImage(OutputStream out, File f) throws IOException {
        if (f == null || !f.isFile()) { send(out, 404, "text/plain", new byte[0]); return; }
        send(out, 200, mime(f.getName()), readAll(f));
    }

    static String safeName(String n) {
        if (n == null) n = "";
        n = n.replaceAll("[^A-Za-z0-9._-]", "_");
        if (n.length() > 60) n = n.substring(n.length() - 60);
        if (!isImage(n)) n = (n.isEmpty() ? "foto" : n) + ".jpg";
        while (n.startsWith(".")) n = n.substring(1);
        return n;
    }

    private String photoList() {
        File[] fs = backend.photosDir().listFiles();
        StringBuilder b = new StringBuilder("[");
        if (fs != null) {
            Arrays.sort(fs, (a, c) -> Long.compare(c.lastModified(), a.lastModified()));
            boolean first = true;
            for (File f : fs) {
                if (!f.isFile() || !isImage(f.getName())) continue;
                if (!first) b.append(',');
                first = false;
                b.append("{\"name\":\"").append(jsonEsc(f.getName())).append("\",\"size\":").append(f.length()).append('}');
            }
        }
        return b.append(']').toString();
    }

    static String jsonEsc(String s) {
        StringBuilder b = new StringBuilder();
        for (char ch : s.toCharArray()) {
            if (ch == '"' || ch == '\\') b.append('\\').append(ch);
            else if (ch < 0x20) b.append(String.format("\\u%04x", (int) ch));
            else b.append(ch);
        }
        return b.toString();
    }

    private static String mime(String n) {
        n = n.toLowerCase(Locale.ROOT);
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".webp")) return "image/webp";
        if (n.endsWith(".gif")) return "image/gif";
        return "image/jpeg";
    }

    private static byte[] readAll(File f) throws IOException {
        FileInputStream in = new FileInputStream(f);
        try {
            ByteArrayOutputStream b = new ByteArrayOutputStream((int) Math.max(16, f.length()));
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
            return b.toByteArray();
        } finally { in.close(); }
    }
}
