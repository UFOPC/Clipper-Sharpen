/* 微信公众号（mp.weixin.qq.com/s/…）适配
 *
 * 落盘结构与其它站点一致，走 RN.layout()：
 *   目录   <标题>/
 *   文件   YYYY.MM.DD_<标题>_<公众号名>.md
 *   图片   images/<…>-01.png
 *   视频   media/<…>-01.mp4
 *   引用   ![1](./images/…) / ![视频 1](./media/…)
 *   frontmatter  来源 / 作者 / 时间 / 类型 / 链接
 *
 * 结构要点（2026-12 实测，三套模板）：
 *   普通图文：标题 #activity-name、号名 #js_name、正文 #js_content、
 *             图片 <img data-src="https://mmbiz.qpic.cn/…">（src 是占位图）
 *   图片消息：.share_content_page > #page_top_area 轮播原图，每张挂在
 *             .swiper_item[data-src]；#js_content 只有 #js_image_content
 *             （h1.rich_media_title + #js_image_desc），没有正文图片
 *   视频型文章：.rich_media_area_primary.video_channel，标题 #js_video_page_title、
 *             视频播放器在 #js_mpvedio.mpvideo_wrp（正文区顶部，<video class="video_fill">），
 *             #js_content 只是分享简介 .share_notice_wrp（里面还塞了一大段内联脚本）。
 *             普通图文里嵌的视频则是 #js_content 内的 .js_mpvedio 容器，
 *             尾部 [id^="js_video_tail_panel"] / .video_tail_module 是噪声。
 *   时间  #publish_time 普通图文是「2026年3月25日 21:19」，图片消息/视频型只写「12月4日」
 *   图片防盗链  裸请求即 200（实测 612 KB image/png），不需要 Referer，也不需要抓字节再转存
 *   视频防盗链  mpvideo.qpic.cn 直链只在「公众号页面上下文」里放行（内容脚本 fetch 200/206）；
 *             后台 SW 直连时好时坏（实测同一 URL 一次 206、一次 403），chrome.downloads 直接
 *             下直链一律 SERVER_FORBIDDEN。所以视频先由内容脚本在页面上下文取成 Blob，
 *             默认目录把 blob: URL 交给 chrome.downloads，自选目录由后台 fetch 同一个
 *             blob: URL 流式写盘（SW 读页面 blob URL 实测 200）。不要改回直链下载。
 */
(() => {
  const RN = globalThis.__RN;
  if (!RN) return;
  /* 命名策略：默认识别 <标题>/ + images/ + 中文 frontmatter。
   * 页面若先加载了策略脚本（globalThis.__WX_NAMING），目录、图片名、引用写法、
   * md 文件名与 frontmatter 全部交给它，本文件只负责取数与拼装。 */
  const NAMING = globalThis.__WX_NAMING || null;
  if (!/^mp\.weixin\.qq\.com$/i.test(location.hostname)) return;
  const path = location.pathname.match(/^\/s\/?([\w-]+)?/);
  if (!path) return;
  if (document.querySelector(".xhx-dz-btn")) return;

  const PREFS_KEY = "wx-prefs";
  const prefs = { media: true, video: true };
  const MAX_IMAGES = 300;
  const BLOCK = new Set(["section", "p", "div", "blockquote", "ul", "ol", "li", "tr", "table", "figure", "figcaption", "pre"]);
  /* 视频与 iframe 不在这里丢：它们要先经 node 钩子换成视频占位（或计数后丢弃），
   * 否则整块 <video> 会连同直链一起被吞掉，视频型文章只剩简介。 */
  const DROP = /^(script|style|svg|mp-style-type|audio|source)$/;
  const VIDEO_BOX = ".js_mpvedio, [id^='js_mpvedio_wrapper'], .mp-video-player";
  const VIDEO_NOISE = "[id^='js_video_tail_panel'], .video_tail_module, .video_tail_module__hd";
  const VIDEO_PLAYER_IFRAME = /video_player_tmpl|mpvideo\.qpic\.cn/i;

  const squash = (s) => String(s || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();

  /* ---------------- 取数 ---------------- */

  function meta() {
    const title = squash(
      document.querySelector("#activity-name")?.textContent ||
      document.querySelector("#js_video_page_title")?.textContent ||
      document.querySelector("#js_image_content h1.rich_media_title")?.textContent ||
      document.querySelector('meta[property="og:title"]')?.content ||
      document.title.split(/[-_|]/)[0]
    );
    const account = squash(
      document.querySelector("#js_name")?.textContent ||
      document.querySelector("#js_wx_follow_nickname .nickNameSpan")?.textContent ||
      document.querySelector("#js_wx_follow_nickname")?.textContent ||
      document.querySelector(".video_profile_nickname")?.textContent
    );
    const published = squash(document.querySelector("#publish_time")?.textContent);
    const body = document.querySelector("#js_content");
    return { title, account, published, body };
  }

  function pubDate(text) {
    const s = String(text || "");
    let m = s.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    /* 图片消息/视频型只显示「12月4日」，当年文章不带年份。月日比今天还晚只能是去年，
     * 推回一年，避免跨年时把旧文章写成未来的日期。 */
    m = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (!m) return null;
    const now = new Date();
    const guess = new Date(now.getFullYear(), +m[1] - 1, +m[2]);
    return guess.getTime() > now.getTime() + 86400000
      ? new Date(now.getFullYear() - 1, +m[1] - 1, +m[2])
      : guess;
  }

  /* 扩展名从 URL 判：公众号图片是 <…>/sz_mmbiz_png/<hash>/640?wx_fmt=png&from=appmsg，
   * 路径里那段和 wx_fmt 都可信；两者都没有时退回 png（该站九成是 png）。 */
  function extOf(url) {
    try {
      const u = new URL(url);
      const fmt = u.searchParams.get("wx_fmt");
      if (fmt && /^[a-z]{2,5}$/i.test(fmt)) return "." + fmt.toLowerCase().replace("jpeg", "jpg");
      const seg = u.pathname.match(/(?:mmbiz|mblog)_([a-z]{2,5})\b/i);
      if (seg) return "." + seg[1].toLowerCase().replace("jpeg", "jpg");
      const tail = u.pathname.match(/\.([a-z0-9]{2,5})$/i);
      if (tail) return "." + tail[1].toLowerCase();
    } catch (e) {
      /* 落到默认值 */
    }
    return ".png";
  }

  function imageUrl(img) {
    const raw = img.getAttribute("data-src") || img.getAttribute("data-backsrc") || "";
    const url = /^https?:/i.test(raw) ? raw : "";
    if (url) return url;
    const src = img.getAttribute("src") || "";
    if (/^https?:\/\/mmbiz/i.test(src)) return src;
    return "";
  }

  /* 视频直链：<video> 起播后把 src 换成带 dis_k/dis_t 的 mpvideo 地址，只认 DOM 里
   * 当前这份（同页实时签发的才有效；HTML 内联的 mp_video_trans_info 是脏 token）。
   * 只接受 http(s) 的视频地址，避免把 blob:/空串登记成待下载文件。 */
  function videoUrlOf(node) {
    if (!node) return "";
    const source = node.querySelector ? node.querySelector("source[src]") : null;
    /* MSE 播放时 currentSrc 常是 blob:...，不能因此短路掉 <video src> 上的 mpvideo 直链。
     * 逐个候选挑第一个「协议 + 域名/扩展名」都合格的 http(s) 地址。 */
    const candidates = [node.currentSrc, node.getAttribute("src"), source && source.getAttribute("src")];
    for (const raw of candidates) {
      if (typeof raw !== "string" || !/^https?:\/\//i.test(raw)) continue;
      if (/mpvideo\.qpic\.cn|\.(?:mp4|m4v|mov|webm)(?:[?#]|$)/i.test(raw)) return raw;
    }
    return "";
  }

  /* 图片消息的原图地址。真正的轮播在 #page_top_area 里，每张图是一个带
   * data-src 的 .swiper_item；里面 <img src> 是带水印的小图，不是原图，不能取。
   * 隐藏的 #img_swiper_placeholder 里还有一份首图占位，必须跳过，
   * 否则同一张图会被登记两次。 */
  function pictureUrls() {
    const list = [];
    const seen = new Set();
    const items = document.querySelectorAll("#page_top_area .swiper_item[data-src], .share_content_page .swiper_item[data-src]");
    for (const item of items) {
      if (item.closest && item.closest("#img_swiper_placeholder")) continue;
      const raw = item.getAttribute("data-src") || "";
      if (!/^https?:\/\//i.test(raw) || seen.has(raw)) continue;
      seen.add(raw);
      list.push(raw);
    }
    return list;
  }

  /* 视频型文章（rich_media_area_primary.video_channel）的播放器不在 #js_content 里，
   * 而在正文区顶部 #js_mpvedio.mpvideo_wrp；#js_content 只是分享简介。 */
  function channelRoot() {
    return document.querySelector(".rich_media_area_primary.video_channel, .js_video_channel_container");
  }

  function channelVideos(channel) {
    const seen = new Set();
    const list = [];
    for (const node of channel.querySelectorAll("#js_mpvedio video, .js_video_channel_container video")) {
      if (seen.has(node)) continue;
      seen.add(node);
      list.push(node);
    }
    return list;
  }

  /* ---------------- 正文转 Markdown ---------------- */

  /* 正文转 Markdown。
   * 序列化本身在 dom-to-md.js——这里只声明公众号该用哪套规则：
   * 保留行首空格（正文靠它做缩进）、站内链接只留文字、列表项不补尾换行、
   * 每张图都要留引用（重复出现的图不省引用，只省下载）。
   * videoSlot(src) 由 build 传入：拿到直链返回 `![视频 N](./media/…)`，
   * 拿不到（懒加载还没起播 / 只有 iframe 播放器）传空串，由它计数并在文末注记。 */
  function toMarkdown(root, onImage, videoSlot) {
    const result = globalThis.__XHX_DOM.walkWith(root, {
      block: BLOCK,
      drop: DROP,
      list: { ordered: true, wrapBlock: false, trailing: false },
      quote: { blockquote: true, figcaption: false },
      inline: true,
      heading: "full",
      link: "wechat",
      base: location.href,
      normalize: "wechat",
      squashText: false,
      dedupeMedia: false,
      imageUrl,
      node(node, api, tag) {
        if (tag === "video") {
          const url = videoUrlOf(node);
          if (url) api.emit(url, "video", 0);
          else if (videoSlot) videoSlot("");
          return true;
        }
        if (tag === "iframe") {
          if (videoSlot && VIDEO_PLAYER_IFRAME.test(node.getAttribute("src") || "")) videoSlot("");
          return true;
        }
        if (typeof node.matches !== "function") return false;
        if (node.matches(VIDEO_NOISE)) return true;
        if (node.matches(VIDEO_BOX)) {
          const url = videoUrlOf(node.querySelector("video"));
          if (url) api.emit(url, "video", 0);
          else if (videoSlot) videoSlot("");
          return true;
        }
        return false;
      },
      onMedia(url, kind, api, index) {
        /* 媒体两侧各留一个空行——占位符是普通字符，这些换行会原样进 md。 */
        const md = kind === "video"
          ? (videoSlot ? videoSlot(url) : "")
          : ((onImage && onImage(url, index)) || "");
        return md ? "\n\n" + md + "\n\n" : "";
      },
    });
    return result.text;
  }

  /* ---------------- 落盘规划 ---------------- */

  function hash8(text) {
    let h = 0x811c9dc5;
    const s = String(text);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  }

  /* ---------------- 组装 ---------------- */

  /* blobs 是 run() 预取后的 { [视频直链]: { blobUrl } | { error } }：
   * 不传（单测/直调）时视频文件登记原始直链，不改变引用与计数。 */
  function build(options = prefs, blobs) {
    const { title, account, published, body } = meta();
    if (!body) throw new Error("找不到正文容器 #js_content");

    const url = location.href.split("#")[0];
    /* 只让稳定标识参与 hash：整串 query 里 scene / subscene / chksm 每次访问都可能变，
     * 全量喂进 hash8 会让同一篇文章在不同入口下得到两套 assets 文件名，
     * README 承诺的「同一篇文章多次剪藏得到同一个名字」就不成立了。
     * 四个参数一个都没有时退回路径：短码 /s/<code> 自身稳定，裸 /s 才回头看 query。 */
    const q = new URLSearchParams(location.search);
    const stable = ["__biz", "mid", "idx", "sn"]
      .map((k) => q.get(k) || "")
      .filter(Boolean)
      .join("&");
    const aid = hash8(stable || (location.pathname.length > 2 ? location.pathname : location.pathname + location.search));
    const date = pubDate(published);
    const timeMs = date ? date.getTime() : Date.now();
    const layout = RN.layout(title, account, timeMs);
    const dir = NAMING && NAMING.dir ? NAMING.dir({ layout, timeMs }) : layout.prefix;
    const mdName = NAMING && NAMING.md ? NAMING.md({ layout, title, dir }) : layout.md;

    const media = [];
    const byUrl = new Map();
    let truncatedImages = false;
    /* 类型决定于笔记本身有没有图，不随「跳过图片」变化：这里独立统计正文/轮播里出现的图。 */
    const imageSeen = new Set();
    let imageFound = 0;
    const countImage = (src, index) => {
      if (src && !imageSeen.has(src)) {
        imageSeen.add(src);
        imageFound++;
      }
      return onImage ? onImage(src, index) : "";
    };

    const onImage = options.media
      ? (src, index) => {
        if (byUrl.has(src)) {
          const cached = byUrl.get(src);
          const no = media.find((m) => m.url === src).no;
          return NAMING && NAMING.ref ? NAMING.ref({ no, path: cached }) : `![${no}](${RN.rel(cached)})`;
        }
        if (media.length >= MAX_IMAGES) {
          truncatedImages = true;
          return "";
        }
        const ext = extOf(src);
        const no = media.length + 1;
        const relPath = NAMING && NAMING.image
          ? NAMING.image({ layout, no, ext, src, index, aid })
          : RN.mediaPath(layout.mediaStem, no, ext);
        media.push({ url: src, no, path: relPath });
        byUrl.set(src, relPath);
        return NAMING && NAMING.ref ? NAMING.ref({ no, path: relPath }) : `![${no}](${RN.rel(relPath)})`;
      }
      : null;

    /* 视频：videos 只存真正要落盘的成功项（预取失败/未取到直链的不进 files、不留悬空引用），
     * videoFound + videoMissing 才是「这篇文章里有几段视频」，供类型判断与文末注记。 */
    const videos = [];
    const videoByUrl = new Map();
    const videoErrors = [];
    let videoFound = 0;
    let videoMissing = 0;
    const videoEnabled = options.video !== false;
    const videoSlot = (src) => {
      if (!src) {
        videoMissing++;
        return "";
      }
      /* 同一直链重复出现（成功或失败）只分配一次编号、只报一次错误，
       * 但保留每次引用的 Markdown 占位；避免 [A, A, B] 编号跳成 1/3 或失败数翻倍。 */
      const cached = videoByUrl.get(src);
      if (cached) {
        if (cached.error || cached.skipped) return "";
        return `![视频 ${cached.no}](${RN.rel(cached.path)})`;
      }
      /* 即使跳过视频下载，也要计入 videoFound，frontmatter 类型才反映笔记本身有视频。 */
      const no = ++videoFound;
      if (!videoEnabled) {
        videoByUrl.set(src, { skipped: true });
        return "";
      }
      const prepared = blobs && blobs[src];
      if (prepared && prepared.error) {
        videoErrors.push({ no, error: prepared.error });
        videoByUrl.set(src, { error: true });
        return "";
      }
      /* 已经预取过（blobs 有值）但这条 src 不在表里：播放器可能换了签名地址，
       * 直链在后台必 403，宁可省略引用并注记，不留悬空链接。 */
      if (blobs && !(prepared && prepared.blobUrl)) {
        videoErrors.push({ no, error: "未取到视频字节" });
        videoByUrl.set(src, { error: true });
        return "";
      }
      const relPath = NAMING && NAMING.video
        ? NAMING.video({ layout, no, ext: ".mp4", src, index: no - 1, aid })
        : RN.mediaPath(layout.mediaStem, no, ".mp4", true);
      const blobUrl = prepared && prepared.blobUrl ? prepared.blobUrl : "";
      videos.push({ url: src, no, path: relPath, fileUrl: blobUrl || src, pageBlob: !!blobUrl });
      videoByUrl.set(src, { no, path: relPath });
      return `![视频 ${no}](${RN.rel(relPath)})`;
    };

    /* 图片消息与普通图文是两套 DOM：
     * - 普通图文：正文全在 #js_content 里，按 DOM 顺序 walk；
     * - 图片消息：#js_image_content 里只有标题和（可能没有的）说明，#js_content 后面还接着
     *   赞赏、专辑、修改时间等界面文案；原图在顶部轮播的 .swiper_item[data-src]。
     *   因此只取说明段（没有说明就只取图），并把轮播里的原图按顺序写出来。
     *   注意判据必须是 #js_image_content：图片消息可以没有 #js_image_desc。 */
    const picture = !!body.querySelector("#js_image_content");
    const desc = body.querySelector("#js_image_desc");
    const channel = channelRoot();
    let markdown;
    if (picture) {
      const parts = [];
      let offset = 0;
      for (const src of pictureUrls()) {
        const md = countImage(src, offset++);
        if (md) parts.push(md);
      }
      if (desc) {
        const descOnImage = (src) => countImage(src, offset++);
        const text = toMarkdown(desc, descOnImage);
        if (text) parts.push(text);
      }
      markdown = parts.join("\n\n");
    } else {
      markdown = toMarkdown(body, countImage, videoSlot);
      if (channel) {
        const list = channelVideos(channel);
        const blocks = [];
        for (const node of list) {
          /* 频道容器与 #js_content 重叠时，正文已将这段视频序列化过，别重复引用/重复计数。 */
          if (typeof body.contains === "function" && body.contains(node)) continue;
          /* 无条件走 videoSlot：没有直链时它会计入 videoMissing，
           * 否则「未起播」的视频会被静默吞掉，类型与失败注记都不对。 */
          const md = videoSlot(videoUrlOf(node));
          if (md) blocks.push(md);
        }
        if (!list.length && channel.querySelector("#js_mpvedio, .js_mpvedio, video")) videoMissing++;
        markdown = [markdown, ...blocks.filter(Boolean)].filter(Boolean).join("\n\n");
      }
    }
    const files = media.map((item) => ({
      filename: dir + item.path,
      url: item.url,
    }));
    for (const item of videos) {
      const entry = { filename: dir + item.path, url: item.fileUrl };
      if (item.pageBlob) entry.pageBlob = true;
      files.push(entry);
    }

    const front = NAMING && NAMING.frontmatter
      ? NAMING.frontmatter({ title, account, published, url, timeMs, counts: { images: imageFound, videos: videoFound + videoMissing } })
      : RN.frontmatter({
        title,
        nick: account,
        timeMs,
        type: "normal",
        counts: { images: imageFound, videos: videoFound + videoMissing },
        noteId: aid,
        source: "微信公众号",
        url,
      });

    /* 策略自己负责标题层级时（例如 frontmatter 之后不再写 H1），把标题传下去。 */
    const parts = NAMING && NAMING.heading === false ? [front, ""] : [front, "", `# ${title}`, ""];
    parts.push(markdown, "");
    /* 超上限被丢掉的那批图必须在产物里说一声，否则 md 看起来完整、实际少一截。 */
    if (truncatedImages) parts.push(`> 已截断：仅保留前 ${MAX_IMAGES} 张图。`, "");
    const videoFailed = videoEnabled ? videoErrors.length + videoMissing : 0;
    if (videoFailed) {
      const count = videoFailed;
      const reasons = [...new Set(videoErrors.map((item) => item.error).concat(videoMissing ? ["未取到视频直链"] : []))];
      parts.push(`> 有 ${count} 个视频未能保存（${reasons.join("；")}），正文中已略去对应引用。`, "");
    }

    files.push({
      filename: mdName,
      text: parts.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n",
      mime: "text/markdown",
    });

    return {
      files,
      title,
      account,
      dir: dir.replace(/\/$/, ""),
      mediaCount: media.length,
      videoCount: videos.length,
      videoFailed,
      videoSources: videos.map((item) => item.url),
      chars: markdown.length,
    };
  }

  /* ---------------- 视频字节（页面上下文） ---------------- */

  /* 同一篇里重复出现同一直链只取一次。取失败带原因返回——调用方据此省略引用
   * 并在文末注记，不把必然 403 的直链留给下载器。 */
  async function cacheVideos(sources, onProgress) {
    const out = {};
    let done = 0;
    for (const src of sources) {
      if (out[src]) {
        done++;
        if (onProgress) onProgress(done, sources.length);
        continue;
      }
      const controller = new AbortController();
      let timer = null;
      const bumpIdle = () => {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), 30000);
      };
      try {
        bumpIdle();
        const response = await fetch(src, { credentials: "omit", headers: { Range: "bytes=0-" }, signal: controller.signal });
        if (response.status !== 200 && response.status !== 206) throw new Error("HTTP " + response.status);
        const type = String(response.headers.get("content-type") || "");
        if (type && !/^(?:video\/|application\/octet-stream)/i.test(type)) throw new Error("不是视频：" + type);
        const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;
        const declared = Number(response.headers.get("content-length") || 0);
        if (declared > MAX_VIDEO_BYTES) throw new Error("视频过大");
        /* 按读取进度重置 30s 空闲超时：大视频持续传输不应被总时长误杀，
         * 但连接卡死 30s 会立刻中止，避免按钮永久 busy。 */
        const reader = response.body && response.body.getReader ? response.body.getReader() : null;
        let blob;
        if (reader) {
          const chunks = [];
          let size = 0;
          try {
            while (true) {
              bumpIdle();
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.byteLength) {
                size += value.byteLength;
                if (size > MAX_VIDEO_BYTES) {
                  controller.abort();
                  throw new Error("视频过大");
                }
                chunks.push(value);
              }
            }
          } finally {
            try { reader.releaseLock(); } catch { /* 忽略 */ }
          }
          blob = new Blob(chunks, { type: type || "video/mp4" });
        } else {
          bumpIdle();
          blob = await response.blob();
        }
        if (!blob.size) throw new Error("视频内容为空");
        out[src] = { blobUrl: URL.createObjectURL(blob), size: blob.size };
      } catch (error) {
        out[src] = { error: error && error.name === "AbortError" ? "超时 30s" : String((error && error.message) || error) };
      } finally {
        clearTimeout(timer);
      }
      done++;
      if (onProgress) onProgress(done, sources.length);
    }
    return out;
  }

  function releaseVideoBlobs(blobs) {
    if (!blobs) return;
    /* 下载在后台异步收尾，自选目录可能还要先等前面的图片超时，无法从内容脚本精确知道
     * blob 何时被消费完；保守延迟 30 分钟并在页面卸载时释放，避免过早 revoke 导致视频写不进盘。 */
    const revokeAll = () => {
      for (const item of Object.values(blobs)) {
        if (item && item.blobUrl) URL.revokeObjectURL(item.blobUrl);
      }
    };
    setTimeout(revokeAll, 1800000);
    window.addEventListener("pagehide", revokeAll, { once: true });
  }

  /* ---------------- UI ---------------- */

  function loadPrefs() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([PREFS_KEY], (data) => {
          const saved = data && data[PREFS_KEY];
          if (saved && typeof saved === "object") {
            prefs.media = saved.media !== false;
            prefs.video = saved.video !== false;
          }
          resolve();
        });
      } catch (e) {
        resolve();
      }
    });
  }

  function savePrefs() {
    try {
      chrome.storage.local.set({ [PREFS_KEY]: { ...prefs } });
    } catch (e) {
      /* 存不上不影响本次 */
    }
  }

  /* 面板「视频」行是否出现：只数能看到的播放器/视频容器，不算页面别处的广告位。 */
  function videoHintCount() {
    const channel = channelRoot();
    if (channel) {
      const list = channelVideos(channel);
      if (list.length) return list.length;
      return channel.querySelector("#js_mpvedio, .js_mpvedio") ? 1 : 0;
    }
    const body = document.querySelector("#js_content");
    if (!body) return 0;
    const seen = new Set();
    for (const video of body.querySelectorAll("video")) {
      if (!video.closest(VIDEO_NOISE)) seen.add(video);
    }
    for (const box of body.querySelectorAll(VIDEO_BOX)) {
      if (box.closest(VIDEO_NOISE)) continue;
      if (box.parentElement && box.parentElement.closest(VIDEO_BOX)) continue;
      const video = box.querySelector("video");
      seen.add(video || box);
    }
    for (const frame of body.querySelectorAll("iframe")) {
      if (frame.closest(VIDEO_NOISE)) continue;
      if (frame.closest(VIDEO_BOX)) continue;
      if (VIDEO_PLAYER_IFRAME.test(frame.getAttribute("src") || "")) seen.add(frame);
    }
    return seen.size;
  }

  function mount() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "xhx-dz-btn";
    button.title = "保存这篇公众号文章";
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-expanded", "false");
    button.innerHTML = `<img src="${chrome.runtime.getURL("icons/icon.svg")}" alt=""><span>剪藏</span>`;

    const panel = document.createElement("div");
    panel.className = "xhx-dz-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "保存本文");
    panel.hidden = true;
    panel.innerHTML = [
      '<div class="xhx-dz-row">',
      '  <div class="xhx-dz-key">图片<span class="cnt"></span></div>',
      '  <div class="xhx-dz-seg" data-group="media">',
      '    <button type="button" data-value="1">下载</button>',
      '    <button type="button" data-value="0">跳过</button>',
      "  </div>",
      "</div>",
      '<div class="xhx-dz-row" data-video-row hidden style="display:none">',
      '  <div class="xhx-dz-key">视频<span class="cnt"></span></div>',
      '  <div class="xhx-dz-seg" data-group="video">',
      '    <button type="button" data-value="1">下载</button>',
      '    <button type="button" data-value="0">跳过</button>',
      "  </div>",
      "</div>",
      '<div class="xhx-dz-actions">',
      '  <button type="button" class="xhx-dz-go" data-comments="0">正文</button>',
      "</div>",
    ].join("");

    const status = document.createElement("div");
    status.className = "xhx-dz-status";
    const dock = document.createElement("div");
    dock.className = "xhx-dz-dock";

    const countEl = panel.querySelector(".xhx-dz-key .cnt");
    const videoRow = panel.querySelector("[data-video-row]");
    const videoCountEl = videoRow.querySelector(".cnt");

    const renderSeg = () => {
      for (const option of panel.querySelectorAll(".xhx-dz-seg button")) {
        const isVideo = !!option.closest("[data-video-row]");
        const on = (option.dataset.value === "1") === (isVideo ? prefs.video : prefs.media);
        option.classList.toggle("is-on", on);
        option.setAttribute("aria-pressed", on ? "true" : "false");
      }
    };

    const renderHint = () => {
      const imageContent = document.querySelector("#js_content #js_image_content");
      const desc = document.querySelector("#js_image_desc");
      const n = imageContent
        ? pictureUrls().length + (desc ? desc.querySelectorAll("img").length : 0)
        : document.querySelectorAll("#js_content img").length;
      countEl.textContent = n ? `${n} 张` : "无";
      const v = videoHintCount();
      videoCountEl.textContent = v ? `${v} 个` : "无";
      videoRow.hidden = !v;
      videoRow.style.display = v ? "" : "none";
    };

    const openPanel = () => {
      if (!panel.hidden) return;
      panel.hidden = false;
      button.setAttribute("aria-expanded", "true");
      renderSeg();
      renderHint();
    };
    const closePanel = () => {
      if (panel.hidden) return;
      panel.hidden = true;
      button.setAttribute("aria-expanded", "false");
    };

    dock.addEventListener("mouseenter", () => {
      if (button.dataset.busy) return;
      openPanel();
    });
    dock.addEventListener("mouseleave", closePanel);

    for (const seg of panel.querySelectorAll(".xhx-dz-seg")) {
      seg.addEventListener("click", (event) => {
        const option = event.target.closest("button[data-value]");
        if (!option) return;
        if (seg.closest("[data-video-row]")) prefs.video = option.dataset.value === "1";
        else prefs.media = option.dataset.value === "1";
        savePrefs();
        renderSeg();
      });
    }

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closePanel();
    });
    document.addEventListener("click", (event) => {
      if (panel.hidden) return;
      if (panel.contains(event.target) || button.contains(event.target)) return;
      closePanel();
    });

    const run = async () => {
      if (button.dataset.busy) return;
      closePanel();
      button.dataset.busy = "1";
      button.classList.add("is-busy");
      status.textContent = "正在整理…";
      try {
        const options = { media: prefs.media, video: prefs.video };
        let result = build(options);
        if (prefs.video && result.videoSources.length) {
          const total = result.videoSources.length;
          status.textContent = `正在缓存视频 0/${total}…`;
        const blobs = await cacheVideos(result.videoSources, (done) => {
          if (button.dataset.busy) status.textContent = `正在缓存视频 ${done}/${total}…`;
        });
        result = build(options, blobs);
        releaseVideoBlobs(blobs);
      }
        const wrote = await chrome.runtime.sendMessage({ type: "downloadFiles", data: { files: result.files } });
        /* 单条落盘失败不会抛错（响应里没有 error 字段），只能从返回值里读。
         * md 已在同一条消息里，失败时正文写不回去，只能在这里说实话；
         * 全成功时文案保持原样，不要出现「（0 个失败）」。 */
        const failedCount = (wrote && wrote.failed && wrote.failed.length) || 0;
        const what = [];
        if (result.mediaCount) what.push(`${result.mediaCount} 张图片`);
        if (result.videoCount) what.push(`${result.videoCount} 个视频`);
        what.push(`${result.chars} 字正文`);
        status.textContent = `已提交 ${what.join(" + ")} → ${result.dir}` +
          (failedCount || result.videoFailed ? `（${failedCount + (result.videoFailed || 0)} 个失败）` : "");
      } catch (error) {
        status.textContent = "保存失败：" + (error?.message || error);
      } finally {
        button.dataset.busy = "";
        button.classList.remove("is-busy");
        setTimeout(() => {
          if (!button.dataset.busy) status.textContent = "";
        }, 10000);
      }
    };

    button.addEventListener("click", run);
    panel.querySelector(".xhx-dz-go").addEventListener("click", run);

    /* 公众号页头是 #js_top_profile（桌面端还压着一条 .rich_media_tool），
     * 胶囊放在正文区左上角外侧，避开标题与「听全文」。
     * 容器是 position: fixed（discuz.css），只能用视口坐标——早先加 window.scrollY
     * 换算成文档坐标，带锚点进入或刷新恢复滚动位时按钮会被推到视口下方。 */
    const placeDock = () => {
      const anchor = document.querySelector(".rich_media_area_primary") || document.querySelector("#js_article");
      let top = 24;
      if (anchor) top = anchor.getBoundingClientRect().top + 8;
      dock.style.top = Math.max(12, Math.min(Math.round(top), window.innerHeight - 80)) + "px";
    };

    dock.append(button, panel, status);
    document.documentElement.append(dock);
    placeDock();
    window.addEventListener("resize", placeDock);
    renderSeg();
  }

  loadPrefs().then(mount);
})();
