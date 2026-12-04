// MyChurch para computador.
// Usa as mesmas telas do app da TV (pasta web, copiada de app/src/main/assets) e oferece a elas
// a mesma "ponte" (window.PainelAndroid) que o app Android oferece.
"use strict";
const { app, BrowserWindow, ipcMain, screen, powerSaveBlocker, powerMonitor, Menu, net, shell } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { createServer, listen, isImage } = require("./server");

const PKG = require("./package.json");
const REPO = PKG.mychurchRepo || "RenanC11/MyChurch";
const WEB = path.join(__dirname, "web");

if (!app.requestSingleInstanceLock()){ app.quit(); return; }

let win = null, port = 8765, updateFile = null, downloading = false;
const DATA = () => app.getPath("userData");
const dir = name => { const d = path.join(DATA(), name); fs.mkdirSync(d, { recursive: true }); return d; };
const PREFS = () => path.join(DATA(), "prefs.json");

/* ---------- preferências do programa (código do QR, configurações, monitor) ---------- */
function readPrefs(){ try { return JSON.parse(fs.readFileSync(PREFS(), "utf8")); } catch (e) { return {}; } }
function writePrefs(p){ try { fs.writeFileSync(PREFS(), JSON.stringify(p)); } catch (e) {} }
function pref(k, v){ const p = readPrefs(); if (v === undefined) return p[k]; p[k] = v; writePrefs(p); return v; }
function token(){
  let t = pref("token");
  if (!t){
    const abc = "abcdefghjkmnpqrstuvwxyz23456789";
    t = Array.from(crypto.randomBytes(10), b => abc[b % abc.length]).join("");
    pref("token", t);
  }
  return t;
}
function js(code){ if (win && !win.isDestroyed()) win.webContents.executeJavaScript(code).catch(() => {}); }

/* ---------- endereço na rede (para o QR code) ---------- */
function localIp(){
  const all = os.networkInterfaces(), cand = [];
  for (const name of Object.keys(all)){
    if (/virtual|vmware|vbox|hyper-v|vethernet|docker|wsl|loopback|bluetooth|tailscale|zerotier/i.test(name)) continue;
    for (const a of all[name] || []){
      if (a.internal || (a.family !== "IPv4" && a.family !== 4)) continue;
      const priv = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      const score = (priv ? 2 : 0) + (/wi-?fi|wlan|wireless|ethernet|^eth|^en/i.test(name) ? 1 : 0);
      cand.push({ ip: a.address, score });
    }
  }
  cand.sort((a, b) => b.score - a.score);
  return cand.length ? cand[0].ip : null;
}

/* ---------- monitores: abre no segundo monitor (projetor/TV) se houver ---------- */
function pickDisplay(){
  const all = screen.getAllDisplays(), saved = pref("display");
  const found = all.find(d => String(d.id) === String(saved));
  if (found) return found;
  const prim = screen.getPrimaryDisplay();
  return all.find(d => d.id !== prim.id) || prim;
}
function placeOn(d){
  if (!win) return;
  const wasFull = win.isFullScreen();
  if (wasFull) win.setFullScreen(false);
  win.setBounds(d.bounds);
  setTimeout(() => { if (win) win.setFullScreen(true); }, wasFull ? 350 : 50);
}
function nextDisplay(){
  const all = screen.getAllDisplays(); if (all.length < 2 || !win) return false;
  const cur = screen.getDisplayMatching(win.getBounds()), i = all.findIndex(d => d.id === cur.id), nx = all[(i + 1) % all.length];
  pref("display", nx.id); placeOn(nx); return true;
}

/* ---------- janela ---------- */
function createWindow(){
  const d = pickDisplay();
  win = new BrowserWindow({
    x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
    backgroundColor: "#0a0e13", show: false, autoHideMenuBar: true, title: "MyChurch",
    icon: path.join(__dirname, "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true, nodeIntegration: false, sandbox: false,
      webSecurity: false,            /* igual ao app da TV: as telas buscam tempo, Drive e atualizações direto */
      backgroundThrottling: false
    }
  });
  Menu.setApplicationMenu(null);
  win.once("ready-to-show", () => { win.show(); win.setFullScreen(true); });
  win.loadFile(path.join(WEB, "index.html"));

  /* links externos abrem no navegador, nunca dentro do programa */
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("file:")) e.preventDefault(); });

  /* atalhos: F11 tela cheia · F9 outro monitor · Ctrl+Q sair */
  win.webContents.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown") return;
    if (input.key === "F11"){ win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
    else if (input.key === "F9"){ nextDisplay(); e.preventDefault(); }
    else if ((input.control || input.meta) && input.key.toLowerCase() === "q"){ app.quit(); e.preventDefault(); }
  });
  win.on("closed", () => { win = null; });
}

/* ---------- ponte com as telas (mesmos nomes do app Android) ---------- */
function versionCode(){ const m = String(app.getVersion()).match(/(\d+)\s*$/); return m ? +m[1] : 0; }
const bridge = {
  listPhotos(){
    const d = dir("photos");
    return JSON.stringify(fs.readdirSync(d).filter(isImage).sort().map(n => require("url").pathToFileURL(path.join(d, n)).href));
  },
  mediaBase(){ return require("url").pathToFileURL(dir("midia")).href + "/"; },
  serverInfo(){ const ip = localIp(); return ip ? JSON.stringify({ url: "http://" + ip + ":" + port + "/?k=" + token(), ip, port }) : "{}"; },
  saveSettings(json){ if (json && String(json).startsWith("{")) pref("settings", String(json)); },
  version(){ return app.getVersion(); },
  versionCode(){ return versionCode(); },
  device(){ return os.hostname(); },
  updateRepo(){ return REPO; },
  updateAsset(){ return process.platform === "win32" ? "\\.exe$" : "\\.(AppImage|dmg)$"; },
  installUpdate(url){ if (url && /^https:\/\//.test(url)) downloadUpdate(url); },
  retryInstall(){ if (updateFile && fs.existsSync(updateFile)){ runInstaller(); return true; } return false; },
  isDesktop(){ return true; },
  autoStart(){ try { return app.getLoginItemSettings().openAtLogin; } catch (e) { return false; } },
  setAutoStart(on){ try { app.setLoginItemSettings({ openAtLogin: !!on }); } catch (e) {} return bridge.autoStart(); },
  displays(){ return screen.getAllDisplays().length; },
  nextDisplay(){ return nextDisplay(); },
  quit(){ setTimeout(() => app.quit(), 100); return true; }
};
for (const name of Object.keys(bridge)){
  ipcMain.on("mc:" + name, (e, ...args) => { try { e.returnValue = bridge[name](...args); } catch (err) { e.returnValue = null; } });
}

/* ---------- atualização: baixa o instalador novo do GitHub e instala sozinho ---------- */
function downloadUpdate(url){
  if (downloading) return;
  if (process.platform !== "win32"){ js("window.painelUpdateError && window.painelUpdateError('atualização automática só no Windows')"); return; }
  downloading = true;
  const dest = path.join(app.getPath("temp"), "MyChurch-Setup-atualizacao.exe"), tmp = dest + ".part";
  const req = net.request({ url, redirect: "follow" });
  req.setHeader("User-Agent", "MyChurch");
  req.on("response", res => {
    if (res.statusCode !== 200){ downloading = false; js("window.painelUpdateError && window.painelUpdateError('o servidor respondeu " + res.statusCode + "')"); return; }
    const total = +res.headers["content-length"] || 0, out = fs.createWriteStream(tmp); let done = 0, last = -1;
    res.on("data", c => {
      out.write(c); done += c.length;
      if (total){ const p = Math.floor(done * 100 / total); if (p !== last){ last = p; js("window.painelUpdateProgress && window.painelUpdateProgress(" + p + ")"); } }
    });
    res.on("end", () => out.end(() => {
      downloading = false;
      if (done < 1000000){ js("window.painelUpdateError && window.painelUpdateError('arquivo baixado incompleto')"); return; }
      try { fs.renameSync(tmp, dest); } catch (e) { fs.copyFileSync(tmp, dest); }
      updateFile = dest; runInstaller();
    }));
    res.on("error", () => { downloading = false; js("window.painelUpdateError && window.painelUpdateError('download interrompido')"); });
  });
  req.on("error", err => { downloading = false; js("window.painelUpdateError && window.painelUpdateError(" + JSON.stringify(String(err.message || err)) + ")"); });
  req.end();
}
function runInstaller(){
  js("window.painelUpdateReady && window.painelUpdateReady()");
  /* /S = instala sem perguntas; --force-run = abre o MyChurch de novo ao terminar */
  setTimeout(() => {
    try { spawn(updateFile, ["/S", "--force-run"], { detached: true, stdio: "ignore" }).unref(); app.quit(); }
    catch (e) { js("window.painelUpdateError && window.painelUpdateError('não consegui abrir o instalador')"); }
  }, 1500);
}

/* ---------- início ---------- */
app.on("second-instance", () => { if (win){ if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(async () => {
  powerSaveBlocker.start("prevent-display-sleep");
  const server = createServer({
    asset: n => fs.readFileSync(path.join(WEB, n)),
    token,
    getSettings: () => pref("settings") || "{}",
    setSettings: j => { pref("settings", j); js("window.painelRemote && window.painelRemote(" + JSON.stringify(j) + ")"); },
    photosDir: () => dir("photos"),
    mediaDir: () => dir("midia"),
    onPhotosChanged: () => js("window.painelPhotosChanged && window.painelPhotosChanged()")
  });
  try { port = await listen(server, 8765, 10); } catch (e) { port = 0; }
  createWindow();
  powerMonitor.on("resume", () => js("window.painelResume && window.painelResume()"));
});
app.on("window-all-closed", () => app.quit());
