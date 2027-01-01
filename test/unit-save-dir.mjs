/* 自选下载目录写盘校验（H2）的零依赖单测。
 *
 * 从 js/background.js 抠出 isPrivateHost / saveMediaUrlAllowed / writeFileToDir，
 * 用假的 fetch 与 FileSystemDirectoryHandle 求值：
 *   · 地址关：非 http(s)、夹带凭据、内网/回环/云元数据拒绝；重定向终点也要过同一关
 *   · 类型关：image/video/audio 与 octet-stream 放行；text/html 这类错误页拒绝
 *   · 大小关：content-length 预检 + 流式累计上限，超限 abort 不留半截文件
 *   · 时序关：读块空闲超时中止；取消时中止并回报 cancelled
 *   · 文本（md / comments.json）路径不受影响
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const EXT = process.env.EXT_DIR || path.resolve(".");
const source = fs.readFileSync(path.join(EXT, "js", "background.js"), "utf8");

function extractConst(name, text) {
  const m = new RegExp(`^const ${name} = .*;$`, "m").exec(text);
  if (!m) throw new Error(`找不到常量 ${name}`);
  return m[0];
}
function extractFunction(name, text) {
  let start = text.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`找不到函数 ${name}`);
  if (text.slice(start - 6, start) === "async ") start -= 6;
  let depth = 0;
  let i = text.indexOf("{", start);
  for (; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) break;
  }
  return text.slice(start, i + 1);
}

/* 覆盖常量值用于测超时与上限，不必真写 1GB */
function buildApi(overrides = {}, fetchImpl) {
  const pick = (name) => {
    const line = extractConst(name, source);
    return overrides[name] == null ? line : line.replace(/=\s*.*;$/, `= ${overrides[name]};`);
  };
  const code = [
    pick("SAVE_MEDIA_IDLE_MS"),
    pick("MAX_SAVED_MEDIA_BYTES"),
    pick("SAVED_MEDIA_TYPE"),
    extractFunction("isPrivateHost", source),
    extractFunction("isPrivateIpv4", source),
    extractFunction("decodeDataMedia", source),
    extractFunction("saveMediaUrlAllowed", source),
    extractFunction("customRelativeParts", source),
    extractFunction("writeFileToDir", source),
    "globalThis.__api = { writeFileToDir, saveMediaUrlAllowed, isPrivateHost, customRelativeParts };",
  ].join("\n");
  const ctx = { __RN: { downloadRoot: "Clipper" } };
  new Function("globalThis", "fetch", "AbortController", code)(ctx, fetchImpl, AbortController);
  return ctx.__api;
}

function makeRoot() {
  const state = { files: {}, aborted: 0, closed: 0 };
  const dir = {
    async getDirectoryHandle() { return dir; },
    async getFileHandle(name) {
      const chunks = [];
      state.files[name] = chunks;
      return {
        async createWritable() {
          return {
            async write(chunk) { chunks.push(Buffer.from(chunk)); },
            async close() { state.closed++; },
            async abort() { state.aborted++; chunks.length = 0; },
          };
        },
      };
    },
  };
  return { dir, state };
}

const readerOf = (chunks, signal) => {
  let i = 0;
  return {
    read: () => new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        const err = new Error("aborted");
        err.name = "AbortError";
        return reject(err);
      }
      if (i >= chunks.length) return resolve({ done: true });
      resolve({ done: false, value: chunks[i++] });
    }),
    releaseLock() {},
  };
};
function respond(url, { type = "image/jpeg", length, chunks = [Buffer.from("abcd")], finalUrl, hang = false, signal } = {}) {
  const headers = new Headers();
  if (type) headers.set("content-type", type);
  if (length != null) headers.set("content-length", String(length));
  const body = hang
    ? {
        getReader: () => ({
          read: () => new Promise((_, reject) => {
            signal.addEventListener("abort", () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            });
          }),
          releaseLock() {},
        }),
      }
    : { getReader: () => readerOf(chunks, signal) };
  return { ok: true, status: 200, url: finalUrl ?? url, headers, body };
}

let bad = 0;
const check = (name, cond, extra) => {
  console.log((cond ? "  PASS  " : "  FAIL  ") + name);
  if (!cond) {
    bad++;
    if (extra) console.log("        " + extra);
  }
};
const rejects = async (name, fn, part) => {
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  check(name, !!err && String(err.message).includes(part), err ? String(err.message) : "未抛错");
};

const api = buildApi();
const allowed = api.saveMediaUrlAllowed;

/* ① 地址关 */
for (const url of [
  "https://sns-img.xhscdn.com/abc.jpg",
  "https://mmbiz.qpic.cn/sz_mmbiz_jpg/x/0?wx_fmt=jpeg",
  "https://attachment.chiphell.com/forum/x.jpg",
  "https://p3-sign.toutiaoimg.com/tos-cn-i-x/a.jpg~tplv-x.jpeg?x-signature=abc",
  "http://omex.tc.qq.com/a.mp4",
]) check(`放行 ${new URL(url).hostname}`, allowed(url) === true, url);
for (const url of [
  "http://127.0.0.1:8080/a.png",
  "http://localhost/a.png",
  "http://10.0.0.5/a.jpg",
  "http://172.16.3.4/a.jpg",
  "http://192.168.1.10/a.jpg",
  "http://169.254.169.254/latest/meta-data/",
  "http://100.64.0.1/a.jpg",
  "http://[::1]/a.jpg",
  "http://[::ffff:127.0.0.1]/a.jpg",
  "http://[::ffff:7f00:1]/a.jpg",
  "http://[fd00::1]/a.jpg",
  "http://[fe80::1]/a.jpg",
  "http://[::ffff:a9fe:a9fe]/a.jpg",
  "file:///C:/Windows/win.ini",
  "ftp://sns-img.xhscdn.com/a.jpg",
  "https://user:pass@sns-img.xhscdn.com/a.jpg",
  "javascript:alert(1)",
  "not a url",
]) check(`拒绝 ${url.slice(0, 44)}`, allowed(url) === false, String(allowed(url)));

/* ② 文本直接写 */
{
  const { dir, state } = makeRoot();
  const res = await api.writeFileToDir(dir, { filename: "Clipper/标题/笔记.md", text: "# 标题\n" });
  check("文本写入成功", res.ok && state.files["笔记.md"][0].toString("utf8") === "# 标题\n" && state.closed === 1);
}

/* ②b data: 媒体本地解码写盘（fetchMedia / 少数派 / 豆瓣 / 微博 / 今日头条 / 值得买视频） */
{
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const { dir, state } = makeRoot();
  const res = await api.writeFileToDir(dir, {
    filename: "Clipper/标题/images/a.png",
    url: "data:image/png;base64," + png.toString("base64"),
  });
  check("data: 图片解码写盘成功", res.ok && Buffer.concat(state.files["a.png"]).equals(png) && state.closed === 1);
}
{
  const { dir, state } = makeRoot();
  await rejects("data:text/html 不能存成图片",
    () => api.writeFileToDir(dir, { filename: "Clipper/标题/images/a.jpg", url: "data:text/html;base64,PGh0bWw+" }), "媒体类型不受支持");
  check("非法 data: 类型后 abort", state.aborted === 1 && state.closed === 0);
}
{
  const big = buildApi({ MAX_SAVED_MEDIA_BYTES: 4 });
  const { dir, state } = makeRoot();
  await rejects("data: 图片超过大小上限拒绝",
    () => big.writeFileToDir(dir, { filename: "Clipper/标题/images/a.jpg", url: "data:image/jpeg;base64," + Buffer.from("12345").toString("base64") }), "媒体文件过大");
  check("data: 超限后 abort", state.aborted === 1);
}

/* ③ 媒体成功：带凭据 + 信号；分块写入 */
{
  let seen = null;
  const fakeFetch = async (url, opts) => { seen = { url, opts }; return respond(url, { signal: opts.signal }); };
  const w = buildApi({}, fakeFetch);
  const { dir, state } = makeRoot();
  const res = await w.writeFileToDir(dir, { filename: "Clipper/标题/images/a.jpg", url: "https://sns-img.xhscdn.com/a.jpg" });
  check("媒体写入成功", res.ok && Buffer.concat(state.files["a.jpg"]).toString() === "abcd" && state.closed === 1);
  check("fetch 带凭据与中止信号", seen.opts.credentials === "include" && !!seen.opts.signal && seen.opts.cache === "no-store");
}

/* ④ 非法地址在 fetch 之前就拒绝，且 abort 临时写入 */
{
  let called = 0;
  const w = buildApi({}, async () => { called++; throw new Error("不该被调用"); });
  const { dir, state } = makeRoot();
  await rejects("内网地址拒绝且不发起请求",
    () => w.writeFileToDir(dir, { filename: "Clipper/标题/images/a.png", url: "http://127.0.0.1/a.png" }), "不支持的媒体地址");
  check("非法地址不 fetch 且 abort", called === 0 && state.aborted === 1);
}

/* ⑤ 重定向终点复核 */
{
  const w = buildApi({}, async (url, opts) => respond(url, { finalUrl: "http://192.168.1.1/admin", signal: opts.signal }));
  const { dir, state } = makeRoot();
  await rejects("重定向到内网被拒",
    () => w.writeFileToDir(dir, { filename: "Clipper/标题/images/a.jpg", url: "https://sns-img.xhscdn.com/a.jpg" }), "重定向到不受支持的地址");
  check("重定向被拒后 abort", state.aborted === 1);
}

/* ⑥ 类型关：HTML 错误页不能存成图片；octet-stream 放行 */
{
  const htmlFetch = async (url, opts) => respond(url, { type: "text/html; charset=utf-8", signal: opts.signal });
  const w = buildApi({}, htmlFetch);
  const { dir, state } = makeRoot();
  await rejects("text/html 拒绝",
    () => w.writeFileToDir(dir, { filename: "Clipper/标题/images/a.jpg", url: "https://sns-img.xhscdn.com/a.jpg" }), "媒体类型不受支持");
  check("类型不符后 abort", state.aborted === 1);
}
{
  const w = buildApi({}, async (url, opts) => respond(url, { type: "application/octet-stream", signal: opts.signal }));
  const { dir } = makeRoot();
  const res = await w.writeFileToDir(dir, { filename: "Clipper/标题/media/a.mp4", url: "https://sqcwsp-vod.smzdm.com/a.mp4" });
  check("application/octet-stream 放行", res.ok);
}

/* ⑥b 公众号视频：页面上下文取回的 blob: 只对显式 pageBlob 放行，取字节改 omit；
 * 未登记的 blob: 仍按不支持的媒体地址拒绝（不能顺手放开本地协议）。 */
{
  let seen = null;
  const w = buildApi({}, async (url, opts) => {
    seen = { url, opts };
    return respond(url, { type: "video/mp4", signal: opts.signal });
  });
  const { dir, state } = makeRoot();
  const res = await w.writeFileToDir(dir, { filename: "Clipper/标题/media/a.mp4", url: "blob:https://mp.weixin.qq.com/abc", pageBlob: true });
  check("pageBlob 的 blob URL 流式写盘成功", res.ok && Buffer.concat(state.files["a.mp4"]).toString() === "abcd" && state.closed === 1);
  check("pageBlob 以 omit 取字节", !!seen && seen.opts.credentials === "omit" && seen.opts.cache === "no-store");
}
{
  let called = 0;
  const w = buildApi({}, async () => { called++; throw new Error("不该被调用"); });
  const { dir, state } = makeRoot();
  await rejects("未登记 pageBlob 的 blob URL 拒绝",
    () => w.writeFileToDir(dir, { filename: "Clipper/标题/media/a.mp4", url: "blob:https://mp.weixin.qq.com/abc" }), "不支持的媒体地址");
  check("普通 blob 不 fetch 且 abort", called === 0 && state.aborted === 1);
}

/* ⑦ 大小关：content-length 预检 + 流式累计（上限覆盖成 8 字节） */
{
  const w = buildApi({ MAX_SAVED_MEDIA_BYTES: 8 }, async (url, opts) => respond(url, { length: 9, chunks: [Buffer.from("x")], signal: opts.signal }));
  const { dir, state } = makeRoot();
  await rejects("content-length 超限拒绝",
    () => w.writeFileToDir(dir, { filename: "Clipper/标题/images/a.jpg", url: "https://sns-img.xhscdn.com/a.jpg" }), "媒体文件过大");
  check("预检超限后 abort", state.aborted === 1);
}
{
  const w = buildApi({ MAX_SAVED_MEDIA_BYTES: 8 }, async (url, opts) => respond(url, { chunks: [Buffer.from("12345"), Buffer.from("6789")], signal: opts.signal }));
  const { dir, state } = makeRoot();
  await rejects("流式累计超限拒绝",
    () => w.writeFileToDir(dir, { filename: "Clipper/标题/images/a.jpg", url: "https://sns-img.xhscdn.com/a.jpg" }), "媒体文件过大");
  check("流式超限后 abort 丢弃半截文件", state.aborted === 1 && state.files["a.jpg"].length === 0 && state.closed === 0);
}

/* ⑧ 取消：回报 cancelled 并中止请求 */
{
  let signal = null;
  const w = buildApi({}, async (url, opts) => { signal = opts.signal; return respond(url, { chunks: [Buffer.from("a"), Buffer.from("b")], signal: opts.signal }); });
  const { dir, state } = makeRoot();
  let res = null;
  try {
    await w.writeFileToDir(dir, { filename: "Clipper/标题/images/a.jpg", url: "https://sns-img.xhscdn.com/a.jpg" }, () => true);
  } catch (e) { res = e; }
  check("取消返回 cancelled 标记", !!res && res.cancelled === true && res.message === "cancelled");
  check("取消后中止请求并 abort 写入", !!signal && signal.aborted === true && state.aborted === 1);
}

/* ⑨ 空闲超时（30s 覆盖成 30ms） */
{
  const w = buildApi({ SAVE_MEDIA_IDLE_MS: 30 }, async (url, opts) => respond(url, { hang: true, signal: opts.signal }));
  const { dir, state } = makeRoot();
  await rejects("读块卡死触发超时",
    () => w.writeFileToDir(dir, { filename: "Clipper/标题/media/a.mp4", url: "https://sns-video-hw.xhscdn.com/a.mp4" }), "读取媒体超时");
  check("超时后 abort", state.aborted === 1);
}

console.log(bad ? `\n✗ ${bad} 项未通过` : "\n✓ 自选目录写盘校验：地址 / 类型 / 大小 / 超时 / 取消");
process.exit(bad ? 1 : 0);
