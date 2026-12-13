// Ponte do painel de controle com o programa.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const names = ["state", "showOn", "stop", "identify", "setAutoShow", "setAutoStart", "editorUrl", "openSettingsOnShow", "setPhone", "checkUpdate", "installUpdate", "quit"];
const api = {};
names.forEach(n => { api[n] = (...a) => ipcRenderer.invoke("ctl:" + n, ...a); });
api.onState = fn => ipcRenderer.on("mc:state", (e, s) => fn(s));
api.onEditor = fn => ipcRenderer.on("mc:editor", (e, u) => fn(u));
contextBridge.exposeInMainWorld("MyChurchPC", api);
