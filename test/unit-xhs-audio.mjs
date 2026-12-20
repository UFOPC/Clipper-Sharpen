/* 小红书视频音轨感知（离线，不碰真站）
 *
 * 事故形状：2026-12 起小红书的视频流里，高分辨率（1080P/2K/4K）改成 fMP4 m4s，
 * audioBitrate / audioDuration / audioChannels 全是 0——画面和声音分成了两条流；
 * 真正带音轨的是同内容的 format=mp4 渐进流（如 EF4，720P，AAC）。旧的选档逻辑
 * 只看像素和码率，默认落进了像素最大的无声 4K fMP4，下载下来的 mp4 没有声音。
 *
 * 这里直接跑真实的 js/rn-format.js 与 js/background.js（打桩 chrome），守住：
 *   ① RN.streamHasAudio：有声 / 无声 / 旧数据无字段（null，按有声处理）
 *   ② RN.videoOptions：同分辨率「有声」优先于「无声」，无声档带 silent 标记
 *   ③ RN.pickDefaultQuality：有声档优先；只有无声档才退回旧逻辑
 *   ④ background saveData 不传 videoUrl 时的兜底：选有声档里像素最大的
 *   ⑤ 面板显式传 videoUrl（选中的有声档）时优先于兜底
 *   ⑥ 全部档位都无声时才退让，选像素最大的（不丢视频）
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

/* ---- 真实的 rn-format.js（IIFE，挂 globalThis.__RN） ---- */
new Function(fs.readFileSync(path.join(ROOT, "js/rn-format.js"), "utf8"))();
const RN = globalThis.__RN;

/* ---- 真实的 background.js：先最小化打桩 chrome / indexedDB ---- */
const values = new Map();
let listener;
let databaseReady = false;
const db = {
  objectStoreNames: { contains: () => databaseReady },
  createObjectStore() { databaseReady = true; },
  close() {},
  transaction() {
    const tx = {};
    tx.objectStore = () => ({
      put(value, key) { values.set(key, value); return { result: undefined }; },
      get(key) { return { get result() { return values.get(key); } }; },
      clear() { values.clear(); return { result: undefined }; },
      delete(key) { values.delete(key); return { result: undefined }; },
    });
    setTimeout(() => tx.oncomplete && tx.oncomplete(), 0);
    return tx;
  },
};
globalThis.indexedDB = {
  open() {
    const req = { result: db };
    setTimeout(() => {
      if (!databaseReady && req.onupgradeneeded) req.onupgradeneeded();
      if (req.onsuccess) req.onsuccess();
    }, 0);
    return req;
  },
};
globalThis.location = { origin: "https://www.xiaohongshu.com", pathname: "/explore/note1" };
globalThis.document = { querySelectorAll: () => [] };
globalThis.window = { __INITIAL_STATE__: null };
globalThis.chrome = {
  runtime: { onMessage: { addListener(fn) { listener = fn; } } },
  scripting: { async executeScript({ func, args }) { return [{ result: await func(...args) }]; } },
  downloads: {
    async download() { return 1; },
    async search() { return [{ id: 1, state: "complete" }]; },
    onChanged: { addListener() {}, removeListener() {} },
  },
};
await import(new URL("../js/background.js", import.meta.url).href);

function route(message) {
  return new Promise((resolve, reject) => {
    try { listener(message, { tab: { id: 7 } }, resolve); } catch (error) { reject(error); }
  });
}

const baseNote = {
  title: "音轨测试",
  desc: "正文",
  time: 1762000000000,
  type: "video",
  user: { userId: "author", nickname: "作者" },
  tagList: [],
  imageList: [],
};

/* 真实小红书 2026-12 API 形状（来自实际笔记 media.stream）。 */
const mixedStream = {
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

let fails = 0;
const ok = (name, cond, extra) => {
  console.log((cond ? "  PASS  " : "  FAIL  ") + name + (cond ? "" : extra ? `  (${extra})` : ""));
  if (!cond) fails++;
};

/* ① streamHasAudio */
ok("旧数据（无音轨字段）→ null（当有音轨）", RN.streamHasAudio({ url: "x", width: 720, height: 960, avgBitrate: 900 }) === null);
ok("渐进 mp4 有 audioCodec=aac → true", RN.streamHasAudio(mixedStream.EF4[0]) === true);
ok("fMP4 全 0 → false", RN.streamHasAudio(mixedStream.EF5[0]) === false);
ok("仅 audioCodec='none' → false", RN.streamHasAudio({ audioCodec: "none" }) === false);
ok("仅 audioBitrate>0 → true", RN.streamHasAudio({ audioBitrate: 64000 }) === true);

/* ② videoOptions */
const opts = RN.videoOptions(mixedStream);
const ws = opts.map((o) => `${o.width}x${o.height}${o.silent ? ":silent" : ":audio"}`);
ok(
  "同分辨率有声优先：720P 保留 mp4（不是无声 fMP4），其余高分辨率标 silent",
  ws.join(" ") === "3840x2160:silent 2560x1440:silent 1920x1080:silent 1280x720:audio",
  ws.join(" ")
);
ok("无声 4K 的 URL 仍是它的 fMP4", opts[0].url === "https://cdn.test/2160-fmp4.m4s");
ok("720P 保留的是有声 mp4 URL", opts[3].url === "https://cdn.test/720-audio.mp4");

/* ③ pickDefaultQuality */
ok("默认档 = 有声的 720P（index 3），不是像素最大的无声 4K", RN.pickDefaultQuality(opts) === 3, String(RN.pickDefaultQuality(opts)));

/* 旧结构（没 silent 字段 / 无声标记）：行为不变 */
const oldList = RN.videoOptions({ h264: [
  { masterUrl: "https://cdn.test/720.mp4", width: 720, height: 960, avgBitrate: 900 },
  { masterUrl: "https://cdn.test/1440.mp4", width: 1440, height: 1920, avgBitrate: 6000 },
  { masterUrl: "https://cdn.test/1080.mp4", width: 1080, height: 1920, avgBitrate: 3000 },
] });
ok("旧数据：videoOptions 不标 silent", oldList.every((o) => o.silent === false));
ok("旧数据：默认仍选 1080×1920", RN.pickDefaultQuality(oldList) === 1);
ok("旧数据：仅 1440 与 720 时退 720", RN.pickDefaultQuality(RN.videoOptions({ h264: [
  { masterUrl: "a", width: 1440, height: 1920, avgBitrate: 6000 },
  { masterUrl: "b", width: 720, height: 960, avgBitrate: 900 },
] })) === 1);

/* 只有无声档：退回旧逻辑（取短边 ≤1080P 的最高一档；全高于 1080P 取最小） */
const silentOnly = RN.videoOptions({ EF5: mixedStream.EF5 });
ok("全无声：默认取 ≤1080P 的最高档（1920×1080）", RN.pickDefaultQuality(silentOnly) === 2, String(RN.pickDefaultQuality(silentOnly)));
ok("全无声：不会因无有声档而返回 -1", RN.pickDefaultQuality(silentOnly) >= 0);

/* ④ background 兜底（不传 videoUrl） */
function setState(note) {
  globalThis.window.__INITIAL_STATE__ = { note: { noteDetailMap: { note1: { note } } }, feed: { feeds: { _rawValue: [] } } };
}
async function savedUrl(extra = {}) {
  values.clear();
  setState({ ...baseNote, video: { media: { stream: mixedStream } } });
  const r = await route({ type: "saveData", downloadId: "note1", rnOnly: true, ...extra });
  assert.equal(r, undefined);
  return values.get("note1:rn").files.find((f) => f.url).url;
}

ok("background 兜底（无 videoUrl）选有声的 720P mp4", (await savedUrl()) === "https://cdn.test/720-audio.mp4", await savedUrl());
ok("background 收到面板显式 videoUrl 时以它为准", (await savedUrl({ videoUrl: "https://cdn.test/720-audio.mp4" })) === "https://cdn.test/720-audio.mp4");

/* ⑤ 只有无声档时 background 不丢视频：选像素最大的无声档 */
values.clear();
setState({ ...baseNote, video: { media: { stream: { EF5: mixedStream.EF5 } } } });
await route({ type: "saveData", downloadId: "note1", rnOnly: true });
const silentSaved = values.get("note1:rn").files.find((f) => f.url).url;
ok("全无声时兜底选最高像素档，仍有视频", silentSaved === "https://cdn.test/2160-fmp4.m4s", silentSaved);

console.log(fails ? `\n✗ ${fails} 项未通过` : "\n✓ 小红书视频音轨感知全部通过");
process.exit(fails ? 1 : 0);
