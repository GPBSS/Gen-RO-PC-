"use strict";
// Opens the person's own Chrome / Edge through Playwright, one fresh profile per account (so cookies never mix).
const fs = require("fs");
const os = require("os");
const path = require("path");
const { chromium } = require("playwright-core");

const ROOTS = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean);
const CANDIDATES = [
  ["Google", "Chrome", "Application", "chrome.exe"],
  ["Microsoft", "Edge", "Application", "msedge.exe"],
  ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"]
];

function findBrowser(custom) {
  if (process.env.RBX_BROWSER_EXE) return process.env.RBX_BROWSER_EXE;
  if (custom && fs.existsSync(custom)) return custom;
  for (const root of ROOTS) for (const c of CANDIDATES) {
    const p = path.join(root, ...c);
    if (fs.existsSync(p)) return p;
  }
  for (const p of ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const TEST = (() => {
  try {
    return process.env.RBX_TEST ? JSON.parse(process.env.RBX_TEST) : null;
  } catch {
    return null;
  }
})();

// {ctx, close()} - a window with its own empty profile; the optional cookie is put in before any page loads
async function openContext(settings, cookie) {
  const exe = findBrowser(settings && settings.chromePath);
  if (!exe) throw new Error("No Chrome / Edge / Brave found. Install Chrome, or set its path in Settings.");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nrg-"));
  const ctx = await chromium.launchPersistentContext(dir, {
    executablePath: exe,
    headless: !!(TEST && TEST.headless),
    chromiumSandbox: true, // Playwright turns the sandbox off by default, which makes Chrome show a "unsupported command-line flag" bar
    viewport: null,
    ignoreHTTPSErrors: !!(TEST && TEST.ignoreHTTPSErrors),
    args: ["--no-first-run", "--no-default-browser-check", "--window-size=1000,900", ...((TEST && TEST.args) || [])]
  });
  if (cookie) await setLoginCookie(ctx, cookie);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      await ctx.close();
    } catch {}
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  };
  ctx.on("close", () => {
    closed = true;
  });
  return { ctx, close };
}

async function setLoginCookie(ctx, value) {
  await ctx.addCookies([{ name: ".ROBLOSECURITY", value, domain: ".roblox.com", path: "/", httpOnly: true, secure: true, sameSite: "None" }]);
}

async function readLoginCookie(ctx) {
  const all = await ctx.cookies("https://www.roblox.com");
  const c = all.find((x) => x.name === ".ROBLOSECURITY");
  return c ? c.value : null;
}

module.exports = { openContext, setLoginCookie, readLoginCookie, findBrowser, TEST };
