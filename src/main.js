"use strict";
const { app, BrowserWindow, ipcMain, dialog, clipboard, shell, Menu } = require("electron");
const path = require("path");
const fs = require("fs");
const { Store } = require("./store");
const { Engine } = require("./engine");

// next to the .exe when it runs as the portable build (so the accounts travel with it), else the usual app-data folder
const dataDir = process.env.NRG_DATA || path.join(process.env.PORTABLE_EXECUTABLE_DIR || app.getPath("userData"), process.env.PORTABLE_EXECUTABLE_DIR ? "NishantRobloxData" : "");
let win = null;
let store;
let engine;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 980,
    minHeight: 620,
    backgroundColor: "#0a0a0c",
    title: "Nishant Roblox Generator",
    icon: path.join(__dirname, "..", "ui", "logo.png"),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, "..", "ui", "index.html"));
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.on("closed", () => {
    win = null;
  });
}

const wrap = (fn) => async (_e, ...a) => {
  try {
    return { ok: true, data: await fn(...a) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
};

app.whenReady().then(() => {
  store = new Store(dataDir);
  engine = new Engine(store);
  engine.on("log", (l) => send("log", l));
  engine.on("progress", (p) => send("progress", p));
  engine.on("accounts", (a) => send("accounts", a));

  ipcMain.handle("state", wrap(() => ({ settings: store.settings, accounts: store.list(), busy: engine.busy(), dataDir })));
  ipcMain.handle("saveSettings", wrap((p) => store.saveSettings(p)));
  ipcMain.handle("signup", wrap((cfg) => engine.startSignup(cfg)));
  ipcMain.handle("password", wrap((o) => engine.startPassword(o)));
  ipcMain.handle("logout", wrap((o) => engine.startLogout(o)));
  ipcMain.handle("check", wrap((o) => engine.startCheck(o)));
  ipcMain.handle("stop", wrap(() => engine.stop()));
  ipcMain.handle("open", wrap((u) => engine.open(u)));
  ipcMain.handle("remove", wrap((us) => {
    store.remove(us);
    return store.list();
  }));
  ipcMain.handle("importText", wrap((t) => {
    const r = store.importText(t);
    send("accounts", store.list());
    return r;
  }));
  ipcMain.handle("importFile", wrap(async () => {
    const r = await dialog.showOpenDialog(win, { title: "Import accounts", filters: [{ name: "Text", extensions: ["txt", "csv"] }, { name: "All", extensions: ["*"] }], properties: ["openFile"] });
    if (r.canceled || !r.filePaths[0]) return null;
    const res = store.importText(fs.readFileSync(r.filePaths[0], "utf8"));
    send("accounts", store.list());
    return res;
  }));
  ipcMain.handle("exportFile", wrap(async (us) => {
    const r = await dialog.showSaveDialog(win, { title: "Export accounts", defaultPath: "accounts.txt", filters: [{ name: "Text", extensions: ["txt"] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, store.exportText(us));
    return r.filePath;
  }));
  ipcMain.handle("copy", wrap((us) => {
    clipboard.writeText(store.exportText(us));
    return true;
  }));
  ipcMain.handle("dataFolder", wrap(() => shell.openPath(dataDir)));
  ipcMain.handle("pickBrowser", wrap(async () => {
    const r = await dialog.showOpenDialog(win, { title: "Pick chrome.exe / msedge.exe", properties: ["openFile"], filters: [{ name: "Program", extensions: ["exe"] }, { name: "All", extensions: ["*"] }] });
    return r.canceled ? null : r.filePaths[0];
  }));
  createWindow();
});

app.on("window-all-closed", async () => {
  try {
    if (engine) await engine.stop();
  } catch {}
  app.quit();
});
