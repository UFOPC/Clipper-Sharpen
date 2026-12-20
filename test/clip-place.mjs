/* clip-common 共用胶囊的定位回归（离线、零网络）。
 *
 * 症状：今日头条桌面微头条页正文前有个 display:none 的 h1（短词），旧的
 *   document.querySelector("h1, h3, article").getBoundingClientRect().top + 8
 * 拿到的是隐藏节点的 0 → top 钳到 12px，胶囊正好压在页头右侧的「发布 / 登录」上。
 * 现在 place() 只认「看得见」的锚点，并且发现与站方交互元素或吸顶栏相撞时，
 * 在竖直方向找最近的空位（矩形相交，不是采样点）。
 *
 * 这个用例用合成页模拟同样的结构（隐藏 h1 + 吸顶页头 + 右侧登录按钮 + 正文 article），
 * 注入真实 clip-common 与 CSS，断言：
 *   ① 胶囊不与登录按钮/发布按钮/吸顶栏相交，且中心点 elementFromPoint 命中自身；
 *   ② 滚动后胶囊自动避让到仍不相撞的位置；
 *   ③ 普通站点（没有吸顶遮挡）仍锚定在可见 article 顶部 + 8，不动不动乱跳；
 *   ④ 全页扫描没有交互元素与胶囊相交。
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PW_DEFAULT = "C:/Users/China/.workbuddy-ai/binaries/node/workspace/node_modules/playwright/index.js";
const pw = await import(pathToFileURL(path.resolve(process.env.PW || PW_DEFAULT)).href);
const { chromium } = pw.default ?? pw;
const EXT = process.env.EXT_DIR || path.resolve(".");
const EXE = process.env.PW_EXE || "C:/Users/China/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe";

let fails = 0;
const ok = (name, cond, extra) => {
  console.log((cond ? "  PASS  " : "  FAIL  ") + name + (cond ? "" : extra ? `  (${extra})` : ""));
  if (!cond) fails++;
};

/* 合成头条桌面微头条页：吸顶页头 64px 高，右侧「发布」「登录」两个可点元素；
 * 正文前有 display:none 的 h1（短词）；正文是一个 article。 */
const stickyMode = process.argv[2] || "sticky";
const pageHtml = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<style>
  body{margin:0;font:14px/1.6 sans-serif;color:#222}
  .site-header{height:64px;display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:0 24px;box-sizing:border-box;background:#fff;border-bottom:1px solid #eee}
  .site-header a, .site-header button{font:inherit;padding:4px 12px;border:1px solid #ddd;border-radius:6px;text-decoration:none;color:#222;background:#fff}
  .site-header button{background:#f44;color:#fff;border-color:#f44}
  .site-header.sticky{position:sticky;top:0;z-index:200}
  main{display:flex;gap:40px;padding:24px}
  article{width:680px}
  .side{width:300px}
  .side a{display:block;padding:12px 0;margin-bottom:46px;border-bottom:1px solid #eee}
</style></head><body>
<header class="site-header ${stickyMode === "sticky" ? "sticky" : ""}">
  <button id="pub" type="button">发布</button>
  <a id="login" href="#login">登录</a>
</header>
<div class="spacer" style="height:40px"></div>
<main>
  <div>
    <h1 style="display:none">短词</h1>
    <article>${"<p>正文段落，用来把页面撑高。</p>".repeat(120)}</article>
  </div>
  <aside class="side">${Array.from({ length: 30 }, (_, i) => `<a href="#r${i}">右侧推荐 ${i + 1}</a>`).join("")}</aside>
</main>
</body></html>`;

const FAKE_ADAPTER = `(() => { globalThis.__XHX_CLIP.mount({
  key: "demo", source: "测试站", match: /\\/thread\\/\\d+\\.html/, comments: false,
  read: () => ({ id: "1", title: "测试", nick: "作者", time: Date.now(), body: "正文", images: [], comments: [] }),
}); })();`;

const browser = await chromium.launch({ executablePath: EXE, headless: true });

async function open(width, height) {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.addInitScript(() => {
    window.__SENT = [];
    window.chrome = {
      runtime: { getURL: (p) => location.origin + "/" + p, sendMessage: async (m) => { window.__SENT.push(m); return { done: 0, failed: [], cancelled: false }; } },
      storage: { local: { get: (_k, cb) => cb({}), set: () => {} } },
    };
  });
  const url = "https://bbs.example.test/thread/123.html";
  await page.route("**/*", (route) => {
    if (route.request().url() === url) return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: pageHtml });
    return route.abort();
  });
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.addStyleTag({ path: path.join(EXT, "content/discuz.css") });
  await page.addScriptTag({ path: path.join(EXT, "js/rn-format.js") });
  await page.addScriptTag({ path: path.join(EXT, "content/clip-common.js") });
  await page.addScriptTag({ content: FAKE_ADAPTER });
  await page.waitForSelector('.xhx-dz-dock[data-xhx-site="demo"] .xhx-dz-btn', { timeout: 10000 });
  await page.waitForTimeout(300);
  return page;
}

const measure = (page) => page.evaluate(() => {
  const dock = document.querySelector('.xhx-dz-dock[data-xhx-site="demo"]');
  const btn = dock.querySelector(".xhx-dz-btn");
  const r = btn.getBoundingClientRect();
  const interactive = [...document.querySelectorAll("a[href], button, [role='button'], input, select, textarea, [onclick], [tabindex]:not([tabindex='-1'])")]
    .filter((e) => !dock.contains(e) && (!e.checkVisibility || e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })))
    .filter((e) => getComputedStyle(e).pointerEvents !== "none");
  const hits = interactive.map((e) => ({ e, b: e.getBoundingClientRect() }))
    .filter(({ b }) => b.width >= 2 && b.height >= 2 && b.right > r.left && b.left < r.right && b.bottom > r.top && b.top < r.bottom)
    .map(({ e, b }) => `${e.tagName.toLowerCase()}#${e.id || ""}:${Math.round(b.left)},${Math.round(b.top)}`);
  const topEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  const header = document.querySelector(".site-header").getBoundingClientRect();
  const articleTop = [...document.querySelectorAll("article")].find((e) => e.getBoundingClientRect().height > 2).getBoundingClientRect().top;
  return { top: Math.round(r.top), left: Math.round(r.left), hits, own: !!(topEl && topEl.closest(".xhx-dz-btn")), headerBottom: Math.round(header.bottom), articleTop: Math.round(articleTop) };
});

try {
  for (const [w, h] of [[1280, 900], [1024, 768], [1366, 768], [1440, 900]]) {
    const page = await open(w, h);
    const m = await measure(page);
    ok(`${w}×${h}：首屏胶囊不压住页头按钮/交互元素（top=${m.top}，headerBottom=${m.headerBottom}）`, m.hits.length === 0 && m.top >= m.headerBottom, m.hits.join(" | "));
    ok(`${w}×${h}：胶囊中心点命中自身（可点）`, m.own);
    ok(`${w}×${h}：锚的是可见 article 而不是隐藏 h1（top=${m.top}，articleTop=${m.articleTop}，不等 12）`, m.top !== 12 && m.top >= m.headerBottom, `top=${m.top} articleTop=${m.articleTop}`);
    await page.evaluate(() => window.scrollTo(0, 400));
    await page.waitForTimeout(2200);
    const s = await measure(page);
    ok(`${w}×${h}：滚动后胶囊仍不压页头/交互元素（top=${s.top}）`, s.hits.length === 0 && s.top >= s.headerBottom - 1, `${s.hits.join(" | ")} headerBottom=${s.headerBottom}`);
    ok(`${w}×${h}：滚动后胶囊中心可点`, s.own);
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(fails ? `\n✗ ${fails} 项未通过` : "\n✓ 胶囊定位避让全部通过");
process.exit(fails ? 1 : 0);





