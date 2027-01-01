/* Clipper-Sharpen 命名与 Markdown 规范（供 background service worker 与 content scripts 共用）
 * 顶层：所有产物收在浏览器默认下载目录下的「Clipper/」里，与浏览器内置下载分开；
 *       目录：Clipper/<标题>/，无标题时使用 Clipper/未命名文件_<作者>_<发布日期>/；标题中的空白与括号不进目录名或文件名。
 * 文件：MD <YYYY.MM.DD_标题_作者>.md；评论 <YYYY.MM.DD_标题>-comments.json。
 * 媒体：images|media/<YYYY.MM.DD_标题>-NN.ext；评论图 comments/<YYYY.MM.DD_标题>-NN-cN.ext。
 * MD：frontmatter(来源/作者/时间/类型/链接/tags) + # 标题 + 正文 + ![N](./N.ext)；视频同用图片语法，Obsidian 按扩展名渲染成可播放的播放器
 */
(() => {
  /* 字符集按 chrome.downloads.download 的 filename 校验规则来（非法直接 reject，报 Invalid filename）：
   *   Cc 控制符、Cf 格式符（LRM/RLM/软连字符/word joiner/ZWJ/BOM…）、Cn 非字符
   *   ~ 与 : " ? * | 同属被拒字符
   * 以前只挡 \x00-\x1F\x7F，LRM/软连字符这类标题里真会混进来的字符会原样落到文件名上，
   * 结果是整篇 md 一个字节都不落。 */
  const CONTROL = /[\p{Cc}\p{Cf}\p{Cn}]/gu;
  const ZERO = /[\u200B-\u200D\uFEFF]/g;
  const RESERVED = /[/\\|<>"?*~]/g;
  const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0F\u200D\u20E3\u{E0020}-\u{E007F}]/gu;
  const MODIFIER = /\p{Emoji_Modifier}/gu;
  /* NTFS 保留设备名：CON / PRN / AUX / NUL / COM1-9 / LPT1-9，带不带扩展名都非法。
   * 不整体替换（那会把标题改得面目全非），加下划线前缀让它变成普通名字。 */
  const DEVICE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?=\.|$)/i;

  // 对齐 REDnote-Downloader Cleaner.filter_name 的过滤规则
  function name(value) {
    let text = String(value == null ? "" : value);
    text = text.replace(/:/g, ".");
    text = text.replace(CONTROL, "");
    text = text.replace(ZERO, "");
    text = text.replace(RESERVED, "");
    text = text.replace(EMOJI, "");
    text = text.replace(MODIFIER, "");
    text = text.replace(/[\t\n\r\v\f]/g, "");
    text = text.replace(/\s+/g, " ").trim();
    text = text.replace(/^\.+/, "").replace(/\.+$/, "");
    text = text.replace(/^_+/, "").replace(/_+$/, "");
    /* 放在最后：上面那行会把前导下划线剥掉，先加前缀就白加了。 */
    return text.replace(DEVICE, "_$1");
  }

  /* 长度闸门只在「拼路径」这一层做，不进 name()——name() 不知道自己会被拼进目录名还是
   * 文件名、后面还要不要接日期与后缀，在那里截多短都可能是错的。
   * 判据与切片都按码点走：含代理对（emoji 之外的生僻字也是）时 text.length 会多算一倍，
   * 拿它当判据会在「码点没超」的情况下白跑一遍切片。先看码元数不超就直接返回，省掉展开。 */
const MAX_TITLE = 60;
const MAX_NICK = 24;
const clamp = (text, max) => {
  if (text.length <= max) return text;
  const chars = [...text];
  return chars.length > max ? chars.slice(0, max).join("") : text;
};
/* 按 UTF-16 码元截断：chrome.downloads 与 background.js 的 MAX_RELATIVE_PATH=180
 * 都是按码元计数的，增补平面汉字一个码点占 2 个码元，只按码点截断会让路径超闸门。 */
const clampUnits = (text, units) => {
  if (text.length <= units) return text;
  let out = "";
  let used = 0;
  for (const ch of text) {
    if (used + ch.length > units) break;
    out += ch;
    used += ch.length;
  }
  return out;
};
const MAX_PATH_UNITS = 180;

  // 标题里的空白与括号只制造路径噪音；作者名仍按 name() 的通用规则处理。
  const TITLE_NOISE = /[\s()（）\[\]【】{}｛｝]/g;
  const titleName = (value) => clamp(name(value).replace(TITLE_NOISE, ""), MAX_TITLE);
  const nickName = (value) => clamp(name(value), MAX_NICK);
  const pad = (n) => (n < 10 ? "0" + n : String(n));

  function dateParts(ms) {
    const value = Number(ms);
    const d = new Date(Number.isFinite(value) && value > 0 ? value : Date.now());
    const date = `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
    const time = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    return { date, time };
  }

  function base(title, nick, ms) {
    return [dateParts(ms).date, titleName(title), nickName(nick)].filter(Boolean).join("_");
  }

  function assetBase(title, ms) {
    return [dateParts(ms).date, titleName(title)].filter(Boolean).join("_");
  }

  function dir(title, nick, ms) {
    const clean = titleName(title);
    if (clean) return clean;
    return "未命名文件_" + (nickName(nick) || "未知作者") + "_" + dateParts(ms).date;
  }

  /* 四站共用同一组路径，不再各自拼作者目录或媒体文件名。
   * MD 主干含作者；其余产物一律使用不带作者的 mediaStem。 */
  /* 顶层目录名：浏览器下载 API 只能给相对默认下载目录的路径，所以用一个固定根目录
   * 把小红虾的产物和 Edge/Chrome 自带下载隔开，不混在下载根目录里。 */
const DOWNLOAD_ROOT = "Clipper";
function layout(title, nick, ms) {
  const date = dateParts(ms).date;
  let t = titleName(title);
  let n = nickName(nick);
  const compose = () => {
    const named = !!(t || n);
    const directory = t || ("未命名文件_" + (n || "未知作者") + "_" + date);
    const prefix = DOWNLOAD_ROOT + "/" + directory + "/";
    const stem = named ? [date, t, n].filter(Boolean).join("_") : "未命名文件";
    const mediaStem = named ? [date, t].filter(Boolean).join("_") : "未命名文件";
    return {
      prefix,
      stem,
      mediaStem,
      md: prefix + stem + ".md",
      comments: prefix + mediaStem + "-comments.json",
    };
  };
  /* 按最坏后缀估（三位以上序号、5 字符扩展名 .webp），给 commentPath 的未填充序号留足余量。 */
  const longest = (o) => Math.max(
    o.md.length,
    o.comments.length,
    o.prefix.length + "images/".length + o.mediaStem.length + "-999.webp".length,
    o.prefix.length + "media/".length + o.mediaStem.length + "-999.mp4".length,
    o.prefix.length + "comments/".length + o.mediaStem.length + "-999-c999.webp".length,
  );
  let out = compose();
  /* 最终闸门按码元计，覆盖 md 与所有兄弟文件（媒体/评论路径可能比 md 更长）：
   * 超 180 时先削作者，再削标题；切到整字符，不切半代理对。 */
  while (longest(out) > MAX_PATH_UNITS) {
    const over = longest(out) - MAX_PATH_UNITS;
    if (n) n = clampUnits(n, Math.max(0, n.length - over));
    else if (t) t = clampUnits(t, Math.max(0, t.length - over));
    else break;
    out = compose();
  }
  return out;
}

  function mediaPath(stem, index, extension, video = false) {
    return (video ? "media/" : "images/") + stem + "-" + pad(index) + extension;
  }

  function commentPath(stem, root, index, extension) {
    return "comments/" + stem + "-" + pad(root) + "-c" + index + extension;
  }

  /* md 里的相对路径必须写成合法 URI，否则渲染器不认。
   * 标题中的空白与括号已在 titleName() 去掉，但作者名等其余片段仍可能带这些字符；
   * CommonMark 的链接目标遇到空格会截断，括号也可能拆坏目标，所以这里仍统一转义。
   * 中文和全角标点保持可读。 */
  const REL_UNSAFE = /[ %#?()<>[\]"'`\\]/g;
  /* 不能用 encodeURIComponent：它对 ( ) ' ! * 一个都不转，括号留下照样把链接拆坏 */
  const relEscape = (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0");

  function rel(path) {
    const clean = String(path == null ? "" : path).replace(/^\.\//, "");
    return "./" + clean.replace(REL_UNSAFE, relEscape);
  }

  function commentLines(list) {
    const out = [];
    let count = 0;
    for (const c of list) {
      if (count >= 300) break;
      count++;
      const user = name(c && c.user && c.user.username) || "";
      const text = String((c && c.content) || "").replace(/\s*\n\s*/g, " ").trim();
      out.push(`${count}. **${user}**: ${text}`);
      for (const sub of (c && c.subComments) || []) {
        if (count >= 300) break;
        count++;
        const su = name(sub && sub.user && sub.user.username) || "";
        const st = String((sub && sub.content) || "").replace(/\s*\n\s*/g, " ").trim();
        out.push(`   - **${su}**: ${st}`);
      }
    }
    if (count >= 300) out.push("", "......");
    return out;
  }

  /* 判断一个 stream 档位有没有音轨。
   * 小红书新版把高分辨率放在 fMP4（format: "fmp4"）里，只有画面，音频拆到
   * media_v2.audio_stream；这种档位 audioBitrate/audioDuration/audioChannels 都是 0。
   * 真正带声音的是另一条 format: "mp4" 的渐进流（如 EF4，audioCodec: "aac"）。
   * 返回值：true 有音轨，false 明确无音轨，null 旧数据结构没有音轨字段（当有音轨处理）。 */
  function streamHasAudio(item) {
    if (!item || typeof item !== "object") return null;
    const marked =
      "audioBitrate" in item || "audio_bitrate" in item ||
      "audioDuration" in item || "audio_duration" in item ||
      "audioChannels" in item || "audio_channels" in item ||
      "audioCodec" in item || "audio_codec" in item;
    if (!marked) return null;
    const codec = typeof item.audioCodec === "string" ? item.audioCodec.trim().toLowerCase()
      : typeof item.audio_codec === "string" ? item.audio_codec.trim().toLowerCase() : "";
    if (codec && codec !== "none") return true;
    if (Number(item.audioBitrate || item.audio_bitrate) > 0 ||
        Number(item.audioDuration || item.audio_duration) > 0 ||
        Number(item.audioChannels || item.audio_channels) > 0) return true;
    return false;
  }

  /* 把 note.video.media.stream 摊平成可选档位表。
   * 规则：摊平各编码 → 按「宽x高」去重 → 像素降序。
   * 同分辨率里「有声」优先于「无声」：新版 fMP4 的码率数字往往比渐进 mp4 高，
   * 如果只按码率留一条，720P 的有声 mp4 会被同分辨率的无声 fMP4 吃掉。
   * 排序键里的 rank 与 background 的 avgBitrate||videoBitrate||bitrate||size 保持同序。
   */
  function videoOptions(stream) {
    const list = stream && typeof stream === "object" ? stream : {};
    const seen = Object.create(null);
    const out = [];
    for (const codec of Object.keys(list)) {
      const arr = list[codec];
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        if (!item) continue;
        const url = item.masterUrl || (Array.isArray(item.backupUrls) ? item.backupUrls[0] : "") || "";
        if (!url) continue;
        const width = Number(item.width) || 0;
        const height = Number(item.height) || 0;
        const px = width * height;
        const rank =
          Number(item.avgBitrate) || Number(item.videoBitrate) || Number(item.bitrate) || Number(item.size) || 0;
        const audio = streamHasAudio(item);
        const pref = audio === false ? 0 : 1;
        const key = px > 0 ? width + "x" + height : "u:" + url;
        const prev = seen[key];
        if (prev) {
          if (pref > prev.pref || (pref === prev.pref && rank > prev.rank)) {
            prev.url = url;
            prev.rank = rank;
            prev.pref = pref;
            prev.audio = audio;
          }
          continue;
        }
        const entry = { url, width, height, px, rank, pref, audio };
        seen[key] = entry;
        out.push(entry);
      }
    }
    out.sort((a, b) => b.px - a.px || b.rank - a.rank);
    return out.map((e) => ({
      url: e.url,
      width: e.width,
      height: e.height,
      silent: e.audio === false,
      res: e.px > 0 ? e.width + "×" + e.height : "未知尺寸",
    }));
  }

  /* 类型看「这条笔记里到底有什么」，而不是站方声明的作品形态。
   *   有图有视频 → 图文+视频；音频按 counts.audios 参与判断，可组成图文+音频/图文+音视频
   *   只有视频   → 视频；只有音频 → 音频
   *   只有图     → 图文
   *   一个媒体都没有（纯文字贴）→ 退回站方口径，别把正常笔记写成空
   * counts 数的是笔记本身有几个图几段视频，不是这次下载了几个 ——
   * 用户在面板上点「跳过」只影响落盘，不该让「类型」跟着变。
   * 站方口径只分 video / normal 两档，图文贴夹视频在它那儿永远是 normal，
   * 结果「类型: 图文」的正文里躺着一段 mp4，看着别扭。 */
  function kindOf(o) {
    const counts = o.counts || {};
    const images = Number(counts.images) || 0;
    const videos = Number(counts.videos) || 0;
    const audios = Number(counts.audios) || 0;
    if (images && videos && audios) return "图文+音视频";
    if (images && videos) return "图文+视频";
    if (images && audios) return "图文+音频";
    if (videos && audios) return "音视频";
    if (videos) return "视频";
    if (audios) return "音频";
    if (images) return "图文";
    return o.type === "video" ? "视频" : "图文";
  }

  function frontmatter(o) {
    o = o || {};
    const nick = String(o.nick || "");
    const tags = (o.tags || []).map((t) => String(t || "").trim()).filter(Boolean);
    const source = String(o.source || "小红书");
    const url = String(o.url || `https://www.xiaohongshu.com/explore/${o.noteId || ""}`);
    const lines = [
      "---",
      `来源: ${source}`,
      `作者: ${nick}`,
      `时间: ${dateParts(o.timeMs).time}`,
      `类型: ${kindOf(o)}`,
      `链接: ${url}`,
    ];
    if (tags.length) {
      lines.push("tags:");
      for (const t of tags) lines.push(`  - ${JSON.stringify(t)}`);
    }
    lines.push("---");
    return lines.join("\n");
  }

  function markdown(o) {
    o = o || {};
    const title = String(o.title || "");
    const lines = [frontmatter(o), `# ${title}`, ""];
    let body = String(o.desc || "").replace(/\[话题\]/g, "").replace(/［话题］/g, "");
    body = body.replace(/\n{3,}/g, "\n\n").trim();
    if (body) lines.push(body, "");
    if (o.comments && o.comments.length) {
      const comments = commentLines(o.comments);
      if (comments.length) lines.push("## 评论", "", ...comments, "");
    }
    const media = [...new Set((o.media || []).filter(Boolean))];
    media.forEach((item, i) => {
      const raw = typeof item === "string" ? item : String((item && item.path) || "");
      if (!raw) return;
      const path = raw.replace(/^\.\//, "");
      lines.push(`![${i + 1}](${rel(path)})`);
    });
    if (media.length) lines.push("");
    return lines.join("\n");
  }

  /* 默认档：短边 ≤ cap 的最高「有声」档。
   * 竖屏的 1080P 就是 1080×1920，所以按短边判；按高判会把 1080×1920 一起踢掉，只剩 720P。
   * 有声档优先（silent !== true）：新版小红书 1080P/4K 是无声 fMP4，只有 720P 渐进 mp4
   * 带音轨，默认若只看分辨率会默默落进无声档——用户拿到的视频没有声音。
   * 没有任何有声档时退回旧逻辑；全是有声档时行为与旧逻辑完全一致。
   * 全是大档（没有 ≤cap 的）退最小那档；尺寸未知的不参与判断，整表都未知就退回第一档。 */
  function pickDefaultQuality(list, cap = 1080) {
    const arr = Array.isArray(list) ? list : [];
    if (!arr.length) return -1;
    const withAudio = arr.map((it, i) => i).filter((i) => arr[i] && arr[i].silent !== true);
    const candidates = withAudio.length ? withAudio : arr.map((it, i) => i);
    const sized = (it) => it && it.width > 0 && it.height > 0;
    if (!candidates.some((i) => sized(arr[i]))) return candidates[0];
    const found = candidates.find((i) => sized(arr[i]) && Math.min(arr[i].width, arr[i].height) <= cap);
    return found !== undefined ? found : candidates[candidates.length - 1];
  }

  /* ---------------- 失败注记 ----------------
   * 六站共用同一套措辞，别让每个适配器各写一套。
   * 两类失败的处置方式不同，注记必须分开写：
   *   取字节失败（fetchMedia / 页面 fetch）→ 图根本没拿到，用户该「重存一次」
   *   落盘失败（chrome.downloads 抛错）   → 字节可能已经拿到，用户该看错误码
   * error 串一律原样展示、不做映射：映射表会在后台与适配层各留一份真相，迟早漂。 */

  /* 取字节失败，同一句 error 不重复 N 遍：
   *   "第 3、7 张图取不到字节（timeout）；第 9 张（HTTP 403）" */
  function fetchFailNote(list) {
    const groups = new Map();
    for (const item of list || []) {
      const why = String((item && item.error) || "").trim() || "未知原因";
      if (!groups.has(why)) groups.set(why, []);
      groups.get(why).push(Number(item && item.no) || 0);
    }
    const parts = [];
    for (const [why, nos] of groups) {
      const label = `第 ${nos.join("、")} 张`;
      parts.push(`${label}${parts.length ? "" : "图取不到字节"}（${why}）`);
    }
    return parts.join("；");
  }

  /* 落盘失败，只留「标题/文件名」两段（整条 <标题>/images/... 太长），
   * 最多列 limit 条，其余折成「等 N 个」（N 是总数）：
   *   "images/…-03.jpg（NETWORK_FAILED）、images/…-05.jpg（Invalid filename）等 8 个" */
  function writeFailNote(list, limit = 5) {
    const items = list || [];
    const shown = items.slice(0, limit).map((item) => {
      const tail = String((item && item.filename) || "").split("/").slice(-2).join("/");
      const why = String((item && item.error) || "").trim();
      return why ? `${tail}（${why}）` : tail;
    });
    const out = shown.join("、");
    return items.length > shown.length ? `${out}等 ${items.length} 个` : out;
  }

  /* 评论区在 md 里的样子：三个站抓法各不相同，落到文件上应该长得一样。
   * 一条一级评论一个有序列表项，正文缩进；引用楼层用 > ；二级回复用二级列表项。 */
  function commentsMarkdown(comments) {
    if (!comments || !comments.length) return "";
    const clean = (text) => String(text || "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
    const lines = ["## 评论", ""];
    comments.forEach((comment, index) => {
      lines.push(`${index + 1}. **${comment.author || "匿名"}**${comment.time ? ` · ${comment.time}` : ""}`);
      const quote = clean(comment.quote);
      if (quote) lines.push("", `   > ${quote.replace(/\n/g, "\n   > ")}`);
      const text = clean(comment.text);
      if (text) lines.push("", `   ${text.replace(/\n/g, "\n   ")}`);
      for (const reply of comment.replies || []) {
        const rt = clean(reply.text);
        if (!rt) continue;
        lines.push(
          "",
          `   - **${reply.author || "匿名"}**${reply.time ? ` · ${reply.time}` : ""}：${rt.replace(/\n/g, " ")}`
        );
      }
      lines.push("");
    });
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  /* 面板补挂轮询：9 个站点脚本都要一个「节点被站点重新渲染冲掉时补回来」的
   * 定时器，以前各写各的 `setInterval(tick, 1500)`。裸 setInterval 有两个毛病：
   *   ① 标签页切到后台、或窗口最小化后仍在跑——十几分钟下来白烧 CPU；
   *   ② 页面进 bfcache 或被卸载时没人 clear，扩展上下文失效后每次 tick 都抛
   *      "Extension context invalidated"，控制台刷屏。
   * 这里统一成：不可见时跳过这一跳、pagehide 时停表。页面从 bfcache 回来
   * 会触发 pageshow，顺手把表重新起上，否则补挂功能就永久哑了。 */
  function tickLoop(tick, intervalMs = 1500) {
    /* 只跑在 content script 里；service worker 没有 document，调用方也不该调。 */
    if (typeof document === "undefined" || typeof window === "undefined") return null;
    let timer = 0;
    const start = () => {
      if (timer) return;
      timer = setInterval(() => {
        if (document.visibilityState !== "visible") return;
        try {
          tick();
        } catch (error) {
          /* 扩展被重载后旧脚本的每次 tick 都会抛，停表比刷屏好 */
          clearInterval(timer);
          timer = 0;
        }
      }, intervalMs);
    };
    const stop = () => {
      if (!timer) return;
      clearInterval(timer);
      timer = 0;
    };
    window.addEventListener("pagehide", stop);
    window.addEventListener("pageshow", start);
    /* 标签页在后台时也停表；回到前台由 visibilitychange 重新起 */
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") start();
      else stop();
    });
    start();
    return {
      stop,
      get running() {
        return !!timer;
      },
    };
  }

  globalThis.__RN = { downloadRoot: DOWNLOAD_ROOT, name, dateParts, base, assetBase, dir, layout, mediaPath, commentPath, rel, kindOf, markdown, frontmatter, videoOptions, pickDefaultQuality, streamHasAudio, commentsMarkdown, fetchFailNote, writeFailNote, tickLoop };
})();
