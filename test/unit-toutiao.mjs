/* 今日头条：manifest 注入范围 + 适配器路由与标题/取图规则的零依赖单测。
 *
 * 真快照 fixture 不入库（版权原因），所以这里只把源文件当脚本求值、
 * 用最小的 document / location 桩验证「认哪些 URL、不认哪些、怎么挑标题与图片」。
 * 完整 DOM 链路见 test/e2e-toutiao-snapshot.mjs（需要自己保存的快照）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const EXT = process.env.EXT_DIR || path.resolve(".");
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
const script = manifest.content_scripts.find((item) => item.js?.includes("content/toutiao.js"));
assert.ok(script, "manifest 必须注册 content/toutiao.js");
assert.deepEqual(script.js, ["js/rn-format.js", "content/dom-to-md.js", "content/clip-common.js", "content/toutiao.js"], "脚本依赖顺序：walk 在 clip-common 之前");

/* 只实现 Chrome match pattern 的本项目子集：scheme、host 与 path 中的 *。 */
function matches(pattern, rawUrl) {
  const parsed = /^(\*|https?):\/\/([^/]+)(\/.*)$/.exec(pattern);
  assert.ok(parsed, `非法 match pattern: ${pattern}`);
  const url = new URL(rawUrl);
  const [, scheme, host, pathPattern] = parsed;
  if (scheme === "*" ? !/^https?:$/.test(url.protocol) : url.protocol !== scheme + ":") return false;
  const hostname = url.hostname.toLowerCase();
  const wanted = host.toLowerCase();
  const hostHit = wanted === "*"
    || (wanted.startsWith("*.")
      ? hostname === wanted.slice(2) || hostname.endsWith("." + wanted.slice(2))
      : hostname === wanted);
  if (!hostHit) return false;
  const escape = (value) => value.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const pathRe = new RegExp("^" + pathPattern.split("*").map(escape).join(".*") + "$");
  return pathRe.test(url.pathname + url.search);
}

const supported = [
  "https://www.toutiao.com/w/1880970381180044/",
  "https://www.toutiao.com/w/1880970381180044/?app=news_article&timestamp=1796792634&share_did=x&share_uid=y&origin=Wechat&source=m_redirect",
  "https://m.toutiao.com/w/1880970381180044/",
  "https://www.toutiao.com/article/7719839651477652011/",
  "https://m.toutiao.com/article/7719839651477652011/",
];
for (const url of supported) {
  assert.ok(script.matches.some((pattern) => matches(pattern, url)), `content_scripts 未命中 ${url}`);
}
/* Chrome 的 match pattern 不能表达「后面必须跟数字」：/w/* 与 /article/* 会连同 /w/、/article/abc/
 * 一起注入。但适配器必须自己把这类地址挡在门外（不建胶囊、不写任何文件）。 */
const manifestMissed = [
  "https://www.toutiao.com/video/7711227458959245859/",
  "https://www.toutiao.com/",
  "https://www.toutiao.com/c/user/token/abc/",
  "https://www.toutiao.com.evil.test/w/1880970381180044/",
];
for (const url of manifestMissed) {
  assert.ok(!script.matches.some((pattern) => matches(pattern, url)), `content_scripts 不应命中 ${url}`);
}

const war = manifest.web_accessible_resources.flatMap((item) => item.matches);
for (const origin of ["https://www.toutiao.com/", "https://m.toutiao.com/"]) {
  assert.ok(war.some((pattern) => matches(pattern, origin)), `web_accessible_resources 未命中 ${origin}`);
}
assert.ok(manifest.host_permissions.includes("*://*.toutiaoimg.com/*"), "后台代取头条图片需要图床 host 权限");

/* ---------- 适配器源码：不依赖真 DOM，桩出 mount 与 minimap ---------- */
let mounted = null;
const context = vm.createContext({
  URL,
  console,
  __XHX_DOM: {
    squash: (value) => String(value || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim(),
    DROP: new Set(["script", "style", "noscript", "svg", "input", "button", "iframe", "video", "audio", "source", "track"]),
    walkWith: () => ({ text: "", images: [] }),
  },
  __XHX_CLIP: { mount(config) { mounted = config; } },
});
vm.runInContext(fs.readFileSync(path.join(EXT, "content", "toutiao.js"), "utf8"), context);
assert.ok(mounted, "今日头条适配器必须挂载");
assert.equal(mounted.key, "toutiao");
assert.equal(mounted.source, "今日头条");
assert.equal(mounted.comments, false, "头条图文只做正文，不提供正文+回复");
assert.equal(mounted.fetchMedia, true, "头条图片需后台代取字节");
for (const url of supported) {
  assert.ok(mounted.match.test(new URL(url).pathname), `适配器 URL 路由未命中 ${url}`);
}
for (const pathname of ["/video/7711227458959245859/", "/", "/w/", "/w/abc/", "/article/abc/", "/article/"]) {
  assert.equal(mounted.match.test(pathname), false, `适配器不应截取 ${pathname}`);
}

/* 模拟一个带标题/作者/时间/正文根节点的文章页，验证选择器与取图规则。 */
function fakeDoc(parts) {
  return {
    querySelector(selector) {
      for (const [key, value] of Object.entries(parts)) {
        if (selector.split(",").map((s) => s.trim()).includes(key)) return value;
      }
      return null;
    },
    querySelectorAll() { return []; },
  };
}
const text = (value) => ({ textContent: value });
const articleRoot = { tagName: "ARTICLE", textContent: "", children: [], querySelectorAll: () => [] };
let walkedRoot = null;
const articleDoc = fakeDoc({
  "article.tt-article-content": articleRoot,
  "h1.article__title": text("  有图有视频的文章  "),
  ".article-meta .name": text("新华社"),
  ".article-meta span": text("2026-12-16 18:00"),
  "meta[property='og:title']": { getAttribute: () => "ignored" },
});
const loc = new URL("https://m.toutiao.com/article/7719866331297841679/?source=m_redirect");
const article = mounted.read(articleDoc, loc);
assert.equal(article.kind, "article");
assert.equal(article.title, "有图有视频的文章");
assert.equal(article.nick, "新华社");
assert.equal(article.url, "https://www.toutiao.com/article/7719866331297841679/", "链接要归一成规范地址");
assert.equal(article.hasComments, false);
assert.ok(article.time > 0);

/* 图文页没有标题/正文时不要冒险产出假笔记 */
assert.equal(mounted.read(fakeDoc({}), new URL("https://www.toutiao.com/article/1/")), null);

/* 正文里的 <video>（tt-video-box 播放器）要留痕不下载；共享 walker 负责跳过播放器外壳。 */
articleRoot.querySelectorAll = (selector) => (selector === ".tt-video-box" ? [{}] : []);
const withVideo = mounted.read(articleDoc, loc);
assert.ok(withVideo.warnings.some((line) => line.includes("视频")), "有正文播放器时要在 Markdown 里留一句说明");

/* 微头条：桌面模板的标题从正文首行截，图片不混进作者名/时间。 */
const wttHtmlRoot = { tagName: "DIV", textContent: "" };
const wttDoc = fakeDoc({
  ".wtt-content": {
    querySelector(selector) {
      if (selector === ".weitoutiao-html") return wttHtmlRoot;
      if (selector === ".author-info .name") return text("  门前看日落 ");
      if (selector === ".author-info .time") return text("2026-11-05 06:59");
      return null;
    },
  },
});
const wtt = mounted.read(wttDoc, new URL("https://www.toutiao.com/w/1880970381180044/"));
assert.equal(wtt.kind, "wtt");
assert.equal(wtt.nick, "门前看日落");
assert.equal(wtt.title, "今日头条_1880970381180044", "正文桩为空时退回 ID，不能用页面上的隐藏 h1");
assert.equal(wtt.url, "https://www.toutiao.com/w/1880970381180044/");

/* 移动微头条：作者区是 .author-info-name，没有 a 标签。 */
const mobileRoot = {
  tagName: "DIV",
  querySelector(selector) {
    if (selector === ".weitoutiao-content") return wttHtmlRoot;
    if (selector === ".author-info-name") return text("门前看日落");
    if (selector === ".author-info-desc") return text("2026-11-5 06:59");
    return null;
  },
  querySelectorAll: () => [],
};
const mobileDoc = fakeDoc({ ".weitoutiao-wrapper": mobileRoot });
const mwtt = mounted.read(mobileDoc, new URL("https://m.toutiao.com/w/1880970381180044/"));
assert.equal(mwtt.kind, "wtt");
assert.equal(mwtt.nick, "门前看日落");
assert.equal(mwtt.url, "https://www.toutiao.com/w/1880970381180044/", "m. 域链接也归一成 www 规范地址");

console.log("✓ 今日头条 manifest 注入范围、URL 路由、标题与链接归一全部通过");
