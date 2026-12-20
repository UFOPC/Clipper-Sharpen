/* 公众号「图片消息」（type=9 / .share_content_page）离线端到端。
 *
 *   node test/e2e-wechat-picture.mjs
 *
 * 用内嵌的最小 DOM 伪装成 mp.weixin.qq.com 的文章 URL 打开，注入扩展脚本后
 * 点胶囊，只截获 downloadFiles 消息、不写下载目录。页面结构按 2026-12 真页裁剪：
 *   - 原图在 #page_top_area 的 .swiper_item[data-src] 上，内部 <img> 是水印小图；
 *   - 隐藏占位 #img_swiper_placeholder 里还有一份首图副本；
 *   - #js_content 里只有标题 + 说明，后面接着赞赏/专辑/修改时间等界面文案。
 * 断言：5 张原图按顺序全部抓到，排除水印小图与隐藏占位；说明文字在图之后；
 * 界面文案不进正文；标题/号名/日期/文件名正常。
 * 第二个用例去掉 #js_image_desc：图片消息可以没有说明文字，仍必须抓到全部原图。
 */
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PW_DEFAULT = "C:/Users/China/.workbuddy-ai/binaries/node/workspace/node_modules/playwright/index.js";
const pw = await import(pathToFileURL(path.resolve(process.env.PW || PW_DEFAULT)).href);
const { chromium } = pw.default ?? pw;
const EXT = process.env.EXT_DIR || path.resolve(".");
const EXE = process.env.PW_EXE || "C:/Users/China/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe";
const URL_UNDER_TEST = "https://mp.weixin.qq.com/s/MXBHlOlrUVPMnHCmthf_Ew";
const EXPECTED = [
  "https://mmbiz.qpic.cn/sz_mmbiz_jpg/PICaaaa1/0?wx_fmt=jpeg",
  "https://mmbiz.qpic.cn/sz_mmbiz_jpg/PICbbbb2/0?wx_fmt=jpeg",
  "https://mmbiz.qpic.cn/mmbiz_jpg/PICcccc3/0?wx_fmt=jpeg",
  "https://mmbiz.qpic.cn/sz_mmbiz_png/PICdddd4/0?wx_fmt=png",
  "https://mmbiz.qpic.cn/sz_mmbiz_jpg/PICeeee5/0?wx_fmt=jpeg",
];

const FIXTURE = [
  '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">',
  '<title>画分镜Skill，可绘制详细分镜。</title>',
  '<meta property="og:title" content="画分镜Skill，可绘制详细分镜。">',
  '<meta name="author" content="LeiGang"></head><body>',
  '<div id="js_article" class="share_content_page"><div class="share_content_page_columns">',
  '<div id="js_share_content_page_hd" class="share_content_page_hd"><div class="img_swiper_area">',
  '<div id="img_swiper_placeholder" class="share_media_swiper_placeholder" style="visibility:hidden">',
  '<div id="img_list" class="share_media"><div class="swiper_item"><div class="swiper_item_img">',
  '<img id="img_item_placeholder" src="https://mmbiz.qpic.cn/sz_mmbiz_jpg/PLACEHOLDER1/0?wxfrom=12&amp;wx_fmt=jpg">',
  '</div></div></div></div>',
  '<div id="page_top_area" class="page_top_area"><div class="share_media_swiper_wrp"><div class="share_media_swiper">',
  '<div class="share_media" role="img" aria-label="插图">',
  '<div class="swiper_item" data-src="https://mmbiz.qpic.cn/sz_mmbiz_jpg/PICaaaa1/0?wx_fmt=jpeg"><div class="swiper_item_img"><img src="https://mmbiz.qpic.cn/mmbiz_jpg/WATERMARK1/0?wx_fmt=jpeg"></div></div>',
  '<div class="swiper_item" data-src="https://mmbiz.qpic.cn/sz_mmbiz_jpg/PICbbbb2/0?wx_fmt=jpeg"><div class="swiper_item_img"><img src="https://mmbiz.qpic.cn/mmbiz_jpg/WATERMARK2/0?wx_fmt=jpeg"></div></div>',
  '<div class="swiper_item" data-src="https://mmbiz.qpic.cn/mmbiz_jpg/PICcccc3/0?wx_fmt=jpeg"><div class="swiper_item_img"><img src="https://mmbiz.qpic.cn/mmbiz_jpg/WATERMARK3/0?wx_fmt=jpeg"></div></div>',
  '<div class="swiper_item" data-src="https://mmbiz.qpic.cn/sz_mmbiz_png/PICdddd4/0?wx_fmt=png"><div class="swiper_item_img"><img src="https://mmbiz.qpic.cn/mmbiz_jpg/WATERMARK4/0?wx_fmt=jpeg"></div></div>',
  '<div class="swiper_item" data-src="https://mmbiz.qpic.cn/sz_mmbiz_jpg/PICeeee5/0?wx_fmt=jpeg"><div class="swiper_item_img"><img src="https://mmbiz.qpic.cn/mmbiz_jpg/WATERMARK5/0?wx_fmt=jpeg"></div></div>',
  '</div></div></div></div></div></div>',
  '<div id="js_base_container" class="share_content_page_bd"><div id="js_content_container"><div id="js_article_content"><div id="js_content">',
  '<div id="js_image_content" class="image_content">',
  '<h1 class="rich_media_title">画分镜Skill，可绘制详细分镜。</h1>',
  '<p id="js_image_desc" class="share_notice js_underline_content">把剧本拆解为可拍摄、可绘制的详细分镜，覆盖五种分镜文法与八种视觉画风。<br><span class="wx_english_text_left">由剧本创作 skill 谱系延伸而来，遵循 skill 目录与格式规范。</span></p>',
  '<div class="reward_area"><p><span>微信扫一扫赞赏作者</span><strong>微信扫一扫赞赏作者</strong></p><a role="button">钟意作者</a></div>',
  '<div class="album_con"><span class="album_tag_pre">收录于</span><span class="album_tag_name">影视类skill</span></div>',
  '<div class="rich_media_meta_list"><span id="js_ip_wording">陕西</span><span id="publish_time">10月17日</span><span id="modify_time">2026年11月30日</span></div>',
  '</div></div></div></div>',
  '<div class="rich_media_area_extra"><div id="js_wx_follow_nickname"><span class="nickNameSpan">剧析</span></div></div>',
  '</div></div></div></div></body></html>',
].join("\n");
const URL_NO_DESC = "https://mp.weixin.qq.com/s/NoDescPicturePost01";

function stubChrome() {
  window.__SENT = [];
  window.__STORE = {};
  window.chrome = {
    runtime: {
      getURL: (p) => location.origin + "/" + p,
      sendMessage: async (msg) => { window.__SENT.push(msg); return { ok: true }; },
    },
    storage: { local: { get: (keys, cb) => cb(window.__STORE || {}), set: () => {} } },
  };
}

const browser = await chromium.launch({ executablePath: EXE, headless: true });
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route("**/*", (route) => {
    if (route.request().url() === URL_UNDER_TEST) {
      return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: FIXTURE });
    }
    return route.abort();
  });
  await page.addInitScript(stubChrome);
  await page.goto(URL_UNDER_TEST, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForSelector("#js_image_desc", { timeout: 10000 });

  await page.addScriptTag({ path: path.join(EXT, "js/rn-format.js") });
  await page.addScriptTag({ path: path.join(EXT, "content/dom-to-md.js") });
  await page.addScriptTag({ path: path.join(EXT, "content/wechat.js") });
  await page.waitForSelector(".xhx-dz-btn", { timeout: 10000 });

  const hint = await page.evaluate(() => {
    document.querySelector(".xhx-dz-dock").dispatchEvent(new MouseEvent("mouseenter"));
    return document.querySelector(".xhx-dz-key .cnt")?.textContent;
  });
  assert.equal(hint, "5 张", "面板提示应显示 5 张（不含隐藏占位与水印图）");

  await page.evaluate(() => document.querySelector(".xhx-dz-btn").click());
  await page.waitForFunction(() => window.__SENT.length > 0, null, { timeout: 10000 });
  const sent = await page.evaluate(() => window.__SENT);
  const files = sent.find((m) => m.type === "downloadFiles")?.data.files || [];
  const md = files.find((f) => f.mime === "text/markdown");
  const media = files.filter((f) => f.url);
  assert.ok(md, "必须产出 markdown");

  assert.equal(media.length, 5, "5 张原图必须全部登记下载");
  assert.deepEqual(media.map((f) => f.url), EXPECTED, "按轮播顺序取 data-src 原图，不取内部水印小图");
  assert.ok(media.every((f) => !/WATERMARK|PLACEHOLDER/.test(f.url)), "不得混入水印小图或隐藏占位首图");
  for (let i = 0; i < media.length; i++) {
    const ext = i === 3 ? "png" : "jpg";
    assert.match(media[i].filename, new RegExp("/images/\\d{4}\\.10\\.17_画分镜Skill，可绘制详细分镜。-0" + (i + 1) + "\\." + ext + "$"), "图片命名 " + (i + 1));
  }
  assert.match(md.filename, /^Clipper\/画分镜Skill，可绘制详细分镜。\/\d{4}\.10\.17_画分镜Skill，可绘制详细分镜。_剧析\.md$/, "md 路径要用标题/日期/号名");
  assert.match(md.text, /^---\n来源: 微信公众号\n作者: 剧析\n/, "frontmatter 作者取页面号名");
  assert.match(md.text, /时间: \d{4}-10-17_00:00:00/, "只有月日的发布日期要补上推断年份");
  assert.equal((md.text.match(/!\[[^\]]*\]\(/g) || []).length, 5, "正文引用数 == 媒体数");
  const refs = [...md.text.matchAll(/^!\[(\d+)\]\(([^)]+)\)$/gm)];
  assert.deepEqual(refs.map((m) => m[1]), ["1", "2", "3", "4", "5"], "引用编号按顺序 1..5");
  for (let i = 0; i < refs.length; i++) {
    const name = media[i].filename.split("/").pop();
    assert.ok(refs[i][2].endsWith("/" + name), "引用 #" + (i + 1) + " 指向对应媒体文件");
  }
  const descAt = md.text.indexOf("把剧本拆解为可拍摄");
  const imgAt = md.text.indexOf("![1]");
  assert.ok(imgAt > 0 && descAt > imgAt, "图片列表在说明文字之前（页面顺序：图在上、文在下）");
  assert.ok(md.text.includes("由剧本创作 skill 谱系延伸而来，遵循 skill 目录与格式规范。"), "<br> 后的说明要保留");
  assert.ok(!/微信扫一扫赞赏作者|钟意作者|收录于|影视类skill|已修改|陕西/.test(md.text), "赞赏/专辑/修改时间/IP 等界面文案不得进正文");
  const h1 = md.text.split("\n").filter((line) => line.startsWith("# "));
  assert.deepEqual(h1, ["# 画分镜Skill，可绘制详细分镜。"], "正文只有一个 H1 标题");

  console.log("md", md.filename);
  console.log("图片", media.length, "张，全部为 data-src 原图");

  /* 无说明的图片消息：没有 #js_image_desc，仍必须按 #js_image_content 认出来 */
  const noDescHtml = FIXTURE.replace(/<p id="js_image_desc"[\s\S]*?<\/p>/, "");
  assert.ok(!noDescHtml.includes("js_image_desc"), "用例构造：已去掉说明段");
  const page2 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page2.route("**/*", (route) => {
    if (route.request().url() === URL_NO_DESC) {
      return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: noDescHtml });
    }
    return route.abort();
  });
  await page2.addInitScript(stubChrome);
  await page2.goto(URL_NO_DESC, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page2.waitForSelector("#js_image_content", { timeout: 10000 });
  assert.equal(await page2.locator("#js_image_desc").count(), 0, "用例构造：页面没有说明段");

  await page2.addScriptTag({ path: path.join(EXT, "js/rn-format.js") });
  await page2.addScriptTag({ path: path.join(EXT, "content/dom-to-md.js") });
  await page2.addScriptTag({ path: path.join(EXT, "content/wechat.js") });
  await page2.waitForSelector(".xhx-dz-btn", { timeout: 10000 });
  const hint2 = await page2.evaluate(() => {
    document.querySelector(".xhx-dz-dock").dispatchEvent(new MouseEvent("mouseenter"));
    return document.querySelector(".xhx-dz-key .cnt")?.textContent;
  });
  assert.equal(hint2, "5 张", "无说明时面板仍应提示 5 张");

  await page2.evaluate(() => document.querySelector(".xhx-dz-btn").click());
  await page2.waitForFunction(() => window.__SENT.length > 0, null, { timeout: 10000 });
  const sent2 = await page2.evaluate(() => window.__SENT);
  const files2 = sent2.find((m) => m.type === "downloadFiles")?.data.files || [];
  const md2 = files2.find((f) => f.mime === "text/markdown");
  const media2 = files2.filter((f) => f.url);
  assert.ok(md2, "无说明时也必须产出 markdown");
  assert.equal(media2.length, 5, "无说明时 5 张原图也必须全部登记下载");
  assert.deepEqual(media2.map((f) => f.url), EXPECTED, "无说明时仍按轮播顺序取 data-src 原图");
  assert.equal((md2.text.match(/!\[[^\]]*\]\(/g) || []).length, 5, "无说明时正文引用数 == 媒体数");
  const h12 = md2.text.split("\n").filter((line) => line.startsWith("# "));
  assert.deepEqual(h12, ["# 画分镜Skill，可绘制详细分镜。"], "无说明时仍只有一个 H1 标题");
  assert.ok(!/微信扫一扫赞赏作者|钟意作者|收录于|影视类skill|已修改|陕西/.test(md2.text), "无说明时界面文案也不得进正文");
  await page2.close();

  console.log("无说明图片消息", media2.length, "张，全部为 data-src 原图");
  console.log("✓ 公众号图片消息端到端通过");
} catch (error) {
  failed = true;
  console.error("✗ " + (error.message || error).split("\n")[0]);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
