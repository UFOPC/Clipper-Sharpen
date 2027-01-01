/* 测试运行环境探测：不再把 Playwright / Chromium 路径写死在某台机器的用户名下。
 *
 * 解析顺序（换机、团队、CI 都适用）：
 *   Playwright：环境变量 PW（入口文件路径）→ PW_ROOT（node_modules 目录）→ 本机 WorkBuddy 自带副本
 *              → 项目/全局 node_modules 里的 "playwright"（`npm i -D playwright`）
 *   Chromium：  环境变量 PW_EXE（也兼容旧用例里的 CHROME_BIN）→ 本机 ms-playwright 缓存里最新的 chromium-*
 *              → 留空，交给 Playwright 自己解析（`npx playwright install chromium` 之后即可）
 * 例：
 *   PW=D:/tools/node_modules/playwright/index.js PW_EXE=D:/browsers/chrome.exe node test/one-click.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const HOME = os.homedir();

function firstExisting(list) {
  for (const p of list) {
    if (p && fs.existsSync(p)) return p;
  }
  return "";
}

function findPlaywright() {
  if (process.env.PW) return path.resolve(process.env.PW);
  if (process.env.PW_ROOT) {
    const hit = firstExisting([path.join(process.env.PW_ROOT, "playwright/index.js"), path.join(process.env.PW_ROOT, "playwright")]);
    if (hit) return hit;
  }
  const bundled = firstExisting([
    path.join(HOME, ".workbuddy-ai/binaries/node/workspace/node_modules/playwright/index.js"),
    path.join(HOME, "AppData/Roaming/npm/node_modules/playwright/index.js"),
  ]);
  if (bundled) return bundled;
  try {
    return require.resolve("playwright");
  } catch {
    return "";
  }
}

function findChromium() {
  if (process.env.PW_EXE) return process.env.PW_EXE;
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const caches = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(HOME, "AppData/Local/ms-playwright"),
    path.join(HOME, ".cache/ms-playwright"),
    path.join(HOME, "Library/Caches/ms-playwright"),
  ].filter(Boolean);
  const layouts = [
    "chrome-win64/chrome.exe",
    "chrome-win/chrome.exe",
    "chrome-linux64/chrome",
    "chrome-linux/chrome",
    "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
  ];
  for (const cache of caches) {
    if (!fs.existsSync(cache)) continue;
    const dirs = fs.readdirSync(cache).filter((n) => n.startsWith("chromium-")).sort().reverse();
    for (const dir of dirs) {
      const hit = firstExisting(layouts.map((rel) => path.join(cache, dir, rel)));
      if (hit) return hit;
    }
  }
  return "";
}

export const PW_PATH = findPlaywright();
/* require(...) 可直接吃的入口：有绝对路径用绝对路径，否则退回包名 "playwright" */
export const PW_MODULE = PW_PATH || "playwright";
export const PW_EXE = findChromium() || undefined;

export async function loadPlaywright() {
  let pw;
  try {
    pw = PW_PATH ? await import(pathToFileURL(PW_PATH).href) : await import("playwright");
  } catch (error) {
    throw new Error("找不到 Playwright：请 `npm i -D playwright` 后重试，或用 PW=<playwright/index.js> 指定路径（" + String(error.message || error) + "）");
  }
  return pw.default ?? pw;
}
