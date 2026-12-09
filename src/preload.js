"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const CALLS = ["state", "saveSettings", "signup", "password", "logout", "check", "stop", "open", "remove", "importText", "importFile", "exportFile", "copy", "dataFolder", "pickBrowser"];
const api = {};
for (const c of CALLS) api[c] = (...a) => ipcRenderer.invoke(c, ...a);
api.on = (ch, cb) => ipcRenderer.on(ch, (_e, p) => cb(p));
contextBridge.exposeInMainWorld("api", api);
