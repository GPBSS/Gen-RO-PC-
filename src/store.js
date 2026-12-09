"use strict";
// Accounts live in one plain file: accounts.txt, one "user:pass:cookie" per line (the same format as the Chrome extension's
// export), so accounts move between the two. Per-account notes (alive / dead, last check) go in meta.json.
const fs = require("fs");
const path = require("path");

const COOKIE_MARK = "_|WARNING:-DO-NOT-SHARE-THIS";

// the cookie itself contains colons, and a password may too: split around the cookie marker when it is there
function parseLines(text) {
  const accounts = [];
  let skipped = 0;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let head = line;
    let cookie = "";
    const m = line.indexOf(COOKIE_MARK);
    if (m >= 0) {
      head = line.slice(0, m).replace(/:$/, "");
      cookie = line.slice(m).trim();
    }
    else if (head.endsWith(":")) head = head.slice(0, -1); // "user:pass:" (an empty cookie field)
    const i = head.indexOf(":");
    if (i <= 0) {
      skipped++;
      continue;
    }
    const username = head.slice(0, i).trim();
    const password = head.slice(i + 1);
    if (!username) {
      skipped++;
      continue;
    }
    accounts.push({ username, password, cookie });
  }
  return { accounts, skipped };
}

const formatLine = (a) => `${a.username}:${a.password || ""}:${a.cookie || ""}`;

class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.accFile = path.join(dir, "accounts.txt");
    this.metaFile = path.join(dir, "meta.json");
    this.cfgFile = path.join(dir, "settings.json");
    this.accounts = [];
    this.meta = {};
    this.settings = {
      birthday: "1999-03-03",
      usernameFormat: "nispo_xxxx",
      count: 1,
      parallel: 1,
      keepOpen: false,
      chromePath: ""
    };
    this.load();
  }
  load() {
    try {
      this.accounts = parseLines(fs.readFileSync(this.accFile, "utf8")).accounts;
    } catch {
      this.accounts = [];
    }
    try {
      this.meta = JSON.parse(fs.readFileSync(this.metaFile, "utf8")) || {};
    } catch {
      this.meta = {};
    }
    try {
      this.settings = { ...this.settings, ...JSON.parse(fs.readFileSync(this.cfgFile, "utf8")) };
    } catch {}
  }
  // write to a temp file first so a crash never leaves a half-written accounts file
  _write(file, text) {
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  }
  save() {
    this._write(this.accFile, this.accounts.map(formatLine).join("\n") + (this.accounts.length ? "\n" : ""));
    this._write(this.metaFile, JSON.stringify(this.meta));
  }
  saveSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    this._write(this.cfgFile, JSON.stringify(this.settings, null, 2));
    return this.settings;
  }
  find(username) {
    return this.accounts.find((a) => a.username.toLowerCase() === String(username).toLowerCase());
  }
  // add or update by username; keeps what the account already had when the new one has less (no cookie)
  upsert(acc) {
    const cur = this.find(acc.username);
    if (cur) {
      if (acc.password) cur.password = acc.password;
      if (acc.cookie) cur.cookie = acc.cookie;
      this.save();
      return cur;
    }
    this.accounts.push({ username: acc.username, password: acc.password || "", cookie: acc.cookie || "" });
    this.save();
    return this.accounts[this.accounts.length - 1];
  }
  setMeta(username, patch) {
    const k = username.toLowerCase();
    this.meta[k] = { ...(this.meta[k] || {}), ...patch };
    this.save();
  }
  remove(usernames) {
    const set = new Set(usernames.map((u) => u.toLowerCase()));
    this.accounts = this.accounts.filter((a) => !set.has(a.username.toLowerCase()));
    for (const k of set) delete this.meta[k];
    this.save();
  }
  importText(text) {
    const { accounts, skipped } = parseLines(text);
    let added = 0;
    let updated = 0;
    for (const a of accounts) {
      if (this.find(a.username)) updated++;
      else added++;
      this.upsert(a);
    }
    return { added, updated, skipped };
  }
  exportText(usernames) {
    const set = usernames && usernames.length ? new Set(usernames.map((u) => u.toLowerCase())) : null;
    return this.accounts.filter((a) => !set || set.has(a.username.toLowerCase())).map(formatLine).join("\n");
  }
  // what the UI shows: no cookies, just a flag
  list() {
    return this.accounts.map((a) => ({
      username: a.username,
      password: a.password,
      hasCookie: !!a.cookie,
      ...(this.meta[a.username.toLowerCase()] || {})
    }));
  }
}

module.exports = { Store, parseLines, formatLine, COOKIE_MARK };
