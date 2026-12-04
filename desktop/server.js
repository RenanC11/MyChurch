// Servidor que roda dentro do programa, igual ao do app da TV (PhoneServer.java).
// O celular (no mesmo Wi-Fi) abre a página de configuração e envia fotos por aqui.
// Todas as chamadas exigem o código de acesso (parâmetro k) que vai dentro do QR code.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");

const MAX_UPLOAD = 30 * 1024 * 1024;
const IMG = /\.(jpe?g|png|webp|gif)$/i;

function isImage(n){ return IMG.test(n || ""); }
function safeName(n){
  n = String(n || "").replace(/[^A-Za-z0-9._-]/g, "_");
  if (n.length > 60) n = n.slice(n.length - 60);
  if (!isImage(n)) n = (n || "foto") + ".jpg";
  return n.replace(/^\.+/, "");
}
function imageIn(dir, name){
  if (!name || /[\/\\]/.test(name) || name.startsWith(".") || !isImage(name)) return null;
  return path.join(dir, name);
}
function mime(n){
  n = n.toLowerCase();
  return n.endsWith(".png") ? "image/png" : n.endsWith(".webp") ? "image/webp" : n.endsWith(".gif") ? "image/gif" : "image/jpeg";
}

/**
 * backend: { asset(name) -> Buffer, token() -> string, getSettings() -> string, setSettings(json),
 *            photosDir() -> string, mediaDir() -> string, onPhotosChanged() }
 */
function createServer(backend){
  function send(res, code, type, body){
    res.writeHead(code, { "Content-Type": type, "Content-Length": body.length, "Cache-Control": "no-store", "Connection": "close" });
    res.end(body);
  }
  function json(res, obj, code){ send(res, code || 200, "application/json; charset=utf-8", Buffer.from(typeof obj === "string" ? obj : JSON.stringify(obj))); }
  function notFound(res){ send(res, 404, "text/plain", Buffer.alloc(0)); }

  function readBody(req){
    return new Promise((resolve, reject) => {
      const parts = []; let size = 0;
      req.on("data", c => { size += c.length; if (size > MAX_UPLOAD){ reject(new Error("muito grande")); req.destroy(); } else parts.push(c); });
      req.on("end", () => resolve(Buffer.concat(parts)));
      req.on("error", reject);
    });
  }
  function listImages(dir){
    let fsn = [];
    try { fsn = fs.readdirSync(dir); } catch (e) { return []; }
    return fsn.filter(isImage).map(n => { const st = fs.statSync(path.join(dir, n)); return { name: n, size: st.size, t: st.mtimeMs }; })
      .sort((a, b) => b.t - a.t).map(x => ({ name: x.name, size: x.size }));
  }
  function saveUpload(dir, q, body){
    fs.mkdirSync(dir, { recursive: true });
    const name = Date.now() + "_" + safeName(q.get("name"));
    fs.writeFileSync(path.join(dir, name), body);
    return name;
  }
  function serveImage(res, f){
    if (!f || !fs.existsSync(f)) return notFound(res);
    send(res, 200, mime(f), fs.readFileSync(f));
  }

  async function route(req, res){
    const u = new URL(req.url, "http://x"), p = decodeURIComponent(u.pathname), q = u.searchParams, m = req.method;
    if (m === "GET" && (p === "/" || p === "/index.html")) return send(res, 200, "text/html; charset=utf-8", backend.asset("phone.html"));
    if (p === "/favicon.ico") return notFound(res);
    /* arquivos de apoio do editor (mapa e lista de lugares): públicos, não têm dados da igreja */
    if (m === "GET" && /^\/(mapa|lugares)\.js$/.test(p)) return send(res, 200, "application/javascript; charset=utf-8", backend.asset(p.slice(1)));
    if (backend.token() !== q.get("k")) return json(res, { error: "codigo" }, 403);

    if (p === "/api/settings"){
      if (m === "GET"){ const s = backend.getSettings(); return json(res, s && s.trim() ? s : "{}"); }
      if (m === "POST"){
        const body = (await readBody(req)).toString("utf8").trim();
        if (!body.startsWith("{")) return json(res, { error: "json" }, 400);
        backend.setSettings(body); return json(res, { ok: true });
      }
      return json(res, {}, 400);
    }
    if (p === "/api/photos" && m === "GET") return json(res, listImages(backend.photosDir()));
    if (p === "/api/photos" && m === "POST"){
      const body = await readBody(req); if (!body.length) return json(res, { error: "vazio" }, 400);
      const name = saveUpload(backend.photosDir(), q, body); backend.onPhotosChanged();
      return json(res, { ok: true, name });
    }
    if (p === "/api/photos/delete" && m === "POST"){
      const f = imageIn(backend.photosDir(), q.get("name")); let ok = false;
      try { if (f){ fs.unlinkSync(f); ok = true; } } catch (e) {}
      if (ok) backend.onPhotosChanged();
      return json(res, { ok });
    }
    if (p.startsWith("/photo/") && m === "GET") return serveImage(res, imageIn(backend.photosDir(), p.slice(7)));

    if (p === "/api/media" && m === "POST"){
      const body = await readBody(req); if (!body.length) return json(res, { error: "vazio" }, 400);
      return json(res, { ok: true, name: saveUpload(backend.mediaDir(), q, body) });
    }
    if (p === "/api/media/delete" && m === "POST"){
      const f = imageIn(backend.mediaDir(), q.get("name")); let ok = false;
      try { if (f){ fs.unlinkSync(f); ok = true; } } catch (e) {}
      return json(res, { ok });
    }
    if (p.startsWith("/media/") && m === "GET") return serveImage(res, imageIn(backend.mediaDir(), p.slice(7)));
    return notFound(res);
  }

  return http.createServer((req, res) => {
    route(req, res).catch(() => { try { send(res, 500, "text/plain", Buffer.alloc(0)); } catch (e) {} });
  });
}

/** Tenta a porta 8765; se estiver ocupada, as próximas.
 *  host "127.0.0.1": só este computador (o painel). Não aciona o Firewall do Windows.
 *  host "0.0.0.0": também os celulares no mesmo Wi-Fi (o Windows pede permissão uma vez). */
function listen(server, port, tries, host){
  return new Promise((resolve, reject) => {
    function attempt(p, left){
      server.removeAllListeners("error");
      server.once("error", err => { if (err.code === "EADDRINUSE" && left > 0) attempt(p + 1, left - 1); else reject(err); });
      server.listen(p, host || "127.0.0.1", () => resolve(p));
    }
    attempt(port, tries || 10);
  });
}

module.exports = { createServer, listen, isImage };
