/* ABBS 资讯文章共用模板：标题、正文、recid 与 HTTPS 图片的离线回归。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const EXT = process.env.EXT_DIR || path.resolve(".");
let mounted;
let rawImage = "http://www.abbs.com.cn/pic/2026/demo.jpg";
const image = { getAttribute: (name) => name === "src" ? rawImage : null };
const root = {};
const center = {};
const titleNode = {
  textContent: "  示例文章  ",
  closest(selector) {
    if (selector === "td.s") return root;
    if (selector === "center") return center;
    return null;
  },
};
const doc = {
  body: { textContent: "发布于2026-11-18 07:33:37" },
  querySelector(selector) {
    assert.equal(selector, "td.s center b");
    return titleNode;
  },
};
const context = vm.createContext({
  URL,
  console,
  __XHX_DOM: {
    squash: (value) => String(value || "").trim(),
    walk(actualRoot, options) {
      assert.equal(actualRoot, root, "必须以标题所属 td.s 为正文根节点");
      assert.equal(options.skip(center), true, "标题不应重复进入正文");
      assert.equal(options.skip(titleNode), false);
      return { body: "正文第一段\n\n正文第二段", images: [{ url: options.imageUrl(image) }] };
    },
  },
  __XHX_CLIP: { mount(config) { mounted = config; } },
});
vm.runInContext(fs.readFileSync(path.join(EXT, "content", "abbs.js"), "utf8"), context);
assert.ok(mounted, "ABBS 适配器必须挂载");

for (const section of ["news", "report", "topic", "books", "dialogue", "jzs", "media"]) {
  const url = `https://abbs.com.cn/${section}/read.php?cate=3&recid=38550`;
  const info = mounted.read(doc, new URL(url));
  assert.ok(info, `${section} 应识别为文章`);
  assert.equal(info.id, "38550");
  assert.equal(info.kind, "article");
  assert.equal(info.hasComments, false);
  assert.equal(info.title, "示例文章");
  assert.equal(info.nick, "ABBS");
  assert.equal(info.body, "正文第一段\n\n正文第二段");
  assert.equal(info.images[0].url, "https://www.abbs.com.cn/pic/2026/demo.jpg");
  assert.equal(info.comments.length, 0);
  assert.equal(info.url, url);
}
assert.equal(mounted.read(doc, new URL("https://abbs.com.cn/books/read.php")), null, "缺 recid 时不应生成剪藏");
assert.equal(mounted.read({ ...doc, querySelector: () => null }, new URL("https://abbs.com.cn/books/read.php?recid=1")), null, "非共用模板不应生成剪藏");

rawImage = "javascript:alert(1)";
const unsafe = mounted.read(doc, new URL("https://abbs.com.cn/news/read.php?recid=1"));
assert.equal(unsafe.images[0].url, "", "非 HTTP(S) 图片地址必须丢弃");
console.log("✓ ABBS news / report / topic / books / dialogue / jzs / media 文章抽取与安全图片地址全部通过");
