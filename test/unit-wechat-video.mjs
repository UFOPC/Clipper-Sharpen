/* 公众号视频（「视频型文章」与图文内嵌视频）的离线单测。
 *
 * 锁住这几件事：
 *   ① 视频型文章（rich_media_area_primary.video_channel）：标题取 #js_video_page_title、
 *      视频取 #js_mpvedio 里的 <video src>（mpvideo 直链），#js_content 的分享简介照常进正文，
 *      frontmatter 类型按 counts 判成「视频」；
 *   ② 普通图文内嵌视频：.js_mpvedio 容器换成 ![视频 N](./media/…) 占位，尾部面板噪声不进正文；
 *   ③ 取字节走预取：blob URL 与 pageBlob 标记；预取失败/播放器未起播时省略引用并在文末注记，
 *      计数仍按文章里实际有几段视频；
 *   ④ 「跳过视频」只省落盘与引用，不改类型。
 *
 * 不依赖快照、不依赖浏览器：用一套够用的 mini DOM 承接 build() 所需的查询，
 * 序列化与命名用真的 dom-to-md.js / rn-format.js。
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const EXT = process.env.EXT_DIR || path.resolve(".");
const wechatSource = fs.readFileSync(process.env.WECHAT_SRC || path.join(EXT, "content", "wechat.js"), "utf8");
const domSource = fs.readFileSync(path.join(EXT, "content", "dom-to-md.js"), "utf8");
const rnSource = fs.readFileSync(path.join(EXT, "js", "rn-format.js"), "utf8");

let bad = 0;
const check = (name, cond, extra) => {
  console.log((cond ? "  PASS  " : "  FAIL  ") + name);
  if (!cond) {
    bad++;
    if (extra) console.log("        " + extra);
  }
};

/* ---------------- 够用的 DOM ---------------- */

const simplePart = (el, part) => {
  const tokens = part.match(/[a-zA-Z][\w-]*|#[\w-]+|\.[\w-]+|\[[^\]]+\]/g) || [];
  if (!tokens.length) return false;
  for (const token of tokens) {
    if (token[0] === "#") {
      if (el.getAttribute("id") !== token.slice(1)) return false;
    } else if (token[0] === ".") {
      const cls = String(el.getAttribute("class") || "").split(/\s+/);
      if (!cls.includes(token.slice(1))) return false;
    } else if (token[0] === "[") {
      const m = /^\[([\w-]+)(?:([\^$*]?=)["']?([^"']*)["']?)?\]$/.exec(token);
      if (!m) return false;
      const value = el.getAttribute(m[1]);
      if (value == null) return false;
      if (m[2]) {
        const want = m[3];
        if (m[2] === "=" && value !== want) return false;
        if (m[2] === "^=" && !value.startsWith(want)) return false;
        if (m[2] === "$=" && !value.endsWith(want)) return false;
        if (m[2] === "*=" && !value.includes(want)) return false;
      }
    } else if (el.tagName.toLowerCase() !== token.toLowerCase()) return false;
  }
  return true;
};

const matchesSelector = (el, selector) => {
  for (const group of String(selector).split(",").map((s) => s.trim()).filter(Boolean)) {
    const parts = group.split(/\s+/);
    if (!simplePart(el, parts[parts.length - 1])) continue;
    let node = el.parentElement;
    let ok = true;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (node && !simplePart(node, parts[i])) node = node.parentElement;
      if (!node) { ok = false; break; }
      node = node.parentElement;
    }
    if (ok) return true;
  }
  return false;
};

class El {
  constructor(tag, attrs = {}, children = []) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this._attrs = { ...attrs };
    this.childNodes = [];
    this.parentElement = null;
    for (const child of children) {
      if (typeof child === "string") {
        this.childNodes.push({ nodeType: 3, nodeValue: child, get textContent() { return this.nodeValue; }, parentElement: this });
      } else if (child) {
        child.parentElement = this;
        this.childNodes.push(child);
      }
    }
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this._attrs, name) ? String(this._attrs[name]) : null;
  }
  get id() { return this._attrs.id || ""; }
  get className() { return this._attrs.class || ""; }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get textContent() {
    if (this.nodeType === 3) return this.nodeValue;
    return this.childNodes.map((node) => node.textContent).join("");
  }
  matches(selector) { return matchesSelector(this, selector); }
  closest(selector) {
    let node = this;
    while (node && node.nodeType === 1) {
      if (node.matches(selector)) return node;
      node = node.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        if (child.matches(selector) && !out.includes(child)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
const h = (tag, attrs, ...children) => new El(tag, attrs, children);

const makeDocument = (htmlAttrs, ...bodyChildren) => {
  const root = new El("html", htmlAttrs, [new El("body", {}, bodyChildren)]);
  return {
    documentElement: root,
    title: "",
    querySelector: (s) => root.querySelector(s),
    querySelectorAll: (s) => root.querySelectorAll(s),
  };
};

/* ---------------- 从源码抠函数 ---------------- */

function extractFn(name, source) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`找不到 function ${name}()，测试需要跟着源码改`);
  let i = source.indexOf("(", start);
  let paren = 0;
  for (; i < source.length; i++) {
    if (source[i] === "(") paren++;
    else if (source[i] === ")" && --paren === 0) break;
  }
  let depth = 0;
  i = source.indexOf("{", i);
  for (; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) break;
  }
  return source.slice(start, i + 1);
}

const PRELUDE = [
  'const prefs = { media: true, video: true };',
  "const MAX_IMAGES = 300;",
  'const BLOCK = new Set(["section", "p", "div", "blockquote", "ul", "ol", "li", "tr", "table", "figure", "figcaption", "pre"]);',
  "const DROP = /^(script|style|svg|mp-style-type|audio|source)$/;",
  'const VIDEO_BOX = ".js_mpvedio, [id^=\'js_mpvedio_wrapper\'], .mp-video-player";',
  'const VIDEO_NOISE = "[id^=\'js_video_tail_panel\'], .video_tail_module, .video_tail_module__hd";',
  "const VIDEO_PLAYER_IFRAME = /video_player_tmpl|mpvideo\\.qpic\\.cn/i;",
  "const NAMING = null;",
  "const squash = (s) => String(s || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();",
].join("\n");

function makeBuild(document, href = "https://mp.weixin.qq.com/s/abc123") {
  const ctx = vm.createContext({
    console,
    URL,
    URLSearchParams,
    Date,
    Set,
    Map,
    Number,
    String,
    Array,
    JSON,
    Math,
    document,
    location: { href, pathname: "/s/abc123", search: "", hostname: "mp.weixin.qq.com" },
  });
  ctx.globalThis = ctx;
  vm.runInContext(rnSource, ctx);
  vm.runInContext(domSource, ctx);
  vm.runInContext("const RN = globalThis.__RN;", ctx);
  vm.runInContext([
    PRELUDE,
    extractFn("meta", wechatSource),
    extractFn("pubDate", wechatSource),
    extractFn("extOf", wechatSource),
    extractFn("imageUrl", wechatSource),
    extractFn("videoUrlOf", wechatSource),
    extractFn("pictureUrls", wechatSource),
    extractFn("channelRoot", wechatSource),
    extractFn("channelVideos", wechatSource),
    extractFn("toMarkdown", wechatSource),
    extractFn("hash8", wechatSource),
    extractFn("build", wechatSource),
    "globalThis.__build = build;",
  ].join("\n"), ctx);
  return ctx.__build;
}

const VIDEO_URL = "https://mpvideo.qpic.cn/0bc3test.f10002.mp4?dis_k=abc123&dis_t=1797789000&play_scene=10120&format_id=10002";

/* ---------------- 用例 ---------------- */

/* ① 视频型文章（video_channel）：播放器在 #js_mpvedio 里，简介在 #js_content 的 share_notice 里 */
{
  const doc = makeDocument({},
    h("div", { class: "rich_media_area_primary video_channel" },
      h("h1", { id: "js_video_page_title" }, "视频样张"),
      h("div", { class: "js_video_channel_container" },
        h("div", { id: "js_mpvedio", class: "mpvideo_wrp" },
          h("div", { class: "mp-video-player" },
            h("div", { class: "js_mpvedio", id: "js_mpvedio_1_2" },
              h("div", { class: "js_page_video" },
                h("video", { class: "video_fill", src: VIDEO_URL }, "您的浏览器不支持 video 标签")))))),
      h("div", { id: "js_wx_follow_nickname" }, h("span", { class: "nickNameSpan" }, "示例号")),
      h("div", { id: "publish_time" }, "12月4日"),
      h("div", { id: "js_content", class: "share_notice_wrp" },
        h("div", { class: "share_notice" },
          h("span", { id: "js_common_share_desc" }, "这是视频简介。"),
          h("script", {}, "var a = 1;")))));

  const build = makeBuild(doc);
  const plain = build({ media: true, video: true });
  const md = plain.files.find((f) => f.mime === "text/markdown");
  const videoFiles = plain.files.filter((f) => f.url);
  check("视频型：只落 1 个视频文件", videoFiles.length === 1 && /\/media\/\d{4}\.\d{2}\.\d{2}_视频样张-01\.mp4$/.test(videoFiles[0].filename), videoFiles.map((f) => f.filename).join(" | "));
  check("视频型：未预取时登记原始直链", videoFiles[0].url === VIDEO_URL && plain.videoSources[0] === VIDEO_URL);
  check("视频型：md 含标题与简介", /^# 视频样张$/m.test(md.text) && md.text.includes("这是视频简介。") && !md.text.includes("var a = 1"));
  check("视频型：md 含视频引用", md.text.includes("![视频 1](./media/") && md.text.includes("-01.mp4)"), md.text.slice(0, 600));
  check("视频型：类型判为视频", /^类型: 视频$/m.test(md.text));
  check("视频型：来源/作者/链接齐全", /^来源: 微信公众号$/m.test(md.text) && /^作者: 示例号$/m.test(md.text) && /^链接: https:\/\/mp\.weixin\.qq\.com\/s\/abc123$/m.test(md.text));

  const cached = build({ media: true, video: true }, { [VIDEO_URL]: { blobUrl: "blob:https://mp.weixin.qq.com/xyz" } });
  const cachedVideo = cached.files.find((f) => f.url);
  check("视频型：预取后换成 blob URL 并带 pageBlob", cachedVideo.url === "blob:https://mp.weixin.qq.com/xyz" && cachedVideo.pageBlob === true);

  const failed = build({ media: true, video: true }, { [VIDEO_URL]: { error: "HTTP 403" } });
  const failedMd = failed.files.find((f) => f.mime === "text/markdown").text;
  check("视频型：预取失败不登记文件", failed.files.filter((f) => f.url).length === 0 && failed.videoCount === 0);
  check("视频型：预取失败省略引用并注记", !failedMd.includes("![视频") && failedMd.includes("> 有 1 个视频未能保存（HTTP 403）"));
  check("视频型：预取失败不改类型", /^类型: 视频$/m.test(failedMd));

  const skipped = build({ media: true, video: false });
  const skippedMd = skipped.files.find((f) => f.mime === "text/markdown").text;
  check("视频型：跳过视频不写文件也不留引用", skipped.files.filter((f) => f.url).length === 0 && !skippedMd.includes("![视频") && !skippedMd.includes("未能保存"));
  check("视频型：跳过视频不改类型", /^类型: 视频$/m.test(skippedMd));
}

/* ② 普通图文内嵌视频：.js_mpvedio 占位、尾部面板噪声丢弃、图文+视频计数 */
{
  const doc = makeDocument({},
    h("h1", { id: "activity-name" }, "图文夹视频"),
    h("div", { id: "js_name" }, "示例号"),
    h("div", { id: "publish_time" }, "2026年3月25日 21:19"),
    h("div", { id: "js_content" },
      h("p", {}, "第一段"),
      h("img", { "data-src": "https://mmbiz.qpic.cn/a.png?wx_fmt=png" }),
      h("div", { class: "js_mpvedio" },
        h("video", { class: "video_fill", src: VIDEO_URL }),
        h("div", { id: "js_video_tail_panel_1", class: "video_tail_module" }, "尾部面板噪声")),
      h("p", {}, "第二段")));

  const build = makeBuild(doc);
  const result = build({ media: true, video: true });
  const md = result.files.find((f) => f.mime === "text/markdown").text;
  const names = result.files.filter((f) => f.url).map((f) => f.filename);
  check("内嵌：图片 + 视频各 1 个文件", names.length === 2 && names.some((n) => /\/images\/.*-01\.png$/.test(n)) && names.some((n) => /\/media\/.*-01\.mp4$/.test(n)), names.join(" | "));
  check("内嵌：正文按顺序含文字、图片、视频引用", md.includes("第一段") && md.includes("![1](./images/") && md.includes("![视频 1](./media/") && md.includes("第二段"));
  check("内嵌：尾部面板噪声不进正文", !md.includes("尾部面板噪声"));
  check("内嵌：类型判为图文+视频", /^类型: 图文\+视频$/m.test(md));
  check("内嵌：图片与视频按 media 后缀区分", result.mediaCount === 1 && result.videoCount === 1);
}

/* ③ 未起播的播放器 / 只有 iframe：计为视频但省略引用并注记 */
{
  const doc = makeDocument({},
    h("h1", { id: "activity-name" }, "未起播"),
    h("div", { id: "js_name" }, "示例号"),
    h("div", { id: "js_content" },
      h("p", {}, "正文"),
      h("div", { class: "js_mpvedio" }, h("div", { class: "js_video_poster" }, "封面")),
      h("iframe", { src: "https://mp.weixin.qq.com/mp/video_player_tmpl?vid=wxv_123" })));
  const build = makeBuild(doc);
  const result = build({ media: true, video: true });
  const md = result.files.find((f) => f.mime === "text/markdown").text;
  check("未起播：不登记视频文件", result.files.filter((f) => f.url).length === 0 && result.videoCount === 0);
  check("未起播：正文不留封面/iframe 残留", !md.includes("封面") && !md.includes("video_player_tmpl"));
  check("未起播：注记 2 个视频未保存且不重复原因", md.includes("> 有 2 个视频未能保存（未取到视频直链），正文中已略去对应引用。"), md.slice(-200));
  check("未起播：类型仍按文章里的视频判为视频", /^类型: 视频$/m.test(md));
}

/* ④ 多段视频按出现顺序编号；同一容器的嵌套 wrapper 不重复计数 */
{
  const second = VIDEO_URL.replace("0bc3test", "0bc3other");
  const doc = makeDocument({},
    h("h1", { id: "activity-name" }, "两段视频"),
    h("div", { id: "js_name" }, "示例号"),
    h("div", { id: "js_content" },
      h("div", { class: "js_mpvedio" }, h("video", { src: VIDEO_URL })),
      h("p", {}, "中间"),
      h("div", { id: "js_mpvedio_wrapper_2" },
        h("div", { class: "mp-video-player" }, h("video", { src: second })))));
  const build = makeBuild(doc);
  const result = build({ media: true, video: true });
  const md = result.files.find((f) => f.mime === "text/markdown").text;
  const vids = result.files.filter((f) => f.url).map((f) => f.filename);
  check("多段：编号 -01 / -02 按 DOM 顺序", vids.length === 2 && /-01\.mp4$/.test(vids[0]) && /-02\.mp4$/.test(vids[1]), vids.join(" | "));
  check("多段：正文两处引用", md.includes("![视频 1](") && md.includes("![视频 2](") && md.indexOf("![视频 1]") < md.indexOf("中间") && md.indexOf("中间") < md.indexOf("![视频 2]"));
  check("多段：计数 2 段，类型视频", result.videoCount === 2 && /^类型: 视频$/m.test(md));
}

/* ⑤ 视频型文章未起播：channelVideos 找到 <video> 但无直链时，仍计入 videoMissing 与失败注记 */
{
  const doc = makeDocument({},
    h("div", { class: "rich_media_area_primary video_channel" },
      h("h1", { id: "js_video_page_title" }, "未起播频道视频"),
      h("div", { id: "js_mpvedio", class: "mpvideo_wrp" }, h("video", { class: "video_fill" })),
      h("div", { id: "js_content" }, h("p", {}, "简介"))));
  const build = makeBuild(doc);
  const result = build({ media: true, video: true });
  const md = result.files.find((f) => f.mime === "text/markdown").text;
  check("频道未起播：不登记视频文件", result.files.filter((f) => f.url).length === 0 && result.videoCount === 0);
  check("频道未起播：记 1 个未保存视频并注记", result.videoFailed === 1 && md.includes("> 有 1 个视频未能保存（未取到视频直链）"), md.slice(-220));
  check("频道未起播：类型仍判为视频", /^类型: 视频$/m.test(md));
}

/* ⑥ MSE currentSrc 为 blob: 时，回退到 <video src> 上的 mpvideo 直链 */
{
  const video = h("video", { class: "video_fill", src: VIDEO_URL });
  video.currentSrc = "blob:https://mp.weixin.qq.com/mse-session";
  const doc = makeDocument({},
    h("div", { class: "rich_media_area_primary video_channel" },
      h("h1", { id: "js_video_page_title" }, "MSE 回退"),
      h("div", { id: "js_mpvedio", class: "mpvideo_wrp" }, video),
      h("div", { id: "js_content" }, h("p", {}, "简介"))));
  const build = makeBuild(doc);
  const result = build({ media: true, video: true });
  check("MSE currentSrc 不短路：仍取到 mpvideo 直链", result.videoSources[0] === VIDEO_URL && result.videoCount === 1, JSON.stringify(result.videoSources));
}

/* ⑦ 同一直链重复出现只落一份视频文件，但保留两处引用 */
{
  const doc = makeDocument({},
    h("h1", { id: "activity-name" }, "重复视频"),
    h("div", { id: "js_name" }, "示例号"),
    h("div", { id: "js_content" },
      h("div", { class: "js_mpvedio" }, h("video", { src: VIDEO_URL })),
      h("p", {}, "中间"),
      h("div", { class: "js_mpvedio" }, h("video", { src: VIDEO_URL }))));
  const build = makeBuild(doc);
  const result = build({ media: true, video: true });
  const md = result.files.find((f) => f.mime === "text/markdown").text;
  check("重复视频：只落 1 个文件", result.files.filter((f) => f.url).length === 1 && result.videoCount === 1);
  check("重复视频：正文两处引用同一编号", (md.match(/!\[视频 1\]\(\.\/media\//g) || []).length === 2, md.slice(-260));
}

/* ⑧ 跳过图片时 frontmatter 类型仍按笔记本身有图判断 */
{
  const doc = makeDocument({},
    h("h1", { id: "activity-name" }, "跳过图片的类型"),
    h("div", { id: "js_name" }, "示例号"),
    h("div", { id: "js_content" },
      h("img", { "data-src": "https://mmbiz.qpic.cn/a.png?wx_fmt=png" }),
      h("div", { class: "js_mpvedio" }, h("video", { src: VIDEO_URL }))));
  const build = makeBuild(doc);
  const result = build({ media: false, video: true });
  const md = result.files.find((f) => f.mime === "text/markdown").text;
  check("跳过图片：不落图片文件", result.files.filter((f) => f.url).every((f) => /\/media\//.test(f.filename)));
  check("跳过图片：类型仍是图文+视频", /^类型: 图文\+视频$/m.test(md), (md.match(/^类型: .*$/m) || [""])[0]);
}

/* ⑨ 重复 + 新视频混合：编号连续，不因重复项跳号 */
{
  const second = VIDEO_URL.replace("0bc3test", "0bc3other");
  const doc = makeDocument({},
    h("h1", { id: "activity-name" }, "重复与新视频"),
    h("div", { id: "js_name" }, "示例号"),
    h("div", { id: "js_content" },
      h("div", { class: "js_mpvedio" }, h("video", { src: VIDEO_URL })),
      h("div", { class: "js_mpvedio" }, h("video", { src: VIDEO_URL })),
      h("div", { class: "js_mpvedio" }, h("video", { src: second }))));
  const result = makeBuild(doc)({ media: true, video: true });
  const md = result.files.find((f) => f.mime === "text/markdown").text;
  const vids = result.files.filter((f) => f.url).map((f) => f.filename);
  check("重复+新视频：编号连续 -01/-02", vids.length === 2 && /-01\.mp4$/.test(vids[0]) && /-02\.mp4$/.test(vids[1]), vids.join(" | "));
  check("重复+新视频：引用为 1/1/2", (md.match(/!\[视频 1\]\(/g) || []).length === 2 && md.includes("![视频 2]("));
}

console.log(bad ? `\n✗ ${bad} 项失败` : "\n✓ 公众号视频剪藏用例全部通过");
process.exit(bad ? 1 : 0);
