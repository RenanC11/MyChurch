// MyChurch para computador.
// Duas janelas:
//  - Painel de controle: escolhe o monitor da exibição e traz o editor (o mesmo do celular).
//  - Exibição: as mesmas telas do app da TV (pasta telas, copiada de app/src/main/assets), em tela cheia
//    no monitor escolhido. Recebe a mesma "ponte" (window.PainelAndroid) que o app Android oferece.
"use strict";
const { app, BrowserWindow, ipcMain, screen, powerSaveBlocker, powerMonitor, Menu, net, shell } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { pathToFileURL } = require("url");
const { spawn } = require("child_process");
const { createServer, listen, isImage } = require("./server");

const PKG = require("./package.json");
const REPO = PKG.mychurchRepo || "RenanC11/MyChurch";
const WEB = path.join(__dirname, "telas");

if (!app.requestSingleInstanceLock()){ app.quit(); return; }

let panel = null, show = null, server = null, port = 8765, updateFile = null, downloading = false, awake = null, quitting = false;
const DATA = () => app.getPath("userData");
const dir = name => { const d = path.join(DATA(), name); fs.mkdirSync(d, { recursive: true }); return d; };
const PREFS = () => path.join(DATA(), "prefs.json");

/* ---------- preferências do programa ---------- */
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
function js(code){ if (show && !show.isDestroyed()) show.webContents.executeJavaScript(code).catch(() => {}); }

/* ---------- endereço na rede (para o QR code) ---------- */
function localIp(){
  const all = os.networkInterfaces(), cand = [];
  for (const name of Object.keys(all)){
    if (/virtual|vmware|vbox|hyper-v|vethernet|docker|wsl|loopback|bluetooth|tailscale|zerotier/i.test(name)) continue;
    for (const a of all[name] || []){
      if (a.internal || (a.family !== "IPv4" && a.family !== 4)) continue;
      const priv = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      cand.push({ ip: a.address, score: (priv ? 2 : 0) + (/wi-?fi|wlan|wireless|ethernet|^eth|^en/i.test(name) ? 1 : 0) });
    }
  }
  cand.sort((a, b) => b.score - a.score);
  return cand.length ? cand[0].ip : null;
}
/* edição pelo celular: só liga quando a pessoa pede (evita o aviso do Firewall ao abrir o programa) */
const phoneOn = () => pref("phoneOn") === true;
const phoneUrl = () => { if (!phoneOn()) return null; const ip = localIp(); return ip ? "http://" + ip + ":" + port + "/?k=" + token() : null; };
async function startServer(){
  const host = phoneOn() ? "0.0.0.0" : "127.0.0.1";
  if (server.listening) await new Promise(r => server.close(() => r()));
  try { port = await listen(server, port || 8765, 10, host); }
  catch (e) { if (host !== "127.0.0.1"){ pref("phoneOn", false); port = await listen(server, port || 8765, 10, "127.0.0.1").catch(() => 0); } else port = 0; }
}

/* ---------- monitores ---------- */
function displaysInfo(){
  const prim = screen.getPrimaryDisplay(), cur = currentTarget();
  return screen.getAllDisplays().map((d, i) => ({
    id: String(d.id), n: i + 1, label: d.label || "", primary: d.id === prim.id,
    w: Math.round(d.size.width * d.scaleFactor), h: Math.round(d.size.height * d.scaleFactor),
    x: d.bounds.x, y: d.bounds.y, bw: d.bounds.width, bh: d.bounds.height,
    hasPanel: !!(panel && !panel.isDestroyed() && screen.getDisplayMatching(panel.getBounds()).id === d.id),
    current: cur === String(d.id)
  }));
}
/* onde a exibição está: id do monitor, "janela" ou null (parada) */
function currentTarget(){
  if (!show || show.isDestroyed() || !show.isVisible()) return null;
  if (!show.isFullScreen() && pref("target") === "janela") return "janela";
  return String(screen.getDisplayMatching(show.getBounds()).id);
}
function state(){
  const auto = pref("autoShow"), many = screen.getAllDisplays().length > 1;
  return { displays: displaysInfo(), target: currentTarget(), saved: pref("target") || null, autoShow: auto === true || (auto !== false && many), autoStart: autoStart(), phone: phoneUrl(), phoneOn: phoneOn(), version: app.getVersion(), update: UPD };
}
function sendState(){ if (panel && !panel.isDestroyed()) panel.webContents.send("mc:state", state()); }
function findDisplay(id){ return screen.getAllDisplays().find(d => String(d.id) === String(id)); }
/* monitor padrão: o salvo; senão um que não tenha o painel; senão o principal */
function defaultTarget(){
  const saved = pref("target");
  if (saved === "janela" || findDisplay(saved)) return saved;
  const all = screen.getAllDisplays(), prim = screen.getPrimaryDisplay();
  return String((all.find(d => d.id !== prim.id) || prim).id);
}

/* ---------- janela de exibição ---------- */
function createShow(){
  show = new BrowserWindow({
    show: false, backgroundColor: "#0a0e13", autoHideMenuBar: true, title: "MyChurch · Exibição",
    icon: path.join(__dirname, "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: false,
      webSecurity: false,            /* igual ao app da TV: as telas buscam tempo, Drive e atualizações direto */
      backgroundThrottling: false
    }
  });
  show.loadFile(path.join(WEB, "index.html"));
  show.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: "deny" }; });
  show.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("file:")) e.preventDefault(); });
  show.webContents.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown") return;
    if (input.key === "F11"){ show.setFullScreen(!show.isFullScreen()); e.preventDefault(); }
    else if (input.key === "F9"){ nextDisplay(); e.preventDefault(); }
    else if (input.key === "F10"){ focusPanel(); e.preventDefault(); }
    else if ((input.control || input.meta) && input.key.toLowerCase() === "q"){ app.quit(); e.preventDefault(); }
    else if (input.key === "Escape"){
      /* Esc fecha o que estiver aberto na tela; se não houver nada e a exibição estiver no mesmo monitor do painel, volta para o painel */
      show.webContents.executeJavaScript("(window.painelBack && window.painelBack()) ? 1 : 0").then(v => {
        if (!v && samePanelMonitor()) stopShow();
      }).catch(() => {});
    }
  });
  show.on("close", e => { if (!quitting){ e.preventDefault(); stopShow(); } });
  show.on("closed", () => { show = null; });
  show.on("enter-full-screen", sendState); show.on("leave-full-screen", sendState); show.on("move", sendState);
}
function samePanelMonitor(){
  if (!panel || panel.isDestroyed() || !show || show.isDestroyed()) return false;
  return screen.getDisplayMatching(panel.getBounds()).id === screen.getDisplayMatching(show.getBounds()).id;
}
function showOn(target){
  if (!show || show.isDestroyed()) createShow();
  pref("target", String(target));
  if (target === "janela"){
    const prim = screen.getPrimaryDisplay().workArea;
    if (show.isFullScreen()) show.setFullScreen(false);
    const w = Math.min(1280, prim.width - 80), h = Math.round(w * 9 / 16);
    show.setBounds({ x: prim.x + Math.round((prim.width - w) / 2), y: prim.y + Math.round((prim.height - h) / 2), width: w, height: h });
    show.show(); sendState(); return;
  }
  const d = findDisplay(target) || screen.getPrimaryDisplay();
  const go = () => { show.setBounds(d.bounds); show.show(); show.setFullScreen(true); setTimeout(sendState, 600); };
  if (show.isFullScreen()){ show.setFullScreen(false); setTimeout(go, 400); } else go();
  /* se a exibição foi para o monitor do painel, o painel continua acessível com F10 ou Esc */
}
function stopShow(){
  if (show && !show.isDestroyed()){ if (show.isFullScreen()) show.setFullScreen(false); show.hide(); }
  focusPanel(); sendState();
}
function nextDisplay(){
  const all = screen.getAllDisplays(); if (all.length < 2 || !show) return false;
  const cur = screen.getDisplayMatching(show.getBounds()), i = all.findIndex(d => d.id === cur.id);
  showOn(String(all[(i + 1) % all.length].id)); return true;
}

/* ---------- painel de controle ---------- */
function createPanel(){
  const prim = screen.getPrimaryDisplay().workArea;
  panel = new BrowserWindow({
    width: Math.min(1360, prim.width), height: Math.min(860, prim.height), x: prim.x + Math.max(0, Math.round((prim.width - Math.min(1360, prim.width)) / 2)),
    y: prim.y + Math.max(0, Math.round((prim.height - Math.min(860, prim.height)) / 2)),
    minWidth: 980, minHeight: 620, backgroundColor: "#0a0e13", title: "MyChurch · Painel de controle", autoHideMenuBar: true, show: false,
    icon: path.join(__dirname, "build", "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload-controle.js"), contextIsolation: true, nodeIntegration: false, sandbox: false, webSecurity: false }
  });
  panel.loadFile(path.join(__dirname, "controle.html"));
  panel.once("ready-to-show", () => { panel.show(); if (prim.width < 1400) panel.maximize(); });
  panel.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: "deny" }; });
  panel.webContents.on("before-input-event", (e, input) => {
    if (input.type === "keyDown" && (input.control || input.meta) && input.key.toLowerCase() === "q"){ app.quit(); e.preventDefault(); }
  });
  panel.on("move", sendState);
  panel.on("closed", () => { panel = null; app.quit(); });
}
function focusPanel(){
  if (!panel || panel.isDestroyed()) return;
  if (panel.isMinimized()) panel.restore();
  panel.show(); panel.focus();
}
/* "Abrir junto com o Windows": registrado com o nome MyChurch (o desinstalador apaga esse registro) */
const LOGIN = { name: "MyChurch" };
function autoStart(){ try { return app.getLoginItemSettings(LOGIN).openAtLogin; } catch (e) { return false; } }

/* ---------- identificar monitores: mostra um número grande em cada um ---------- */
function identify(){
  screen.getAllDisplays().forEach((d, i) => {
    const w = new BrowserWindow({ x: d.bounds.x + Math.round(d.bounds.width / 2) - 180, y: d.bounds.y + Math.round(d.bounds.height / 2) - 180, width: 360, height: 360,
      frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, focusable: false, resizable: false, show: false });
    const html = "<html><body style='margin:0;display:flex;align-items:center;justify-content:center;height:100vh;font:600 220px Segoe UI,Roboto,sans-serif;color:#fff;" +
      "background:rgba(10,14,19,.88);border:6px solid #f5b544;border-radius:40px;box-sizing:border-box'>" + (i + 1) + "</body></html>";
    w.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    w.once("ready-to-show", () => w.showInactive());
    setTimeout(() => { if (!w.isDestroyed()) w.close(); }, 2600);
  });
}

/* ---------- ponte com a tela de exibição (mesmos nomes do app Android) ---------- */
/* 1.0.5 -> 10005 (o mesmo cálculo do app da TV) */
function versionCode(){ const p = String(app.getVersion()).split(".").map(n => parseInt(n, 10) || 0).concat([0, 0, 0]); return p[0] * 10000 + p[1] * 100 + p[2]; }
const bridge = {
  listPhotos(){ const d = dir("photos"); return JSON.stringify(fs.readdirSync(d).filter(isImage).sort().map(n => pathToFileURL(path.join(d, n)).href)); },
  mediaBase(){ return pathToFileURL(dir("midia")).href + "/"; },
  serverInfo(){ const u = phoneUrl(); return u ? JSON.stringify({ url: u, ip: localIp(), port }) : "{}"; },
  saveSettings(json){ if (json && String(json).startsWith("{")) pref("settings", String(json)); },
  version(){ return app.getVersion(); },
  versionCode(){ return versionCode(); },
  device(){ return os.hostname(); },
  updateRepo(){ return REPO; },
  updateAsset(){ return process.platform === "win32" ? "\\.exe$" : "\\.(AppImage|dmg)$"; },
  installUpdate(url){ if (url && /^https:\/\//.test(url)) downloadUpdate(url); },
  /* no computador quem cuida das atualizações é o painel de controle */
  updatesInPanel(){ return true; },
  retryInstall(){ if (updateFile && fs.existsSync(updateFile)){ runInstaller(); return true; } return false; },
  isDesktop(){ return true; },
  autoStart(){ return autoStart(); },
  setAutoStart(on){ try { app.setLoginItemSettings(Object.assign({ openAtLogin: !!on }, LOGIN)); } catch (e) {} sendState(); return autoStart(); },
  displays(){ return screen.getAllDisplays().length; },
  nextDisplay(){ return nextDisplay(); },
  openPanel(){ focusPanel(); return true; },
  /* contagem regressiva: ao chegar a zero esconde a exibição; ao iniciar, mostra se estiver parada */
  closeShow(){ setTimeout(stopShow, 50); return true; },
  showMe(){ if (!show || show.isDestroyed() || !show.isVisible()) setTimeout(() => showOn(defaultTarget()), 50); return true; },
  quit(){ setTimeout(() => app.quit(), 100); return true; }
};
for (const name of Object.keys(bridge)){
  ipcMain.on("mc:" + name, (e, ...args) => { try { e.returnValue = bridge[name](...args); } catch (err) { e.returnValue = null; } });
}

/* ---------- comandos do painel de controle ---------- */
const control = {
  state: () => state(),
  showOn: target => { showOn(target); return true; },
  stop: () => { stopShow(); return true; },
  identify: () => { identify(); return true; },
  setAutoShow: on => { pref("autoShow", !!on); sendState(); return true; },
  setAutoStart: on => { bridge.setAutoStart(on); return true; },
  editorUrl: () => "http://127.0.0.1:" + port + "/?k=" + token() + "&embed=1",
  checkUpdate: () => checkUpdate(true),
  installUpdate: () => { if (UPD.url) downloadUpdate(UPD.url); return true; },
  setPhone: async on => {
    pref("phoneOn", !!on); const old = port; await startServer(); sendState();
    if (port !== old && panel && !panel.isDestroyed()) panel.webContents.send("mc:editor", control.editorUrl());
    return phoneOn();
  },
  openSettingsOnShow: () => { if (show && show.isVisible()){ show.focus(); js("window.painelMenu && window.painelMenu()"); } return true; },
  quit: () => { setTimeout(() => app.quit(), 100); return true; }
};
for (const name of Object.keys(control)){
  ipcMain.handle("ctl:" + name, (e, ...args) => control[name](...args));
}

/* ---------- atualizações (pelo painel de controle) ---------- */
/* estado mostrado no painel: idle | checking | none | available | downloading | installing | error */
let UPD = { state: "idle", version: null, url: null, progress: 0, msg: "" };
function setUpd(o){ Object.assign(UPD, o); sendState(); }
function codeOf(v){ const m = String(v || "").match(/(\d+)\.(\d+)\.(\d+)/); return m ? +m[1] * 10000 + +m[2] * 100 + +m[3] : 0; }
async function checkUpdate(manual){
  if (UPD.state === "downloading" || UPD.state === "installing") return UPD;
  setUpd({ state: "checking", msg: "" });
  try {
    const r = await net.fetch("https://api.github.com/repos/" + REPO + "/releases/latest", { headers: { "User-Agent": "MyChurch", "Accept": "application/vnd.github+json" } });
    if (!r.ok) throw new Error("GitHub respondeu " + r.status);
    const rel = await r.json(), tag = String(rel.tag_name || "");
    const asset = (rel.assets || []).find(a => new RegExp(bridge.updateAsset(), "i").test(a.name));
    if (codeOf(tag) > versionCode() && asset) setUpd({ state: "available", version: tag.replace(/^v/i, ""), url: asset.browser_download_url });
    else setUpd({ state: "none", version: null, url: null });
  } catch (e) {
    setUpd({ state: manual ? "error" : "idle", msg: "Não consegui verificar agora. Confira a internet e tente de novo." });
  }
  return UPD;
}
function updErr(m){ downloading = false; setUpd({ state: "error", msg: "Não foi possível atualizar (" + m + "). Tente de novo em alguns minutos." }); }
/* baixa o instalador novo e instala sozinho */
function downloadUpdate(url){
  if (downloading) return;
  if (process.platform !== "win32"){ updErr("atualização automática só no Windows"); return; }
  downloading = true; setUpd({ state: "downloading", progress: 0, msg: "" });
  const dest = path.join(app.getPath("temp"), "MyChurch-Setup-atualizacao.exe"), tmp = dest + ".part";
  const req = net.request({ url, redirect: "follow" });
  req.setHeader("User-Agent", "MyChurch");
  req.on("response", res => {
    if (res.statusCode !== 200){ updErr("o servidor respondeu " + res.statusCode); return; }
    const total = +res.headers["content-length"] || 0, out = fs.createWriteStream(tmp); let done = 0, last = -1;
    res.on("data", c => {
      out.write(c); done += c.length;
      if (total){ const p = Math.floor(done * 100 / total); if (p !== last){ last = p; UPD.progress = p; if (p % 2 === 0) sendState(); } }
    });
    res.on("end", () => out.end(() => {
      downloading = false;
      if (done < 1000000){ updErr("arquivo baixado incompleto"); return; }
      try { fs.renameSync(tmp, dest); } catch (e) { fs.copyFileSync(tmp, dest); }
      updateFile = dest; runInstaller();
    }));
    res.on("error", () => updErr("download interrompido"));
  });
  req.on("error", err => updErr(String(err.message || err)));
  req.end();
}
function runInstaller(){
  setUpd({ state: "installing", progress: 100 });
  /* /S = instala sem perguntas; --force-run = abre o MyChurch de novo ao terminar */
  setTimeout(() => {
    try { spawn(updateFile, ["/S", "--force-run"], { detached: true, stdio: "ignore" }).unref(); app.quit(); }
    catch (e) { updErr("não consegui abrir o instalador"); }
  }, 1500);
}

/* ---------- início ---------- */
app.on("second-instance", focusPanel);
app.on("before-quit", () => { quitting = true; });
app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  awake = powerSaveBlocker.start("prevent-display-sleep");
  server = createServer({
    asset: n => fs.readFileSync(path.join(WEB, n)),
    token,
    getSettings: () => pref("settings") || "{}",
    setSettings: j => { pref("settings", j); js("window.painelRemote && window.painelRemote(" + JSON.stringify(j) + ")"); },
    photosDir: () => dir("photos"),
    mediaDir: () => dir("midia"),
    onPhotosChanged: () => js("window.painelPhotosChanged && window.painelPhotosChanged()")
  });
  await startServer();
  createPanel();
  createShow();
  /* com dois monitores (ou se a pessoa pediu), já começa exibindo */
  const many = screen.getAllDisplays().length > 1, auto = pref("autoShow");
  if (auto === true || (auto !== false && many)) show.once("ready-to-show", () => showOn(defaultTarget()));
  ["display-added", "display-removed", "display-metrics-changed"].forEach(ev => screen.on(ev, () => {
    const t = pref("target");
    if (show && show.isVisible() && t !== "janela" && !findDisplay(t)) showOn(String(screen.getPrimaryDisplay().id));
    sendState();
  }));
  powerMonitor.on("resume", () => js("window.painelResume && window.painelResume()"));
  /* procura atualização sozinho: logo depois de abrir e a cada 6 horas */
  setTimeout(() => checkUpdate(false), 15000);
  setInterval(() => checkUpdate(false), 6 * 3600 * 1000);
});
app.on("window-all-closed", () => app.quit());
