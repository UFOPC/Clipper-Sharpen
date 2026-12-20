/* ABBS 注入与 URL 路由回归：裸域 / www、一级栏目 read.php 都不能再漏。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const EXT = process.env.EXT_DIR || path.resolve(".");
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
const script = manifest.content_scripts.find((item) => item.js?.includes("content/abbs.js"));
assert.ok(script, "manifest 必须注册 content/abbs.js");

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

const sections = ["news", "report", "topic", "books", "dialogue", "jzs", "media"];
const articleUrls = sections.flatMap((section) => [
  `https://abbs.com.cn/${section}/read.php?cate=3&recid=38550`,
  `https://www.abbs.com.cn/${section}/read.php?cate=3&recid=38550`,
]);
const supported = [
  ...articleUrls,
  "https://abbs.com.cn/bbs/post/view?bid=52&id=341741224",
  "https://www.abbs.com.cn/bbs/post/view?bid=52&id=341741224",
];
for (const url of supported) {
  assert.ok(script.matches.some((pattern) => matches(pattern, url)), `content_scripts 未命中 ${url}`);
}

const war = manifest.web_accessible_resources.flatMap((item) => item.matches);
for (const origin of ["https://abbs.com.cn/", "https://www.abbs.com.cn/"]) {
  assert.ok(war.some((pattern) => matches(pattern, origin)), `web_accessible_resources 未命中 ${origin}`);
}
const manifestMisses = [
  "https://abbs.com.cn/report/",
  "https://abbs.com.cn/news/readn.php?cate=3&recid=38545",
  "https://abbs.com.cn/read.php?recid=1",
  "https://abbs.com.cn/news/other.php?recid=1",
  "https://abbs.com.cn.evil.test/news/read.php?recid=1",
  "https://www.abbs.com.cn.evil.test/news/read.php?recid=1",
];
for (const url of manifestMisses) {
  assert.ok(!script.matches.some((pattern) => matches(pattern, url)), `content_scripts 不应命中 ${url}`);
}

let mounted;
const context = vm.createContext({
  URL,
  console,
  __XHX_DOM: { squash: (value) => String(value || "").trim() },
  __XHX_CLIP: { mount(config) { mounted = config; } },
});
vm.runInContext(fs.readFileSync(path.join(EXT, "content", "abbs.js"), "utf8"), context);
assert.ok(mounted, "ABBS 适配器必须挂载");
for (const url of supported) {
  assert.ok(mounted.match.test(new URL(url).pathname), `适配器 URL 路由未命中 ${url}`);
}
const adapterMisses = [
  "/report/",
  "/news/readn.php",
  "/read.php",
  "/news/other.php",
  "/news/archive/read.php",
];
for (const pathname of adapterMisses) {
  assert.equal(mounted.match.test(pathname), false, `适配器不应截取 ${pathname}`);
}

console.log("✓ ABBS 裸域 / www、一级栏目 read.php 的 manifest 注入、WAR 与 URL 路由全部通过");
