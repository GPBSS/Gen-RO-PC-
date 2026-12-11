"use strict";
const { EventEmitter } = require("events");
const crypto = require("crypto");
const { openContext, setLoginCookie, readLoginCookie, TEST } = require("./browser");

const SIGNUP_URL = "https://www.roblox.com/CreateAccount";
const HOME_URL = "https://www.roblox.com/home";
const SECURITY_URL = "https://www.roblox.com/my/account#!/security";
const AUTH_URL = "https://users.roblox.com/v1/users/authenticated";
const PW_API = "https://auth.roblox.com/v2/user/passwords/change";
const USERS_BASE = process.env.RBX_USERS_BASE || "";

const SUBMIT_RE = /^\s*(sign up|create account|register|submit|add password)\s*$/i;
const CONTINUE_RE = /^\s*(continue|next)\s*$/i;
const DEV_BUTTON_RE = /\b(?:log|sign)\s?out\b.*\b(?:all|every)\b.*\b(?:other|sessions?|devices?)\b|\b(?:all|every)\s+other\s+(?:sessions?|devices?)\b/i;
const DEV_CONFIRM_RE = /^(?:yes[,.!]?\s*)?(?:log|sign)\s?out(?:\s+of)?(?:\s+all)?(?:\s+other)?(?:\s+sessions?|\s+devices?)?[.!]?$|^confirm[.!]?$|^yes[.!]?$/i;
const TAKEN_RE = /already (in use|taken)|not available|not appropriate|can'?t be used|isn'?t allowed/i;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad2 = (n) => String(n).padStart(2, "0");
const CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
const PASS_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const rnd = (chars, n) => Array.from({ length: n }, () => chars[crypto.randomInt(chars.length)]).join("");
const makeUsername = (fmt) => fmt.replace(/x/g, () => rnd(CHARS, 1));
const makePassword = () => "Rbx@" + rnd(PASS_CHARS, 12) + "9";

function checkFormat(fmt) {
  if (!fmt || !fmt.includes("x")) return 'The username format needs at least one lowercase "x" (each x becomes a random letter or digit).';
  const sample = makeUsername(fmt);
  if (sample.length < 3 || sample.length > 20) return "A Roblox username is 3 to 20 characters.";
  if (!/^[A-Za-z0-9_]+$/.test(sample)) return "Only letters, digits and _ are allowed in a username.";
  if (/^_|_$/.test(sample) || (sample.match(/_/g) || []).length > 1) return "A username can't start or end with _, and may hold only one _.";
  return null;
}
function parseBirthday(v) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(v || "").trim());
  if (!m) return null;
  const [y, mo, d] = m.slice(1).map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { year: y, month: mo, day: d };
}

class Stopped extends Error {}

class Engine extends EventEmitter {
  constructor(store) {
    super();
    this.store = store;
    this.run = null; // { kind, stop: bool, windows: Set<close fn> }
  }

  /* ---------- plumbing ---------- */
  log(text, level = "info") {
    this.emit("log", { t: Date.now(), text, level });
  }
  progress(p) {
    this.emit("progress", p);
  }
  pushAccounts() {
    this.emit("accounts", this.store.list());
  }
  busy() {
    return !!this.run;
  }
  async stop() {
    if (!this.run) return;
    this.run.stop = true;
    this.log("Stopping...", "warn");
    await Promise.all([...this.run.windows].map((c) => c().catch(() => {})));
  }
  _begin(kind, total) {
    if (this.run) throw new Error("A run is already going. Stop it first.");
    this.run = { kind, stop: false, windows: new Set(), done: 0, total, ok: 0, failed: 0 };
    this.progress({ kind, done: 0, total, ok: 0, failed: 0, running: true });
    return this.run;
  }
  _end(msg) {
    const r = this.run;
    this.run = null;
    this.progress({ kind: r.kind, done: r.done, total: r.total, ok: r.ok, failed: r.failed, running: false });
    this.log(msg || `Finished: ${r.ok} done, ${r.failed} failed.`, r.failed ? "warn" : "ok");
    this.pushAccounts();
  }
  _tick(r, good) {
    r.done++;
    if (good) r.ok++;
    else r.failed++;
    this.progress({ kind: r.kind, done: r.done, total: r.total, ok: r.ok, failed: r.failed, running: true });
  }
  async _window(r, cookie) {
    const w = await openContext(this.store.settings, cookie);
    r.windows.add(w.close);
    const close = async () => {
      r.windows.delete(w.close);
      await w.close();
    };
    return { ctx: w.ctx, close };
  }
  async _pool(r, items, worker) {
    const n = Math.max(1, Math.min(5, Number(this.store.settings.parallel) || 1));
    let next = 0;
    const lane = async () => {
      while (!r.stop) {
        const i = next++;
        if (i >= items.length) return;
        let good = false;
        try {
          good = await worker(items[i], i);
        } catch (e) {
          if (!(e instanceof Stopped) && !r.stop) this.log(`${items[i].label || items[i]}: ${e.message || e}`, "err");
        }
        if (!r.stop) this._tick(r, good);
      }
    };
    await Promise.all(Array.from({ length: n }, lane));
  }
  _check(r) {
    if (r.stop) throw new Stopped();
  }

  /* ---------- who owns this login ---------- */
  async whoIs(page) {
    try {
      const j = await page.evaluate(async (u) => {
        const r = await fetch(u, { credentials: "include" });
        return r.ok ? await r.json() : { status: r.status };
      }, AUTH_URL);
      return j && j.name ? j.name : null;
    } catch {
      return null;
    }
  }
  async whoIsCookie(cookie) {
    try {
      const base = USERS_BASE || "https://users.roblox.com";
      const r = await fetch(base + "/v1/users/authenticated", { headers: { cookie: ".ROBLOSECURITY=" + cookie } });
      if (r.status === 401) return { alive: false };
      if (!r.ok) return { alive: null, note: "HTTP " + r.status };
      const j = await r.json();
      return { alive: true, name: j.name };
    } catch (e) {
      return { alive: null, note: "No answer from Roblox" };
    }
  }

  /* ---------- create accounts ---------- */
  async startSignup(cfg) {
    const s = this.store.saveSettings({ birthday: cfg.birthday, usernameFormat: cfg.usernameFormat, count: cfg.count, parallel: cfg.parallel ?? this.store.settings.parallel });
    const bday = parseBirthday(s.birthday);
    if (!bday) throw new Error("Pick a valid birthday first.");
    const bad = checkFormat(s.usernameFormat);
    if (bad) throw new Error(bad);
    const count = Math.max(1, Math.min(200, Number(s.count) || 1));
    const r = this._begin("signup", count);
    this.log(`Creating ${count} account${count > 1 ? "s" : ""}. Solve the CAPTCHA in each window when it shows up.`);
    const items = Array.from({ length: count }, (_, i) => ({ label: `Account ${i + 1} of ${count}`, n: i + 1 }));
    this._pool(r, items, (it) => this.signupOne(r, it, s, bday)).then(() => this._end(r.stop ? "Stopped." : undefined)).catch((e) => {
      this.log(String(e.message || e), "err");
      this._end("Run ended with an error.");
    });
  }

  async signupOne(r, it, s, bday) {
    const username = makeUsername(s.usernameFormat);
    const password = makePassword();
    const tag = `${it.label} (${username})`;
    const w = await this._window(r);
    let saved = false;
    try {
      const page = w.ctx.pages()[0] || (await w.ctx.newPage());
      this.log(`${tag}: opening the signup page`);
      await page.goto(SIGNUP_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
      const F = { bday: false, bdayTries: 0, user: false, pass: false, typedAt: 0, clicked: 0, clickedAt: 0, lastCont: 0, contTries: 0, loads: 0 };
      const t0 = Date.now();
      let cookie = null;
      let announced = false;
      for (;;) {
        this._check(r);
        cookie = await readLoginCookie(w.ctx);
        if (cookie) break;
        const elapsed = Date.now() - t0;
        if (!F.clicked && elapsed > 150000) throw new Error("The signup form never finished loading");
        if (F.clicked && elapsed > 20 * 60 * 1000 + 150000) throw new Error("Timed out waiting for the CAPTCHA");

        if (!F.clicked) {
          if (!F.bday) {
            F.bday = await this.setBirthday(page, bday).catch((e) => {
              this.lastBdayErr = String((e && e.message) || e).split("\n")[0];
              return false;
            });
            if (!F.bday && ++F.bdayTries === 3) this.log(`${tag}: the birthday won't go in (${this.lastBdayErr || "no birthday boxes found"}). Set it by hand in the window; the app carries on after.`, "warn");
          }
          const u = page.locator('#signup-username:visible, input[name="username"]:visible').first();
          if (!F.user && (await u.count())) {
            await u.fill("");
            await u.pressSequentially(username, { delay: 25 });
            F.user = true;
          }
          const p = page.locator('#signup-password:visible, input[type="password"]:visible').first();
          if (F.bday && F.user && (await p.count())) {
            if (!F.pass) {
              await p.click();
              await p.fill("");
              await p.pressSequentially(password, { delay: 25 });
              await page.keyboard.press("Tab").catch(() => {});
              F.pass = true;
              F.typedAt = Date.now();
            }
            if (Date.now() - F.typedAt > 1200 && (await p.inputValue()) === password) {
              const b = await this.findButton(page, SUBMIT_RE, "#signup-button");
              if (b && (await b.isEnabled())) {
                await b.click();
                F.clicked = 1;
                F.clickedAt = Date.now();
                this.log(`${tag}: submitted. Solve the CAPTCHA in the window if one shows up.`);
              }
            }
          } else if (F.bday && F.user && Date.now() - F.lastCont > 1500 && F.contTries < 15) {
            const b = await this.findButton(page, CONTINUE_RE);
            if (b && (await b.isEnabled())) {
              F.lastCont = Date.now();
              F.contTries++;
              await b.click();
            }
          }
        } else {
          const err = await page.locator('[role="alert"], [class*="error" i], [class*="invalid" i]').allInnerTexts().catch(() => []);
          const msg = err.join(" ").replace(/\s+/g, " ").trim();
          if (msg && TAKEN_RE.test(msg)) throw new Error("Roblox refused the username: " + msg.slice(0, 120));
          // never press the button again from here: a second press restarts the CAPTCHA the person is in the middle of
          const captcha = await page.locator('iframe[src*="arkose" i], iframe[src*="funcaptcha" i], iframe[title*="captcha" i], [id*="captcha" i]:visible').count().catch(() => 0);
          if (!announced && Date.now() - F.clickedAt > 4000) {
            announced = true;
            this.log(`${tag}: waiting for you to finish in the window (CAPTCHA if one shows)`, "warn");
          }
        }
        await sleep(400);
      }
      // the login cookie is here: make sure it is the new account, then keep it
      await page.goto(HOME_URL, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
      const name = (await this.whoIs(page)) || username;
      cookie = (await readLoginCookie(w.ctx)) || cookie;
      this.store.upsert({ username: name, password, cookie });
      this.store.setMeta(name, { alive: true, checkedAt: Date.now(), note: "" });
      saved = true;
      this.log(`${tag}: saved as ${name}`, "ok");
      this.pushAccounts();
      if (this.store.settings.keepOpen) {
        r.windows.delete(w.close); // leave this window open for the person
        return true;
      }
    } finally {
      if (!(saved && this.store.settings.keepOpen)) await w.close();
    }
    return saved;
  }

  async findButton(page, re, idSel) {
    if (idSel) {
      const byId = page.locator(idSel + ":visible");
      if (await byId.count()) return byId.first();
    }
    const scopes = [page.locator("form").getByRole("button", { name: re }), page.locator("button:not(header button):not(nav button):visible").filter({ hasText: re })];
    for (const l of scopes) if (await l.count()) return l.first();
    return null;
  }

  // the new page has Radix dropdowns (a button per field), the old one real <select>s
  async setBirthday(page, b) {
    const want = { MonthDropdown: b.month, DayDropdown: b.day, YearDropdown: b.year };
    let all = true;
    for (const id of ["YearDropdown", "MonthDropdown", "DayDropdown"]) {
      const v = want[id];
      const text = id === "MonthDropdown" ? new RegExp(`^(${MONTHS[v - 1]}|${MONTHS[v - 1].slice(0, 3)})$`, "i") : id === "DayDropdown" ? new RegExp(`^0?${v}$`) : new RegExp(`^${v}$`);
      const sel = page.locator(`select#${id}:visible`);
      if (await sel.count()) {
        const ok = await sel.evaluate((el, [n, label]) => {
          const opts = [...el.options];
          const o = opts.find((x) => x.value === String(n)) || opts.find((x) => new RegExp(label, "i").test(x.textContent.trim()));
          if (!o) return false;
          el.value = o.value;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        }, [v, text.source]);
        if (!ok) all = false;
        continue;
      }
      const btn = page.locator(`#${id} button[role="combobox"]:visible`).first();
      if (!(await btn.count())) {
        all = false;
        continue;
      }
      const shownNow = async () => (((await btn.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim());
      if (text.test(await shownNow())) continue;
      // a list left open by an earlier try would block the click (the page treats everything else as inert): close it first
      if ((await btn.getAttribute("aria-expanded").catch(() => null)) === "true") {
        await page.keyboard.press("Escape").catch(() => {});
        await sleep(200);
      }
      await btn.click({ timeout: 5000 });
      const loose = new RegExp(`^\\s*(?:${text.source.replace(/^\^|\$$/g, "")})\\s*$`, text.flags);
      const opt = page.locator('[role="option"], [role="menuitem"], [data-radix-collection-item]').filter({ hasText: loose }).first();
      let done = false;
      try {
        await opt.waitFor({ state: "visible", timeout: 3000 });
        await opt.scrollIntoViewIfNeeded().catch(() => {});
        await opt.click({ timeout: 4000 });
        await sleep(250);
        done = text.test(await shownNow());
      } catch {}
      if (!done) {
        // typeahead: the open list jumps to what is typed, Enter picks it
        const want = id === "MonthDropdown" ? MONTHS[v - 1] : id === "DayDropdown" ? String(v).padStart(2, "0") : String(v);
        if ((await btn.getAttribute("aria-expanded").catch(() => null)) !== "true") await btn.click({ timeout: 4000 }).catch(() => {});
        await page.keyboard.type(want, { delay: 60 }).catch(() => {});
        await page.keyboard.press("Enter").catch(() => {});
        await sleep(300);
        done = text.test(await shownNow());
      }
      if (!done) {
        await page.keyboard.press("Escape").catch(() => {});
        this.lastBdayErr = `${id.replace("Dropdown", "")} stayed at "${await shownNow()}"`;
        all = false;
      }
    }
    return all;
  }

  /* ---------- change password ---------- */
  async startPassword({ usernames, mode, password }) {
    const list = usernames.map((u) => this.store.find(u)).filter(Boolean);
    if (!list.length) throw new Error("Tick at least one account.");
    if (mode === "same" && (!password || password.length < 8 || password.length > 200 || password !== password.trim())) {
      throw new Error("The new password must be 8 to 200 characters, with no space at either end.");
    }
    const r = this._begin("password", list.length);
    this.log(`Changing the password of ${list.length} account${list.length > 1 ? "s" : ""}.`);
    const items = list.map((a) => ({ label: a.username, acc: a }));
    this._pool(r, items, (it) => this.passwordOne(r, it.acc, mode === "same" ? password : makePassword())).then(() => this._end(r.stop ? "Stopped." : undefined)).catch((e) => {
      this.log(String(e.message || e), "err");
      this._end("Run ended with an error.");
    });
  }

  async passwordOne(r, acc, newPass) {
    const u = acc.username;
    if (!acc.cookie) {
      this.store.setMeta(u, { note: "no login saved" });
      throw new Error("no saved login (import it with its cookie first)");
    }
    if (newPass.toLowerCase() === u.toLowerCase()) throw new Error("the new password can't be the username");
    const w = await this._window(r, acc.cookie);
    try {
      const page = w.ctx.pages()[0] || (await w.ctx.newPage());
      await page.goto("https://www.roblox.com/my/account#!/info", { waitUntil: "domcontentloaded", timeout: 45000 });
      this._check(r);
      const who = await this.whoIs(page);
      if (!who) {
        this.store.setMeta(u, { alive: false, checkedAt: Date.now() });
        throw new Error("this login is dead (Roblox says it is signed out)");
      }
      if (who.toLowerCase() !== u.toLowerCase()) throw new Error(`this cookie belongs to ${who}, not ${u}`);
      this.log(`${u}: sending the new password`);
      const res = await page.evaluate(
        async ([url, cur, next]) => {
          const call = (tok) =>
            fetch(url, {
              method: "POST",
              credentials: "include",
              headers: { "content-type": "application/json", ...(tok ? { "x-csrf-token": tok } : {}) },
              body: JSON.stringify({ currentPassword: cur, newPassword: next })
            });
          let resp = await call("");
          if (resp.status === 403 && resp.headers.get("x-csrf-token")) resp = await call(resp.headers.get("x-csrf-token"));
          let body = "";
          try {
            body = await resp.text();
          } catch {}
          return { status: resp.status, body: body.slice(0, 300), challenge: !!resp.headers.get("rblx-challenge-id") };
        },
        [PW_API, acc.password, newPass]
      );
      if (res.status >= 200 && res.status < 300) {
        await sleep(300);
        const fresh = (await readLoginCookie(w.ctx)) || acc.cookie;
        const now = (await this.whoIs(page)) || u;
        if (now.toLowerCase() !== u.toLowerCase()) throw new Error("Roblox answered OK but the login now belongs to " + now + " - nothing was saved");
        this.store.upsert({ username: u, password: newPass, cookie: fresh });
        this.store.setMeta(u, { alive: true, checkedAt: Date.now(), note: "password changed", previousPassword: acc.password });
        this.log(`${u}: password changed`, "ok");
        return true;
      }
      let why = "";
      try {
        why = (JSON.parse(res.body).errors || []).map((e) => e.message).join("; ");
      } catch {}
      if (res.challenge) why = "Roblox wants a verification step (2-step or CAPTCHA). Change it by hand once in a normal browser";
      this.store.setMeta(u, { note: "password change failed" });
      throw new Error(`Roblox said ${res.status}${why ? ": " + why : ""}. The saved password is unchanged.`);
    } finally {
      await w.close();
    }
  }

  /* ---------- log out of other devices ---------- */
  async startLogout({ usernames }) {
    const list = usernames.map((u) => this.store.find(u)).filter(Boolean);
    if (!list.length) throw new Error("Tick at least one account.");
    const r = this._begin("logout", list.length);
    this.log(`Logging ${list.length} account${list.length > 1 ? "s" : ""} out of all other devices.`);
    const items = list.map((a) => ({ label: a.username, acc: a }));
    this._pool(r, items, (it) => this.logoutOne(r, it.acc)).then(() => this._end(r.stop ? "Stopped." : undefined)).catch((e) => {
      this.log(String(e.message || e), "err");
      this._end("Run ended with an error.");
    });
  }

  async logoutOne(r, acc) {
    const u = acc.username;
    if (!acc.cookie) throw new Error("no saved login");
    const w = await this._window(r, acc.cookie);
    try {
      const page = w.ctx.pages()[0] || (await w.ctx.newPage());
      await page.goto(SECURITY_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
      this._check(r);
      const who = await this.whoIs(page);
      if (!who) {
        this.store.setMeta(u, { alive: false, checkedAt: Date.now() });
        throw new Error("this login is dead (Roblox says it is signed out)");
      }
      let seenHandshake = false;
      const answered = new Promise((resolve) => {
        page.on("response", (resp) => {
          if (!/logoutfromallsessionsandreauthenticate/i.test(resp.url())) return;
          // the first try carries no token and is refused with one to use: the page retries by itself
          if (resp.status() === 403 && resp.headers()["x-csrf-token"] && !seenHandshake) {
            seenHandshake = true;
            return;
          }
          resolve(resp.status());
        });
      });
      const click = async (re, scope) => {
        const l = (scope || page).locator("button, [role='button'], a").filter({ hasText: re });
        const n = await l.count();
        for (let i = 0; i < n; i++) {
          const el = l.nth(i);
          if ((await el.isVisible()) && (await el.isEnabled())) {
            const t = ((await el.innerText()) || "").replace(/\s+/g, " ").trim();
            if (t.length <= 80 && re.test(t)) {
              await el.click();
              return true;
            }
          }
        }
        return false;
      };
      const t0 = Date.now();
      let pressed = false;
      while (!pressed && Date.now() - t0 < 30000) {
        this._check(r);
        if (await click(/^security$/i, page.locator('[role="tab"], .menu-option, li, a'))) await sleep(600);
        pressed = await click(DEV_BUTTON_RE);
        if (!pressed) await sleep(700);
      }
      if (!pressed) throw new Error("couldn't find Roblox's \"Log out of all other sessions\" button");
      let status = null;
      const t1 = Date.now();
      while (status == null && Date.now() - t1 < 25000) {
        this._check(r);
        const got = await Promise.race([answered, sleep(700).then(() => null)]);
        if (got != null) {
          status = got;
          break;
        }
        await click(DEV_CONFIRM_RE, page.locator('[role="dialog"], [class*="modal"], [class*="popup"]'));
      }
      if (status == null) throw new Error("Roblox never answered the log-out");
      if (status < 200 || status >= 300) throw new Error("Roblox answered " + status);
      await sleep(500);
      const fresh = await readLoginCookie(w.ctx);
      const now = await this.whoIs(page);
      if (fresh && now && now.toLowerCase() === u.toLowerCase()) {
        this.store.upsert({ username: u, password: acc.password, cookie: fresh });
        this.store.setMeta(u, { alive: true, checkedAt: Date.now(), note: "logged out of other devices", devicesAt: Date.now() });
      } else {
        this.store.setMeta(u, { note: "logged out, but this login needs a check" });
      }
      this.log(`${u}: logged out of all other devices`, "ok");
      return true;
    } finally {
      await w.close();
    }
  }

  /* ---------- alive check (no window) ---------- */
  async startCheck({ usernames }) {
    const list = (usernames && usernames.length ? usernames.map((u) => this.store.find(u)) : this.store.accounts).filter((a) => a && a.cookie);
    if (!list.length) throw new Error("No account with a saved login to check.");
    const r = this._begin("check", list.length);
    this.log(`Checking ${list.length} saved login${list.length > 1 ? "s" : ""}.`);
    (async () => {
      for (const a of list) {
        if (r.stop) break;
        const res = await this.whoIsCookie(a.cookie);
        if (res.alive === true) this.store.setMeta(a.username, { alive: true, checkedAt: Date.now(), note: "" });
        else if (res.alive === false) this.store.setMeta(a.username, { alive: false, checkedAt: Date.now(), note: "signed out" });
        else this.store.setMeta(a.username, { checkedAt: Date.now(), note: res.note || "no answer" });
        this._tick(r, res.alive === true);
        this.pushAccounts();
        await sleep(250);
      }
    })().then(() => this._end(r.stop ? "Stopped." : `Check done: ${r.ok} alive, ${r.failed} not.`)).catch((e) => {
      this.log(String(e.message || e), "err");
      this._end("Check ended with an error.");
    });
  }

  /* ---------- open one account in a window and leave it open ---------- */
  async open(username) {
    const a = this.store.find(username);
    if (!a || !a.cookie) throw new Error("no saved login for " + username);
    const w = await openContext(this.store.settings, a.cookie);
    const page = w.ctx.pages()[0] || (await w.ctx.newPage());
    await page.goto(HOME_URL, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
    this.log(`${username}: opened (close the window when you are done)`);
  }
}

module.exports = { Engine, checkFormat, makeUsername, makePassword, parseBirthday, setLoginCookie };
