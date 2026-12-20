/* 小红书视频音轨感知（面板端到端，离线）：真跑 content/index.js + js/rn-format.js。
 *
 * 用真实 2026-12 media.stream 结构（EF5 的 1080P/2K/4K fMP4 全无声，EF4 的 720P 渐进 mp4 带 AAC）：
 *   ① 当下拉面板展开时，默认点亮的是有声的 720P mp4，不是像素最大的无声 4K；
 *      并且提交给 download / 后台的 URL 就是那条有声 mp4；
 *   ② 无声档位在界面上标了「无声」，用户能一眼看出为什么没选它；
 *   ③ 手动点选无声档时仍可下载（不拦用户），URL 跟着切到对应 fMP4；
 *   ④ 没有任何无声标记的旧 stream：行为与之前完全一样，默认仍是短边 ≤1080P 的最高档。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PW_DIR = process.env.PW_ROOT || "C:/Users/China/.workbuddy-ai/binaries/node/workspace/node_modules";
const pw = await import(new URL("file:///" + path.join(PW_DIR, "playwright/index.js").replace(/\\/g, "/")).href);
const { chromium } = pw.default ?? pw;
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const STREAM = {
  EF5: [
    { masterUrl: "https://cdn.test/720-fmp4.m4s", width: 1280, height: 720, format: "fmp4", videoCodec: "EF5", avgBitrate: 545752, videoBitrate: 545752, audioBitrate: 0, audioDuration: 0, audioChannels: 0 },
    { masterUrl: "https://cdn.test/1080-fmp4.m4s", width: 1920, height: 1080, format: "fmp4", videoCodec: "EF5", avgBitrate: 598836, videoBitrate: 598836, audioBitrate: 0, audioDuration: 0, audioChannels: 0 },
    { masterUrl: "https://cdn.test/1440-fmp4.m4s", width: 2560, height: 1440, format: "fmp4", videoCodec: "EF5", avgBitrate: 1232476, videoBitrate: 1232476, audioBitrate: 0, audioDuration: 0, audioChannels: 0 },
    { masterUrl: "https://cdn.test/2160-fmp4.m4s", width: 3840, height: 2160, format: "fmp4", videoCodec: "EF5", avgBitrate: 2198024, videoBitrate: 2198024, audioBitrate: 0, audioDuration: 0, audioChannels: 0 },
  ],
  EF4: [
    { masterUrl: "https://cdn.test/720-audio.mp4", width: 1280, height: 720, format: "mp4", videoCodec: "EF4", avgBitrate: 825065, videoBitrate: 756482, audioCodec: "aac", audioBitrate: 64001, audioDuration: 197500, audioChannels: 2 },
  ],
};

const pageHtml = (stream) => `<!doctype html><meta charset="utf-8">
<style>${read("content/index.css")}</style>
<script>
  window.__STREAM__ = ${JSON.stringify(stream)};
  window.__sent = [];
  window.chrome = {
    runtime: {
      getURL: () => "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
      onMessage: { addListener() {} },
      sendMessage: (msg) => {
        window.__sent.push(msg);
        if (msg && msg.type === "getNote") return Promise.resolve({ type: "video", imageList: [], video: { media: { stream: window.__STREAM__ } } });
        if (msg && msg.type === "fetchMedia") return Promise.resolve({ ok: false });
        return Promise.resolve({});
      },
    },
  };
  window.filesize = { filesize: (n) => (n / 1048576).toFixed(1) + " MB" };
</script>
<div class="note-container">
  <div class="interaction-container"><div class="author-wrapper"><span class="name">作者</span></div></div>
  <div class="media-container"></div>
</div>
<script>${read("js/rn-format.js")}</script>
<script>${read("content/index.js")}</script>`;

const exe = process.env.PW_EXE || "C:/Users/China/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe";
const browser = await chromium.launch({ executablePath: exe, headless: true });
let fails = 0;
const ok = (name, cond, extra) => {
  console.log((cond ? "  PASS  " : "  FAIL  ") + name + (cond ? "" : extra ? `  (${extra})` : ""));
  if (!cond) fails++;
};

async function open(stream) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  await page.route("https://www.xiaohongshu.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: pageHtml(stream) })
  );
  /* 体积探测走 fetch；直接失败即可，界面会退回「无声」文字（不依赖真实网络）。 */
  await page.route("https://cdn.test/**", (route) => route.abort());
  await page.goto("https://www.xiaohongshu.com/explore/abc123", { waitUntil: "load" });
  await page.waitForSelector(".xhx-download-container", { state: "attached", timeout: 5000 });
  await page.$eval(".xhx-download-container", (el) => el.dispatchEvent(new MouseEvent("mouseenter")));
  await page.waitForFunction(() => document.querySelectorAll(".xhx-opt").length > 0, null, { timeout: 5000 });
  return page;
}

try {
  /* ① 混合 stream：默认选 720P 有声档 */
  {
    const p = await open(STREAM);
    const r = await p.evaluate(() => ({
      rows: [...document.querySelectorAll(".xhx-opt")].map((x) => ({
        res: x.querySelector(".res").textContent,
        size: x.querySelector(".size").textContent,
        on: x.classList.contains("is-on"),
        silent: x.classList.contains("is-silent"),
        title: x.title,
      })),
      url: document.querySelector(".xhx-download-container").dataset.videoUrl,
    }));
    ok("面板列出 4 个可用档位（3 个无声 fMP4 + 1 个有声 mp4；720P 只留有声那条）", r.rows.length === 4, JSON.stringify(r.rows));
    ok("档位按像素降序：4K→2K→1080P→720P（同 720P 只留有声 mp4）", r.rows.map((x) => x.res).join(" ") === "3840×2160 2560×1440 1920×1080 1280×720", r.rows.map((x) => x.res).join(" "));
    ok("无声的 4K/2K/1080P 三行标了「无声」且带 is-silent",
      r.rows.slice(0, 3).every((x) => x.silent && x.size.includes("无声") && x.title.includes("没有音轨")),
      JSON.stringify(r.rows.slice(0, 3)));
    ok("有声的 720P 一行不标「无声」", !r.rows[3].silent && !r.rows[3].size.includes("无声"), JSON.stringify(r.rows[3]));
    ok("默认点亮的是有声的 1280×720（不是 4K）", r.rows[3].on && r.rows.filter((x) => x.on).length === 1, JSON.stringify(r.rows.find((x) => x.on)));
    ok("交给下载的 URL 是有声的 720P 渐进 mp4", r.url === "https://cdn.test/720-audio.mp4", r.url);
    await p.close();
  }

  /* ② 手动点选无声 1080P：仍可下载它，URL 跟着切 */
  {
    const p = await open(STREAM);
    await p.evaluate(() => document.querySelectorAll(".xhx-opt")[2].click());
    const r = await p.evaluate(() => ({
      on: [...document.querySelectorAll(".xhx-opt")].map((x) => x.classList.contains("is-on")),
      url: document.querySelector(".xhx-download-container").dataset.videoUrl,
    }));
    ok("点选无声 1080P 后它被点亮", r.on[2] && r.on.filter(Boolean).length === 1, JSON.stringify(r.on));
    ok("URL 切到该档 fMP4（用户明确选择时不拦）", r.url === "https://cdn.test/1080-fmp4.m4s", r.url);
    await p.close();
  }

  /* ③ 全无声 stream：默认仍取短边 ≤1080P 的最高档（不崩、不丢视频） */
  {
    const silentOnly = { EF5: STREAM.EF5 };
    const p = await open(silentOnly);
    const r = await p.evaluate(() => ({
      on: [...document.querySelectorAll(".xhx-opt")].findIndex((x) => x.classList.contains("is-on")),
      url: document.querySelector(".xhx-download-container").dataset.videoUrl,
    }));
    ok("全无声时默认点亮 1920×1080（index 2）", r.on === 2, JSON.stringify(r));
    ok("全无声时 URL 指向该 fMP4", r.url === "https://cdn.test/1080-fmp4.m4s", r.url);
    await p.close();
  }

  /* ④ 旧 stream（无音轨字段）：行为与之前完全一样 */
  {
    const legacy = { h264: [
      { masterUrl: "https://cdn.test/720-old.mp4", width: 720, height: 960, avgBitrate: 900 },
      { masterUrl: "https://cdn.test/1440-old.mp4", width: 1440, height: 1920, avgBitrate: 6000 },
      { masterUrl: "https://cdn.test/1080-old.mp4", width: 1080, height: 1920, avgBitrate: 3000 },
    ] };
    const p = await open(legacy);
    const r = await p.evaluate(() => ({
      rows: [...document.querySelectorAll(".xhx-opt")].map((x) => ({ res: x.querySelector(".res").textContent, silent: x.classList.contains("is-silent") })),
      on: document.querySelector(".xhx-opt.is-on .res").textContent,
      url: document.querySelector(".xhx-download-container").dataset.videoUrl,
    }));
    ok("旧 stream：无任何「无声」标记", r.rows.every((x) => !x.silent), JSON.stringify(r.rows));
    ok("旧 stream：默认仍是 1080×1920", r.on === "1080×1920", r.on);
    ok("旧 stream：URL 仍是该档", r.url === "https://cdn.test/1080-old.mp4", r.url);
    await p.close();
  }
} finally {
  await browser.close();
}
console.log(fails ? `\n✗ ${fails} 项未通过` : "\n✓ 小红书视频音轨感知面板全部通过");
process.exit(fails ? 1 : 0);
