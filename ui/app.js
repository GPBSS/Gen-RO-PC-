"use strict";
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (t) => String(t == null ? "" : t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const S = { accounts: [], settings: {}, busy: false, sel: new Set(), shown: new Set(), pwMode: "same", page: "create" };
const TITLES = { create: "Create accounts", accounts: "Accounts", password: "Change password", logout: "Log out devices", settings: "Settings" };

/* ---------- helpers ---------- */
let toastT;
function toast(t) {
  const el = $("#toast");
  el.textContent = t;
  el.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => (el.hidden = true), 3200);
}
function ask(title, body, yes = "OK", withInput = false) {
  return new Promise((res) => {
    $("#mTitle").textContent = title;
    $("#mBody").innerHTML = withInput ? '<textarea id="mText" spellcheck="false" placeholder="user:pass:cookie  (one per line)"></textarea>' : `<p class="note first">${body}</p>`;
    $("#mYes").textContent = yes;
    $("#modal").hidden = false;
    const done = (v) => {
      $("#modal").hidden = true;
      $("#mYes").onclick = $("#mNo").onclick = null;
      res(v);
    };
    $("#mYes").onclick = () => done(withInput ? $("#mText").value : true);
    $("#mNo").onclick = () => done(null);
    if (withInput) $("#mText").focus();
  });
}
async function call(name, ...a) {
  const r = await window.api[name](...a);
  if (!r.ok) {
    toast(r.error);
    addLog({ t: Date.now(), text: r.error, level: "err" });
    return null;
  }
  return r.data === undefined ? true : r.data;
}

/* ---------- navigation ---------- */
function show(page) {
  S.page = page;
  $$("#nav button").forEach((b) => b.classList.toggle("on", b.dataset.page === page));
  $$(".page").forEach((p) => p.classList.toggle("on", p.id === "p-" + page));
  $("#title").textContent = TITLES[page];
  if (page === "password" || page === "logout") renderPick();
}
$("#nav").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) show(b.dataset.page);
});

/* ---------- create ---------- */
const CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
function fmtCheck() {
  const f = $("#fmt").value.trim();
  const h = $("#fmtHint");
  h.classList.remove("bad");
  if (!f.includes("x")) {
    h.textContent = 'Needs at least one lowercase "x".';
    h.classList.add("bad");
    return false;
  }
  const sample = f.replace(/x/g, () => CHARS[Math.floor(Math.random() * CHARS.length)]);
  if (sample.length < 3 || sample.length > 20 || !/^[A-Za-z0-9_]+$/.test(sample) || /^_|_$/.test(sample) || (sample.match(/_/g) || []).length > 1) {
    h.textContent = "Not a valid Roblox username (3-20 characters, letters/digits, one _ at most, not at either end).";
    h.classList.add("bad");
    return false;
  }
  h.textContent = "Example: " + sample;
  return true;
}
const cfgFromForm = () => ({ birthday: $("#bday").value, usernameFormat: $("#fmt").value.trim(), count: Math.max(1, Math.min(200, Number($("#count").value) || 1)), parallel: Number($("#parallel").value), keepOpen: $("#keepOpen").checked });
$("#fmt").addEventListener("input", fmtCheck);
$("#saveCfg").onclick = async () => {
  if (await call("saveSettings", cfgFromForm())) toast("Saved");
};
$("#goCreate").onclick = async () => {
  if (!$("#bday").value) return toast("Pick a birthday first");
  if (!fmtCheck()) return toast("Fix the username format first");
  const cfg = cfgFromForm();
  await call("saveSettings", { keepOpen: cfg.keepOpen });
  await call("signup", cfg);
};

/* ---------- accounts table ---------- */
function status(a) {
  if (!a.hasCookie) return '<span class="tag nil">No login</span>';
  if (a.alive === true) return '<span class="tag ok">Alive</span>';
  if (a.alive === false) return '<span class="tag bad">Signed out</span>';
  return '<span class="tag nil">Unchecked</span>';
}
function ago(t) {
  if (!t) return "";
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 2160 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " days ago";
}
function visible() {
  const q = $("#search").value.trim().toLowerCase();
  return S.accounts.filter((a) => !q || a.username.toLowerCase().includes(q));
}
function renderTable() {
  const rows = visible();
  $("#rows").innerHTML = rows
    .map((a) => {
      const shown = S.shown.has(a.username);
      const note = [a.note, a.checkedAt ? "checked " + ago(a.checkedAt) : ""].filter(Boolean).join(" · ");
      return `<tr data-u="${esc(a.username)}"><td class="c"><input type="checkbox" class="rb" ${S.sel.has(a.username) ? "checked" : ""}></td><td class="mono">${esc(a.username)}</td><td class="mono pw ${shown ? "show" : ""}">${shown ? esc(a.password) : "••••••••••"}</td><td>${status(a)}</td><td class="note">${esc(note)}</td><td><button class="mini" data-act="open" ${a.hasCookie ? "" : "disabled"}>Open</button><button class="mini" data-act="copy">Copy</button></td></tr>`;
    })
    .join("");
  $("#empty").style.display = S.accounts.length ? "none" : "block";
  $("#navCount").textContent = S.accounts.length;
  $("#allBox").checked = rows.length > 0 && rows.every((a) => S.sel.has(a.username));
  updateSel();
}
function updateSel() {
  const n = S.sel.size;
  $("#selInfo").textContent = n + " selected";
  $("#pwSel").textContent = n + " ticked";
  $("#loSel").textContent = n + " ticked";
}
$("#rows").addEventListener("click", async (e) => {
  const tr = e.target.closest("tr");
  if (!tr) return;
  const u = tr.dataset.u;
  if (e.target.classList.contains("rb")) {
    e.target.checked ? S.sel.add(u) : S.sel.delete(u);
    return renderTable();
  }
  if (e.target.classList.contains("pw")) {
    S.shown.has(u) ? S.shown.delete(u) : S.shown.add(u);
    return renderTable();
  }
  const act = e.target.dataset.act;
  if (act === "open") await call("open", u);
  if (act === "copy") (await call("copy", [u])) && toast("Copied " + u);
});
$("#allBox").onchange = (e) => {
  visible().forEach((a) => (e.target.checked ? S.sel.add(a.username) : S.sel.delete(a.username)));
  renderTable();
};
$("#selAll").onclick = () => {
  visible().forEach((a) => S.sel.add(a.username));
  renderTable();
};
$("#selNone").onclick = () => {
  S.sel.clear();
  renderTable();
};
$("#search").oninput = renderTable;
const ticked = () => [...S.sel].filter((u) => S.accounts.some((a) => a.username === u));
$("#chk").onclick = async () => {
  const t = ticked();
  await call("check", { usernames: t });
};
$("#imp").onclick = async () => {
  const r = await call("importFile");
  if (r && r !== true) toast(`Imported: ${r.added} new, ${r.updated} updated${r.skipped ? ", " + r.skipped + " skipped" : ""}`);
};
$("#impPaste").onclick = async () => {
  const t = await ask("Paste accounts", "", "Import", true);
  if (!t) return;
  const r = await call("importText", t);
  if (r) toast(`Imported: ${r.added} new, ${r.updated} updated${r.skipped ? ", " + r.skipped + " skipped" : ""}`);
};
$("#exp").onclick = async () => {
  const r = await call("exportFile", ticked());
  if (r && r !== true) toast("Saved to " + r);
};
$("#cp").onclick = async () => {
  if (await call("copy", ticked())) toast(ticked().length ? "Copied the ticked accounts" : "Copied all accounts");
};
$("#del").onclick = async () => {
  const t = ticked();
  if (!t.length) return toast("Tick the accounts to delete");
  if (!(await ask("Delete accounts", `Delete ${t.length} account${t.length > 1 ? "s" : ""} from this tool? This can't be undone. Export first if unsure.`, "Delete"))) return;
  const list = await call("remove", t);
  if (list) {
    S.accounts = list;
    t.forEach((u) => S.sel.delete(u));
    renderTable();
  }
};

/* ---------- pick lists (password / log out) ---------- */
function renderPick() {
  for (const id of ["pwList", "loList"]) {
    $("#" + id).innerHTML = S.accounts.length
      ? S.accounts.map((a) => `<label class="pick" data-u="${esc(a.username)}"><input type="checkbox" ${S.sel.has(a.username) ? "checked" : ""}><span class="nm mono">${esc(a.username)}</span>${status(a)}</label>`).join("")
      : '<div class="empty">No accounts yet.</div>';
  }
  updateSel();
}
for (const id of ["pwList", "loList"]) {
  $("#" + id).addEventListener("change", (e) => {
    const u = e.target.closest(".pick").dataset.u;
    e.target.checked ? S.sel.add(u) : S.sel.delete(u);
    updateSel();
  });
}
$("#pwMode").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  S.pwMode = b.dataset.m;
  $$("#pwMode button").forEach((x) => x.classList.toggle("on", x === b));
  $("#pwNewWrap").hidden = S.pwMode !== "same";
  $("#pwRandNote").hidden = S.pwMode === "same";
});
$("#pwGo").onclick = async () => {
  const t = ticked();
  if (!t.length) return toast("Tick at least one account");
  const pass = $("#pwNew").value;
  if (S.pwMode === "same" && (pass.length < 8 || pass.length > 200 || pass !== pass.trim())) return toast("The new password must be 8-200 characters, no space at either end");
  if (!(await ask("Change passwords", `Change the password of ${t.length} account${t.length > 1 ? "s" : ""}? The new password is saved here once Roblox accepts it.`, "Change"))) return;
  await call("password", { usernames: t, mode: S.pwMode, password: pass });
};
$("#loGo").onclick = async () => {
  const t = ticked();
  if (!t.length) return toast("Tick at least one account");
  await call("logout", { usernames: t });
};

/* ---------- settings ---------- */
$("#pickBr").onclick = async () => {
  const p = await call("pickBrowser");
  if (p && p !== true) $("#chromePath").value = p;
};
$("#saveSet").onclick = async () => {
  if (await call("saveSettings", { chromePath: $("#chromePath").value.trim() })) toast("Saved");
};
$("#openData").onclick = () => call("dataFolder");

/* ---------- run panel ---------- */
const KIND = { signup: "Creating accounts", password: "Changing passwords", logout: "Logging out devices", check: "Checking logins" };
const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
function addLog(l) {
  const box = $("#log");
  const d = document.createElement("div");
  d.innerHTML = `<span class="t">${hhmm(l.t)}</span>  <span class="${l.level || ""}">${esc(l.text)}</span>`;
  box.appendChild(d);
  while (box.childNodes.length > 400) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}
function setProgress(p) {
  S.busy = p.running;
  $("#runTitle").textContent = p.running ? KIND[p.kind] || "Working" : "Activity";
  $("#progBar").style.width = p.total ? Math.round((p.done / p.total) * 100) + "%" : "0";
  $("#progTxt").textContent = p.total ? `${p.done}/${p.total}${p.failed ? " · " + p.failed + " failed" : ""}` : "";
  $("#stop").hidden = !p.running;
  const chip = $("#runChip");
  chip.textContent = p.running ? "Running" : "Idle";
  chip.className = "chip " + (p.running ? "run" : "idle");
  for (const id of ["#goCreate", "#pwGo", "#loGo", "#chk"]) $(id).classList.toggle("off", p.running);
}
$("#stop").onclick = () => call("stop");
$("#clr").onclick = () => ($("#log").innerHTML = "");

/* ---------- start ---------- */
(async function init() {
  const st = await call("state");
  if (!st) return;
  S.accounts = st.accounts;
  S.settings = st.settings;
  const s = st.settings;
  $("#bday").value = s.birthday || "";
  $("#fmt").value = s.usernameFormat || "";
  $("#count").value = s.count || 1;
  $("#parallel").value = String(s.parallel || 1);
  $("#keepOpen").checked = !!s.keepOpen;
  $("#chromePath").value = s.chromePath || "";
  $("#dataPath").textContent = "Data folder: " + st.dataDir;
  fmtCheck();
  renderTable();
  setProgress({ running: st.busy, total: 0, done: 0, failed: 0 });
  window.api.on("log", addLog);
  window.api.on("progress", setProgress);
  window.api.on("accounts", (a) => {
    S.accounts = a;
    renderTable();
    if (S.page === "password" || S.page === "logout") renderPick();
  });
  addLog({ t: Date.now(), text: "Ready.", level: "ok" });
})();
