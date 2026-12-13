// Expõe para as telas a mesma ponte que o app Android oferece (window.PainelAndroid).
"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const call = name => (...args) => ipcRenderer.sendSync("mc:" + name, ...args);
const names = ["listPhotos", "mediaBase", "serverInfo", "saveSettings", "version", "versionCode", "device", "updateRepo",
  "updateAsset", "installUpdate", "retryInstall", "isDesktop", "autoStart", "setAutoStart", "displays", "nextDisplay", "openPanel", "closeShow", "showMe", "updatesInPanel", "quit"];
const api = {};
names.forEach(n => { api[n] = call(n); });
contextBridge.exposeInMainWorld("PainelAndroid", api);
