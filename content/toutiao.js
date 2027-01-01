/* 今日头条（toutiao.com）图文文章 / 微头条适配
 *
 * 模板（2026-12 实测，桌面 + m.toutiao.com 微信分享链）：
 *   微头条 /w/<id>/
 *     桌面  .wtt-content 里：.author-info .name + .time；正文是 .weitoutiao-html，
 *           配图在同级 .image-list > img.weitoutiao-img。页面上的 h1 是隐藏短词，不能当标题。
 *     移动  .weitoutiao-wrapper 里：.author-info-name + .author-info-desc；
 *           正文 .weitoutiao-content（话题是 <a>）；配图在 .image-list 的 [role=img]，
 *           图片常写在 background-image，图注是「打开今日头条查看图片详情」这类噪音。
 *   图文文章 /article/<id>/
 *     桌面  .article-content 里 h1 + .article-meta（时间、作者 .name）；正文 article.tt-article-content
 *     移动  h1.article__title + .author-name + .publish-time；正文 article.syl-article-base
 *     时间优先取 JSON-LD NewsArticle.datePublished（绝对时间；移动 DOM 只有「2小时前」）。
 *
 * 正文图片：桌面文章 <figure><img>，src/data-src 带 x-signature，懒加载时 src 是 data: 占位，
 * 必须回退取 data-src；移动微头条的 <img> 可能是 tplv-shrink 转码地址。签名参数原样保留，
 * 去掉任何一段都会 403。拿字节交给后台 fetchMedia（白名单里放行 *.toutiaoimg.com），
 * 不在正文里写直链，拿不到就按 clip-common 的缺图注记处理。
 *
 * 正文里的 .tt-video-box 是播放器外壳（含 xgplayer 控件），不是配图，整块跳过；
 * 本适配只收正文 + 图片，不抓评论、不翻页、不碰推荐流。
 */
(() => {
  const MATCH = /^\/(?:w|article)\/(\d+)\/?$/;
  const squash = globalThis.__XHX_DOM.squash;
  const MAX_IMAGES = 300;
  const IMAGE_HOST = /(?:^|\.)toutiaoimg\.com$/i;
  /* 播放器控件文本（时长、重播、暂停）与微头条的折叠/图注浮层——都不是正文。 */
  const NOISE_CLASS = /\b(?:tt-video-box|xgplayer|xg-bar|xg-prompt|xg-error|xg-enter|xg-loading|xg-start|xg-replay|xg-poster|xg-controls|xg-trigger|pgc-img-caption|content-shadow|toggle-button-container|arrow-container)\b/;
  const NOISE_TAG = /^XG-/;

  function abs(raw, base) {
    const value = String(raw || "").trim();
    if (!value) return "";
    try {
      const url = new URL(value.startsWith("//") ? "https:" + value : value, base);
      return /^https?:$/.test(url.protocol) ? url.href : "";
    } catch (error) { return ""; }
  }

  function meta(doc, name) {
    const el = doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`);
    return squash(el && (el.getAttribute("content") || ""));
  }

  function ldNewsArticle(doc) {
    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const data = JSON.parse(script.textContent || "");
        for (const node of Array.isArray(data) ? data : [data]) {
          if (node && /^(?:NewsArticle|Article)$/.test(String(node["@type"] || ""))) return node;
        }
      } catch (error) { /* 页面里有的 script 不是合法 JSON */ }
    }
    return {};
  }

  function parseTime(text) {
    const raw = squash(text);
    /* ISO 8601（含 T 与 Z / ±HH:MM 偏移）交给 Date.parse，不能按本地时区重建，
     * 否则 UTC 或 +08:00 的绝对时间在不同时区的用户那里会被整体平移。 */
    if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
      const iso = Date.parse(raw);
      return Number.isFinite(iso) ? iso : 0;
    }
    const full = /(\d{4})-(\d{1,2})-(\d{1,2})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(raw);
    if (full) {
      return new Date(+full[1], +full[2] - 1, +full[3], full[4] ? +full[4] : 0, full[5] ? +full[5] : 0, full[6] ? +full[6] : 0).getTime();
    }
    const iso = Date.parse(raw);
    return Number.isFinite(iso) ? iso : 0;
  }

  /* 微头条没有独立标题：用正文第一行（去掉行首 #），最多 40 个码点。 */
  function deriveTitle(body, id) {
    const first = squash(String(body || "").split("\n").find((line) => squash(line).replace(/^[#＃\s]+/, "")) || "");
    const clean = first.replace(/^[#＃\s]+/, "");
    if (!clean) return `今日头条_${id}`;
    const chars = [...clean];
    return chars.length > 40 ? chars.slice(0, 40).join("") : clean;
  }

  function imageUrl(img, loc) {
    const raw = img.getAttribute("data-src") || img.getAttribute("data-original") || img.getAttribute("src") || "";
    if (!raw || /^data:/i.test(raw)) return "";
    const url = abs(raw, loc.href);
    if (!url) return "";
    try {
      return IMAGE_HOST.test(new URL(url).hostname) ? url : "";
    } catch (error) { return ""; }
  }

  function backgroundImage(el, loc) {
    const style = el.getAttribute("style") || "";
    const m = /background-image\s*:\s*url\(\s*["']?([^"')]+)["']?\s*\)/i.exec(style);
    if (!m) return "";
    const url = abs(m[1], loc.href);
    try {
      return url && IMAGE_HOST.test(new URL(url).hostname) ? url : "";
    } catch (error) { return ""; }
  }

  /* 同一张图的签名 query 可能不同（响应式/懒加载各签一次）；按对象路径去重。 */
  function mediaKey(url) {
    try {
      const pathname = new URL(url).pathname;
      return pathname.split("~")[0];
    } catch (error) { return url; }
  }

  /* 用共享 walker 序列化正文块。用 walkWith 而不是 walk：这里不需要外链，
   * 头条正文里的 #话题 是站内跳转，写成 markdown 链接只会留下 slug 广告。
   * 图片走 walkWith 的默认占位符（\u0000N\u0000），索引与返回的 images 一致。 */
  function walkText(root, loc) {
    const result = globalThis.__XHX_DOM.walkWith(root, {
      base: loc.href,
      inline: true,
      heading: "full",
      hr: true,
      link: null,
      normalize: "strip",
      skip(node) {
        const cls = typeof node.className === "string" ? node.className : "";
        return NOISE_CLASS.test(cls) || NOISE_TAG.test(String(node.tagName || ""));
      },
      imageUrl: (img) => imageUrl(img, loc),
    });
    return { body: result.text, images: result.images };
  }

  /* 微头条的配图不在正文块里，统一排在正文之后：既要用原始顺序，
   * 又要和 walker 已经收下的图（万一正文里也有）去重。 */
  function appendImages(body, images, root, loc) {
    const seen = new Set(images.map(mediaKey));
    const add = (url) => {
      if (!url) return false;
      const key = mediaKey(url);
      if (!key || seen.has(key) || images.length >= MAX_IMAGES) return false;
      seen.add(key);
      images.push(url);
      return true;
    };
    let tail = "";
    const append = (url) => {
      if (!add(url)) return;
      tail += `\n\n\u0000${images.length - 1}\u0000`;
    };
    const list = root.querySelector(".image-list");
    if (list) {
      /* 移动版每张图外面是 [role=img] 盒子，有 <img> 用它，没有才回退 background-image。
       * 桌面版是 .image-list > img.weitoutiao-img。 */
      const boxes = [...list.querySelectorAll("[role='img']")];
      for (const box of boxes) {
        const img = box.querySelector("img");
        const built = img && imageUrl(img, loc);
        append(built || backgroundImage(box, loc));
      }
      for (const img of list.querySelectorAll("img")) {
        if (!img.closest("[role='img']")) append(imageUrl(img, loc));
      }
    }
    return body + tail;
  }

  function hashtags(body) {
    const tags = [];
    for (const m of String(body || "").matchAll(/[#＃]([^\s#＃]+)/g)) {
      const tag = squash(m[1]);
      if (tag && !tags.includes(tag) && tags.length < 12) tags.push(tag);
    }
    return tags;
  }

  function readWtt(doc, loc, id) {
    const desktop = doc.querySelector(".wtt-content");
    if (desktop) {
      const textRoot = desktop.querySelector(".weitoutiao-html");
      if (!textRoot) return null;
      const walked = walkText(textRoot, loc);
      const body = appendImages(walked.body, walked.images, desktop, loc);
      return {
        id,
        kind: "wtt",
        hasComments: false,
        title: deriveTitle(walked.body, id),
        nick: squash(desktop.querySelector(".author-info .name")?.textContent),
        time: parseTime(desktop.querySelector(".author-info .time")?.textContent) || Date.now(),
        body,
        images: walked.images,
        comments: [],
        tags: hashtags(walked.body),
        url: `https://www.toutiao.com/w/${id}/`,
        warnings: [],
      };
    }

    const mobile = doc.querySelector(".weitoutiao-wrapper");
    const textRoot = mobile && mobile.querySelector(".weitoutiao-content");
    if (!textRoot) return null;
    const walked = walkText(textRoot, loc);
    const body = appendImages(walked.body, walked.images, mobile, loc);
    return {
      id,
      kind: "wtt",
      hasComments: false,
      title: deriveTitle(walked.body, id),
      nick: squash(mobile.querySelector(".author-info-name")?.textContent),
      time: parseTime(mobile.querySelector(".author-info-desc")?.textContent) || Date.now(),
      body,
      images: walked.images,
      comments: [],
      tags: hashtags(walked.body),
      url: `https://www.toutiao.com/w/${id}/`,
      warnings: [],
    };
  }

  function readArticle(doc, loc, id) {
    const root = doc.querySelector("article.tt-article-content, article.syl-article-base");
    if (!root) return null;
    const data = ldNewsArticle(doc);
    const title =
      squash(doc.querySelector("h1.article__title")?.textContent) ||
      squash(doc.querySelector(".article-content h1")?.textContent) ||
      squash(doc.querySelector("h1")?.textContent) ||
      squash(meta(doc, "og:title")).replace(/\s*-\s*今日头条\s*$/, "");
    const authorNode = doc.querySelector(".article-meta .name a, .article-meta .name, .author-name");
    const nick = squash(authorNode?.textContent) ||
      squash(data.author && (typeof data.author === "object" ? data.author.name : data.author));
    const time =
      parseTime(data.datePublished || "") ||
      parseTime(doc.querySelector(".article-meta span")?.textContent || "") ||
      parseTime(doc.querySelector(".publish-time")?.textContent || "");
    const walked = walkText(root, loc);
    const warnings = [];
    const videos = root.querySelectorAll(".tt-video-box").length;
    if (videos) warnings.push(`正文含 ${videos} 个视频播放器，本次只保存图文与图片，未下载视频。`);
    return {
      id,
      kind: "article",
      hasComments: false,
      title: title || `今日头条_${id}`,
      nick,
      time: time || Date.now(),
      body: walked.body,
      images: walked.images,
      comments: [],
      tags: hashtags(walked.body),
      url: `https://www.toutiao.com/article/${id}/`,
      warnings,
    };
  }

  function read(doc, loc) {
    const m = MATCH.exec(loc.pathname);
    if (!m) return null;
    return loc.pathname.startsWith("/w/") ? readWtt(doc, loc, m[1]) : readArticle(doc, loc, m[1]);
  }

  globalThis.__XHX_CLIP.mount({
    key: "toutiao",
    source: "今日头条",
    match: MATCH,
    read,
    comments: false,
    fetchMedia: true,
  });
})();
