/* MyChurch no navegador (sem o app da TV ou do computador).
 * Guarda configurações, fotos dos missionários, cartazes e fotos no próprio navegador
 * (localStorage + IndexedDB) e imita a API do servidor do app, para que a página de
 * edição (phone.html) funcione igual. A tela (index.html) e o editor, abertos no mesmo
 * navegador, conversam entre si: o que muda no editor aparece na tela na hora.
 * Dentro dos apps (TV e computador) este arquivo não faz nada. */
(function(){
  "use strict";
  var ON = !window.PainelAndroid && /^https?:$/.test(location.protocol) && !/[?&]k=/.test(location.search);
  var KEY = "igreja.settings", DB = "mychurch", STORES = ["midia", "fotos"];
  var urls = { midia: {}, fotos: {} }, sizes = { fotos: {} }, chan = null;
  try { chan = new BroadcastChannel("mychurch"); } catch (e) {}

  function open(){
    return new Promise(function(res, rej){
      var r = indexedDB.open(DB, 1);
      r.onupgradeneeded = function(){ STORES.forEach(function(s){ if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); }); };
      r.onsuccess = function(){ res(r.result); };
      r.onerror = function(){ rej(r.error); };
    });
  }
  function tx(store, mode, fn){
    return open().then(function(db){
      return new Promise(function(res, rej){
        var t = db.transaction(store, mode), s = t.objectStore(store), out = fn(s);
        t.oncomplete = function(){ res(out && out.result !== undefined ? out.result : out); };
        t.onerror = function(){ rej(t.error); };
      });
    });
  }
  function loadAll(store){
    return open().then(function(db){
      return new Promise(function(res){
        var map = {}, t = db.transaction(store, "readonly"), c = t.objectStore(store).openCursor();
        c.onsuccess = function(){ var cur = c.result; if (cur){ map[cur.key] = cur.value; cur.continue(); } else res(map); };
        c.onerror = function(){ res(map); };
      });
    });
  }
  function refresh(){
    if (!ON) return Promise.resolve();
    return Promise.all(STORES.map(function(st){
      return loadAll(st).then(function(map){
        Object.keys(urls[st]).forEach(function(n){ if (!map[n]){ URL.revokeObjectURL(urls[st][n]); delete urls[st][n]; } });
        Object.keys(map).forEach(function(n){ if (!urls[st][n]) urls[st][n] = URL.createObjectURL(map[n]); if (st === "fotos") sizes.fotos[n] = map[n].size; });
      });
    })).catch(function(){});
  }
  function safeName(n){
    n = String(n || "").replace(/[^A-Za-z0-9._-]/g, "_");
    if (n.length > 60) n = n.slice(n.length - 60);
    if (!/\.(jpe?g|png|webp|gif)$/i.test(n)) n = (n || "foto") + ".jpg";
    return n.replace(/^\.+/, "");
  }
  function put(store, name, blob){
    var key = Date.now() + "_" + safeName(name);
    return tx(store, "readwrite", function(s){ s.put(blob, key); }).then(function(){ urls[store][key] = URL.createObjectURL(blob); if (store === "fotos") sizes.fotos[key] = blob.size; return key; });
  }
  function del(store, name){
    return tx(store, "readwrite", function(s){ s.delete(name); }).then(function(){ if (urls[store][name]){ URL.revokeObjectURL(urls[store][name]); delete urls[store][name]; } return true; });
  }
  function avisar(t){ if (chan) try { chan.postMessage({ t: t }); } catch (e) {} }

  /* Mesmas rotas do servidor do app */
  function api(method, path, body){
    var u = new URL(path, location.href), p = u.pathname, q = u.searchParams;
    if (p === "/api/settings"){
      if (method === "GET"){ var s = localStorage.getItem(KEY); try { return Promise.resolve(s ? JSON.parse(s) : {}); } catch (e) { return Promise.resolve({}); } }
      localStorage.setItem(KEY, typeof body === "string" ? body : JSON.stringify(body)); avisar("settings");
      return Promise.resolve({ ok: true });
    }
    if (p === "/api/photos" && method === "GET")
      return Promise.resolve(Object.keys(urls.fotos).sort().reverse().map(function(n){ return { name: n, size: sizes.fotos[n] || 0 }; }));
    if (p === "/api/photos") return put("fotos", q.get("name"), body).then(function(n){ avisar("fotos"); return { ok: true, name: n }; });
    if (p === "/api/photos/delete") return del("fotos", q.get("name")).then(function(){ avisar("fotos"); return { ok: true }; });
    if (p === "/api/media") return put("midia", q.get("name"), body).then(function(n){ avisar("midia"); return { ok: true, name: n }; });
    if (p === "/api/media/delete") return del("midia", q.get("name")).then(function(){ return { ok: true }; });
    return Promise.reject(new Error("rota"));
  }

  window.MCLocal = {
    on: ON,
    ready: ON ? refresh() : Promise.resolve(),
    refresh: refresh,
    api: api,
    mediaUrl: function(n){ return urls.midia[n] || ""; },
    photoUrl: function(n){ return urls.fotos[n] || ""; },
    photoUrls: function(){ return Object.keys(urls.fotos).sort().map(function(n){ return urls.fotos[n]; }); },
    /* a tela escuta: fn("settings" | "fotos" | "midia") */
    listen: function(fn){
      if (chan) chan.onmessage = function(e){ if (e && e.data && e.data.t) fn(e.data.t); };
      else window.addEventListener("storage", function(e){ if (e.key === KEY) fn("settings"); });
    }
  };
})();
