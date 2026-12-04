// Ponte do painel de controle com o programa.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const names = ["state", "showOn", "stop", "identify", "setAutoShow", "setAutoStart", "editorUrl", "openSettingsOnShow", "quit"];
const api = {};
names.forEach(n => { api[n] = (...a) => ipcRenderer.invoke("ctl:" + n, ...a); });
api.onState = fn => ipcRenderer.on("mc:state", (e, s) => fn(s));
contextBridge.exposeInMainWorld("MyChurchPC", api);
