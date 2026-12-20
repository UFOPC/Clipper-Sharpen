/* 今日头条离线端到端（快照不入库，和 xiachufang / douban 一样自己保存页面）。
 *
 *   node test/e2e-toutiao-snapshot.mjs
 *
 * 把 test/fixtures/toutiao-*.html 伪装成真实 URL 打开（location 与线上一致），
 * 注入扩展的 content 脚本，悬停胶囊后点「正文」，只截获 downloadFiles 消息、不写下载目录。
 * 断言：
 *   六份快照（桌面/移动 × 微头条 / 带图带视频文章 / 纯文字文章）都能出胶囊并产出 Markdown；
 *   来源 / 作者 / 时间 / 链接 / 类型 / tags 与正文长度；
 *   图数：微头条 15、带图文章 3、纯文字 0；引用数 == 下发媒体数，无残留占位符；
 *   图片 URL 是带 x-signature 的头条图床地址，不剥 tplv、不改成 http；
 *   视频播放器控件（重播/暂停/00:04）与图注噪音不进正文；带视频文章留一句未下载视频的说明。
 *
 * 快照来源：2026-12 用 Playwright 打开真实页面后 page.content() 保存，脚本已剥掉外链，
 * 页面脚本不会在离线里执行；缺快照时跳过并给出提示（退出码 0）。
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PW_DEFAULT = "C:/Users/China/.workbuddy-ai/binaries/node/workspace/node_modules/playwright/index.js";
const pw = await import(pathToFileURL(path.resolve(process.env.PW || PW_DEFAULT)).href);
const { chromium } = pw.default ?? pw;
const EXT = process.env.EXT_DIR || path.resolve(".");
const EXE = process.env.PW_EXE || "C:/Users/China/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe";

const CASES = [
  {
    name: "微头条桌面分享链",
    file: "toutiao-w-desktop.html",
    url: "https://www.toutiao.com/w/1880970381180044/?app=news_article&timestamp=1796792634&use_new_style=1&share_did=MS4wLjACAAAA&share_uid=MS4wLjABAAAA&origin=Wechat&source=m_redirect",
    canonical: "https://www.toutiao.com/w/1880970381180044/",
    title: "《滕王阁序》拼音校正版·下半篇｜时运不齐，命途多舛",
    nick: "门前看日落",
    stamp: "2026-11-05_06:59:00",
    images: 15,
    hasVideo: false,
  },
  {
    name: "微头条移动分享链",
    file: "toutiao-w-mobile.html",
    url: "https://m.toutiao.com/w/1880970381180044/",
    canonical: "https://www.toutiao.com/w/1880970381180044/",
    title: "《滕王阁序》拼音校正版·下半篇｜时运不齐，命途多舛",
    nick: "门前看日落",
    stamp: "2026-11-05_06:59:00",
    images: 15,
    hasVideo: false,
  },
  {
    name: "带图带视频文章桌面",
    file: "toutiao-article-desktop.html",
    url: "https://www.toutiao.com/article/7719866331297841679/",
    canonical: "https://www.toutiao.com/article/7719866331297841679/",
    title: "一座黄梅城 满城戏中人",
    nick: "新华社",
    stamp: "2026-12-16_19:44:19",
    images: 3,
    hasVideo: true,
  },
  {
    name: "带图带视频文章移动",
    file: "toutiao-article-mobile.html",
    url: "https://m.toutiao.com/article/7719866331297841679/",
    canonical: "https://www.toutiao.com/article/7719866331297841679/",
    title: "一座黄梅城 满城戏中人",
    nick: "新华社",
    stamp: "2026-12-16_19:44:19",
    images: 3,
    hasVideo: true,
  },
  {
    name: "纯文字文章桌面",
    file: "toutiao-article-text-desktop.html",
    url: "https://www.toutiao.com/article/7719839651477652011/",
    canonical: "https://www.toutiao.com/article/7719839651477652011/",
    title: "习近平对高校思想政治工作作出重要指示强调 实施新时代立德树人工程 努力培养合格的社会主义建设者和接班人 丁薛祥出席全国高校思想政治工作会议并讲话",
    nick: "新华社",
    stamp: "2026-12-16_18:00:42",
    images: 0,
    hasVideo: false,
  },
  {
    name: "纯文字文章移动",
    file: "toutiao-article-text-mobile.html",
    url: "https://m.toutiao.com/article/7719839651477652011/",
    canonical: "https://www.toutiao.com/article/7719839651477652011/",
    title: "习近平对高校思想政治工作作出重要指示强调 实施新时代立德树人工程 努力培养合格的社会主义建设者和接班人 丁薛祥出席全国高校思想政治工作会议并讲话",
    nick: "新华社",
    stamp: "2026-12-16_18:00:42",
    images: 0,
    hasVideo: false,
  },
];

const results = [];
const check = (name, cond) => {
  console.log((cond ? "  PASS  " : "  FAIL  ") + name);
  if (!cond) results.push(name);
};

const missing = CASES.filter((item) => !fs.existsSync(path.join(EXT, "test/fixtures", item.file)));
if (missing.length) {
  console.log("跳过：缺少快照 " + missing.map((item) => item.file).join(", ") + "（放回 test/fixtures/ 后重跑）");
  process.exit(0);
}

const browser = await chromium.launch({ executablePath: EXE, headless: true });
try {
  for (const item of CASES) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.addInitScript(() => {
      window.__SENT = [];
      window.chrome = {
        runtime: {
          getURL: (p) => location.origin + "/" + p,
          sendMessage: async (msg) => {
            window.__SENT.push(msg);
            if (msg?.type === "fetchMedia") {
              window.__MEDIA_URLS = window.__MEDIA_URLS || [];
              window.__MEDIA_URLS.push(msg.data.url);
              return { ok: true, type: "image/jpeg", base64: "AAAA" };
            }
            const files = msg?.data?.files || [];
            return { done: files.length, failed: [], cancelled: false };
          },
        },
        storage: { local: { get: (keys, cb) => cb({}), set: () => {} } },
      };
    });
    await page.route("**/*", (route) => {
      if (route.request().url() === item.url) {
        return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: fs.readFileSync(path.join(EXT, "test/fixtures", item.file), "utf8") });
      }
      return route.abort();
    });
    await page.goto(item.url, { waitUntil: "domcontentloaded", timeout: 45000 });
    for (const file of ["content/discuz.css", "js/rn-format.js", "content/dom-to-md.js", "content/clip-common.js", "content/toutiao.js"]) {
      if (file.endsWith(".css")) await page.addStyleTag({ path: path.join(EXT, file) });
      else await page.addScriptTag({ path: path.join(EXT, file) });
    }
    const dock = '.xhx-dz-dock[data-xhx-site="toutiao"]';
    await page.waitForSelector(dock + " .xhx-dz-btn", { timeout: 10000 });
    await page.hover(dock);
    const count = (await page.textContent(dock + " .xhx-dz-key .cnt")).trim();
    await page.click(dock + ' .xhx-dz-go[data-comments="0"]');
    await page.waitForFunction(
      () => window.__SENT.some((m) => m.type === "downloadFiles" && (m.data?.files || []).some((f) => f.mime === "text/markdown")),
      null,
      { timeout: 20000 }
    );
    await page.waitForTimeout(300);

    const files = await page.evaluate(() => window.__SENT.filter((m) => m.type === "downloadFiles").flatMap((m) => m.data.files));
    const media = files.filter((f) => f.url);
    const md = files.find((f) => f.mime === "text/markdown");
    if (!md) { check(item.name + " 产出 Markdown", false); await page.close(); continue; }
    const text = md.text;
    const refs = text.match(/!\[\d+\]\(/g) || [];
    const mediaUrls = await page.evaluate(() => [...new Set(window.__MEDIA_URLS || [])]);
    const hasCommentsButton = await page.locator(dock + ' .xhx-dz-go[data-comments="1"]').count();

    check(`${item.name}：胶囊计数 = ${item.images}`, count === (item.images ? `${item.images} 张图` : "无"));
    check(`${item.name}：无「正文+回复」按钮`, hasCommentsButton === 0);
    check(`${item.name}：来源 / 作者 / 时间`, text.startsWith(`---\n来源: 今日头条\n作者: ${item.nick}\n时间: ${item.stamp}\n类型: 图文\n链接: ${item.canonical}\n`));
    check(`${item.name}：标题是正文真标题（不是隐藏 h1）`, text.includes(`\n# ${item.title}\n`));
    check(`${item.name}：图片数 = ${item.images}`, media.length === item.images && refs.length === item.images);
    check(`${item.name}：无未替换占位符`, !text.includes("\u0000") && !text.includes("\u0001"));
    check(`${item.name}：无页面脚本报错`, pageErrors.length === 0);
    if (item.images) {
      /* 下发到 downloadFiles 的 media.url 是 fetchMedia 回来后的 data: URL；
       * 原始签名地址看 fetchMedia 请求本身（window.__MEDIA_URLS）。 */
      check(`${item.name}：图片全部走带签名的头条图床（https，保留 tplv 与 x-signature）`,
        mediaUrls.length === item.images &&
        mediaUrls.every((url) => /^https:\/\/p3-sign\.toutiaoimg\.com\/tos-cn-/.test(url) && /x-signature=/.test(url) && /~tplv-/.test(url)));
      check(`${item.name}：后台收到了对应的 fetchMedia 取图请求`, mediaUrls.length === item.images);
      check(`${item.name}：图片落在 images/ 且文件名与引用一致`, media.every((f) => f.filename.includes("/images/")) &&
        refs.length === (text.match(/!\[\d+\]\(\.\/images\//g) || []).length);
    }
    if (item.hasVideo) {
      check(`${item.name}：播放器控件与图注噪音不进正文`, !/00:04|重播|暂停|打开今日头条查看|点击查看完整内容/.test(text));
      check(`${item.name}：留了「正文视频未下载」说明`, text.includes("视频") && text.includes("未下载视频"));
      check(`${item.name}：正文段落保留`, text.includes("黄梅戏文化传承与发展思客会") && text.includes("记者：周牧"));
    } else if (item.url.includes("/w/")) {
      check(`${item.name}：话题标签进 frontmatter 并从正文话题形式去掉`, text.includes('  - "滕王阁序"\n') && text.includes('  - "王勃"\n'));
      check(`${item.name}：正文首段与末段存在`, text.includes("接上篇，《滕王阁序》下半篇来了。") && text.includes("欢迎评论区交流"));
      check(`${item.name}：移动版图注噪音不进正文`, !text.includes("打开今日头条查看图片详情"));
      check(`${item.name}：作者名/关注按钮/时间不混进正文`, !/\n门前看日落\n|\n关注\n|\n2026-11-05 06:59\n/.test(text));
    } else {
      check(`${item.name}：正文长度 ≥ 1000 字且首尾完整`, text.length > 1000 && text.includes("新华社北京12月16日电") && text.includes("（完）"));
    }
    console.log(`    md=${md.filename}`);
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(results.length ? `\n✗ ${results.length} 项未通过：\n  ${results.join("\n  ")}` : "\n✓ 今日头条六份快照全部通过");
process.exit(results.length ? 1 : 0);
