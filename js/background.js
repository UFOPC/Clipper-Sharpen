import "./rn-format.js";

const DB_NAME = "keyval-store";
const STORE_NAME = "keyval";

/* 取消状态按任务（downloadId）分条，不再是一个模块级布尔：
 * 两个标签页同时保存时，一个收尾会把全局标志置回，正在跑的另一个被误判成「已取消」；
 * 而且 SW 随时被回收，模块变量清零，那个布尔的语义本来也不成立。
 * 只登记显式取消：没登记过的 id 一律当作「没取消」——
 * download 是 saveData 之后的独立消息，那时 saveData 的任务已注销，
 * 若把「查不到 = 已取消」，每一次保存都会在下载阶段静默变成 0 个文件。 */
const tasks = new Map();
/* 已有条目就保留它的 cancelled 标志，不要重置成 false：
 * downloadFiles 是逐批来的，每批都会 startTask。取消如果正好落在两批之间，
 * 重置一下就把「已经取消」抹掉了，下一批照旧往下写盘——而另一标签页广播的
 * 取消（index.js 的 cancel 不带 id）在 content 侧根本没有对应信号，只剩这一道。 */
const startTask = (id) => {
  if (!id) return;
  if (!tasks.has(id)) tasks.set(id, { cancelled: false });
};
const endTask = (id) => {
  if (id) tasks.delete(id);
};
const isCancelled = (id) => !!(id && tasks.has(id) && tasks.get(id).cancelled);

/* fetchMedia 只代理这些站点图床。清单来自各站点适配器实际用到的域名——站点
 * 自己贴出的图可能落在任意 CDN 编号子域上（img1/img2/wx1/tvax3…），逐个枚举
 * 不现实，所以按「图床根域」放行一层后缀匹配；除此之外一律拒绝。
 * 新增站点时按需往这里加根域，不要为了省事加 `.com` 这类宽通配。 */
const MEDIA_SUFFIXES = [
  ".xhscdn.com",       // 小红书
  ".doubanio.com",     // 豆瓣
  ".sinaimg.cn",       // 微博
  ".sspai.com",        // 少数派
  ".img-space.com",    // 蜂鸟
  ".adsttc.com",       // ArchDaily
  ".gooood.cn",        // 谷德
  ".zdmimg.com",       // 什么值得买图床
  ".smzdm.com",        // 什么值得买视频
  ".thepaper.cn",      // 澎湃
  ".chuimg.com",       // 下厨房
  ".toutiaoimg.com",   // 今日头条（图片带 x-signature，必须原样带回去）
];

function mediaHostAllowed(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch (error) {
    return false;
  }
  /* 协议也在这里判，不只靠调用方前面那句 /^https?:/：白名单函数单独拿出来看
   * 也该是完整的「这个 URL 能不能代理」，否则换个调用点就漏了。 */
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (!host) return false;
  return MEDIA_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix));
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function useStore(mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, mode);
    const store = transaction.objectStore(STORE_NAME);
    let request;
    try {
      request = operation(store);
    } catch (error) {
      db.close();
      reject(error);
      return;
    }
    transaction.oncomplete = () => {
      const result = request && request.result;
      db.close();
      resolve(result);
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
    transaction.onabort = () => {
      db.close();
      reject(transaction.error || new Error("IndexedDB transaction aborted"));
    };
  });
}

const putFiles = (key, files) => useStore("readwrite", (store) => store.put({ files }, key));
const getFiles = (key) => useStore("readonly", (store) => store.get(key));
/* 只按任务键删清单。不再支持「不带 key 整库清」——那会顺手删掉别的标签页正在保存的任务。
 * 要清理所有残留，按 id 逐个 clearData 即可；宁可多几次消息，也不做无名整库删除。 */
const clearFiles = (key) => useStore("readwrite", (store) => store.delete(key));

/* 文本文件走 base64 data URL。
 * 之前是 percent-encoding：中文一个字 3 字节 → 9 个字符，带 300 条评论的 md
 * 能撑到 MB 级 URL，而失败又只会落在下载器那边，正好丢掉最重要的 .md。 */
function dataUrl(file) {
  const bytes = new TextEncoder().encode(String(file.text || ""));
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return "data:" + (file.mime || "text/plain") + ";base64," + btoa(binary);
}

/* 只有小文件（md / comments.json）等「确知写完了」再报成功：
 * chrome.downloads.download() 的 promise 在「下载条目建出来」时就 resolve，
 * 磁盘满、路径超长、权限不足这类失败会在之后异步变成 interrupted，光等 promise 看不见。
 * 视频/大图不等——那会把 SW 吊在一次长下载上，得不偿失。 */
const SETTLE_MIME = /^(?:text\/markdown|application\/json)\b/i;
const SETTLE_TIMEOUT = 3000;

function settleDownload(id, timeoutMs = SETTLE_TIMEOUT) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(onChanged);
      resolve(result);
    };
    const onChanged = (delta) => {
      if (!delta || delta.id !== id || !delta.state) return;
      if (delta.state.current === "complete") finish({ ok: true });
      else if (delta.state.current === "interrupted") {
        finish({ ok: false, error: (delta.error && delta.error.current) || "interrupted" });
      }
    };
    /* 超时按成功算：宁可漏报，也不要把杀软扫尾这类慢收尾误报成失败。
     * 但超时那一刻**做一次终局校验**（见下面 timer 回调）：查到 interrupted 就按失败报，
     * 只有仍不是 interrupted 才按成功。这补上了「3s 之后才 interrupted、事件已被错过」
     * 这一种漏收——加上下面那次立即 search（兜「事件早于监听落地」），两条路都收敛到 finish 去重。
     * 残余边界（不是已彻底解决）：校验查到 in_progress 时 finish() 会摘掉监听，
     * 此后再发生的 interrupted 依然收不到。所以 A2 的「已提交」只能读作
     * 「本次没抓到失败证据」，不等于确认落盘；极端慢收尾的失败仍可能显示成已提交。
     * 不放宽 timeout 的原因不变：downloadOne 逐文件 await，写盘卡死时按钮要愣更久，
     * 且逼近 SW 的 30s 空闲回收。 */
    timer = setTimeout(() => {
      /* 超时这一刻做一次终局校验：没等到事件，可能是收尾慢，也可能是记录已经是
       * interrupted 而我们错过了。查一次再定，比一律按成功准。 */
      Promise.resolve()
        .then(() => chrome.downloads.search({ id }))
        .then((items) => {
          const item = items && items[0];
          if (item && item.state === "interrupted") {
            return finish({ ok: false, error: item.error || "interrupted" });
          }
          finish({ ok: true });
        })
        .catch(() => finish({ ok: true }));
    }, timeoutMs);
    chrome.downloads.onChanged.addListener(onChanged);
    /* data: URL 可能极快收尾，事件早于监听落地，补一次查询兜住这个竞态。 */
    Promise.resolve()
      .then(() => chrome.downloads.search({ id }))
      .then((items) => {
        const item = items && items[0];
        if (!item) return;
        if (item.state === "complete") finish({ ok: true });
        else if (item.state === "interrupted") finish({ ok: false, error: item.error || "interrupted" });
      })
      .catch(() => {});
  });
}

/* 相对路径长度闸门（不含下载根目录）：与下面 onChanged 的等待互补，不是替代——
 * onChanged 有 3s 上限，interrupted 晚于它就漏；这里是确定性的同步失败，快且不看时序。
 * 180 这个数：加 C:\Users\<name>\Downloads\ 约 40 字符仍在 220 以内，离 Windows 260 有富余。
 * 对 md 与媒体都生效——媒体名同样走 layout.mediaStem，长标题一样会撞。
 * 注：当前 rn-format 已把标题/作者截到 60/24 码点，生成名最长约 160，这层是兜底。 */
const MAX_RELATIVE_PATH = 180;

/* ---------------- 自选下载目录 ----------------
 * 默认仍交给 chrome.downloads.download，落到浏览器默认下载目录的 Clipper/<标题>/。
 * 用户在设置页选了自定义文件夹后，目录句柄（FileSystemDirectoryHandle）存在
 * keyval-store 的 saveDirHandle 键里；保存时由后台直接取字节写盘，路径为
 * <自选文件夹>/<标题>/...（去掉默认的 Clipper/ 顶层）。浏览器只允许在用户手势里
 * showDirectoryPicker，所以句柄只能由 setting.html 写进来，后台只读复用。 */
const SAVE_DIR_KEY = "saveDirHandle";

function customRelativeParts(filename) {
  let rel = String(filename || "").replace(/\\/g, "/").replace(/^\.?\//, "");
  const root = String((globalThis.__RN && globalThis.__RN.downloadRoot) || "Clipper").replace(/\/+$/, "") + "/";
  if (rel.startsWith(root)) rel = rel.slice(root.length);
  const parts = rel.split("/").filter(Boolean);
  if (!parts.length || parts.some((part) => part === "." || part === ".." || part.includes("\\") || /[\x00-\x1f\x7f]/.test(part))) {
    throw new Error("非法的保存路径");
  }
  return parts;
}

async function getSaveDirHandle() {
  /* 读取失败不能吞成 null：那会让 downloadList 把「存储坏了」误判成「用户没选目录」，
   * 静默把文件写进默认下载目录。让异常冒泡到 onMessage 的 catch，由调用方报保存失败。 */
  return (await useStore("readonly", (store) => store.get(SAVE_DIR_KEY))) || null;
}

async function saveDirWritable(handle) {
  try {
    if (handle && typeof handle.queryPermission === "function") {
      return (await handle.queryPermission({ mode: "readwrite" })) === "granted";
    }
  } catch { /* 按未授权处理 */ }
  return false;
}

/* 自选目录写盘的媒体地址校验。
 * 跨域取字节本身受 manifest.host_permissions 约束：SW 的 fetch 同样受 CORS 限制，
 * 只有拿到 host 权限的域才能带凭据取回。这里不再维护第二份图床后缀表——那会漏掉
 * Discuz 附件域、公众号 qpic 图床等，反而把自选目录写盘弄坏。只兜住权限模型之外的
 * 情况：非 http(s)、URL 里夹带凭据、内网/回环/云元数据这类字面量地址，以及重定向终点。 */
const SAVE_MEDIA_IDLE_MS = 30000;
const MAX_SAVED_MEDIA_BYTES = 1024 * 1024 * 1024;
/* 允许落盘的响应类型：图片 / 音视频，或 CDN 常见的 octet-stream（视频域常不给细类型）。
 * 明确拒绝 text/*、application/json 等——返回 200 的「请验证」网页不能被存成 .jpg。 */
const SAVED_MEDIA_TYPE = /^(?:(?:image|video|audio)\/|application\/(?:octet-stream|mp4|mpeg|x-mpegurl|vnd\.apple\.mpegurl))/i;

function isPrivateIpv4(a, b, c, d) {
  return a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168);
}

function isPrivateHost(hostname) {
  const host = String(hostname || "").replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (octets) return isPrivateIpv4(+octets[1], +octets[2], +octets[3], +octets[4]);
  if (!host.includes(":")) return false;
  /* IPv6 字面量：展开 :: 成 8 组 16 位整数，再判 ULA / 链路本地 / IPv4 映射。
   * WHATWG URL 会把 [::ffff:127.0.0.1] 规范成 [::ffff:7f00:1]，必须按展开后的组解析。 */
  const halves = host.split("::");
  if (halves.length > 2) return true; /* 畸形地址按不可信处理 */
  const parse = (part) => (part ? part.split(":").map((h) => Number.parseInt(h, 16)) : []);
  const left = parse(halves[0]);
  const right = halves.length === 2 ? parse(halves[1]) : [];
  const missing = halves.length === 2 ? 8 - left.length - right.length : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return true;
  const groups = [...left, ...Array(missing).fill(0), ...right];
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return true;
  if (groups.every((g) => g === 0) || (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1)) return true;
  /* fc00::/7（ULA）、fe80::/10（链路本地）、fec0::/10（已废弃的站点本地） */
  if ((groups[0] & 0xfe00) === 0xfc00 || (groups[0] & 0xffc0) === 0xfe80 || (groups[0] & 0xffc0) === 0xfec0) return true;
  /* IPv4 映射 ::ffff:a.b.c.d（含 ::ffff:7f00:1 形式） */
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return isPrivateIpv4(groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff);
  }
  /* IPv4 兼容 ::a.b.c.d（旧格式，前 96 位全零） */
  if (groups.slice(0, 6).every((g) => g === 0)) {
    return isPrivateIpv4(groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff);
  }
  return false;
}

/* 内容脚本/后台代取的图片与视频常以 data: URL 下发（fetchMedia、少数派、豆瓣、微博、
 * 什么值得买视频等），默认目录交给 chrome.downloads 能写，自选目录必须本地解码后写字节，
 * 不能走 http(s) 的 saveMediaUrlAllowed 门槛——否则这些站点在自选目录下一张图都存不下来。
 * 同样过 MIME 与 1 GiB 上限，base64 先按长度预检避免 atob 撑爆内存。 */
function decodeDataMedia(raw) {
  const match = /^data:([^,]*),([\s\S]*)$/i.exec(String(raw || ""));
  if (!match) throw new Error("不支持的媒体地址");
  const meta = String(match[1] || "").trim().toLowerCase();
  const type = meta.split(";")[0].trim() || "application/octet-stream";
  const isBase64 = /(?:^|;)\s*base64\s*$/i.test(meta);
  const payload = match[2] || "";
  if (isBase64) {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload) || payload.length % 4 !== 0) throw new Error("data: 媒体编码无效");
    if (Math.floor(payload.length * 3 / 4) > MAX_SAVED_MEDIA_BYTES) throw new Error("媒体文件过大");
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return { type, bytes };
  }
  if (payload.length > MAX_SAVED_MEDIA_BYTES * 3) throw new Error("媒体文件过大");
  /* 逐字节处理 percent-escape：%XX 直接还原成原始字节，不做 decodeURIComponent 的 UTF-8 解码，
   * 这样二进制字节与 UTF-8 文本（如 charset=utf-8 的 SVG）都能原样落盘；非法 % 按字面字节处理。 */
  const out = [];
  const encoder = new TextEncoder();
  for (let i = 0; i < payload.length; i++) {
    const ch = payload[i];
    if (ch === "%" && /^[0-9a-f]{2}$/i.test(payload.slice(i + 1, i + 3))) {
      out.push(Number.parseInt(payload.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (ch.charCodeAt(0) < 0x80) {
      out.push(ch.charCodeAt(0));
    } else {
      out.push(...encoder.encode(ch));
    }
    if (out.length > MAX_SAVED_MEDIA_BYTES) throw new Error("媒体文件过大");
  }
  return { type, bytes: Uint8Array.from(out) };
}

function saveMediaUrlAllowed(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  return !isPrivateHost(url.hostname);
}

/* 写入自选目录。文本（md / comments.json）直接写字符串；data: 媒体解码后写字节；
 * 远端媒体先 fetch 再流式写盘，不把整段视频塞进内存。taskId 用于取消：每读一块前问一次，
 * 已取消就中止并回报。远端响应要过四道关：地址白名单（协议/凭据/内网与重定向终点）、
 * MIME、大小上限、空闲超时（读一块重置 30s，卡死的连接不会把 SW 永远吊在写盘上）。
 * 任何一步失败都 abort 这个临时写入句柄，不留半截文件冒充成功。 */
async function writeFileToDir(handle, file, shouldCancel) {
  const filename = String(file.filename || "");
  const parts = customRelativeParts(filename);
  const name = parts.pop();
  let dir = handle;
  for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
  const fileHandle = await dir.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable();
  let bytes = 0;
  try {
    if (typeof file.text === "string") {
      await writable.write(file.text);
      bytes = file.text.length;
    } else {
      const url = String(file.url || "");
      if (!url) throw new Error("没有可下载的地址");
      if (/^data:/i.test(url)) {
        const data = decodeDataMedia(url);
        if (data.type && !SAVED_MEDIA_TYPE.test(data.type)) throw new Error("媒体类型不受支持：" + data.type);
        if (!data.bytes.byteLength) throw new Error("媒体内容为空");
        if (shouldCancel && shouldCancel()) {
          const cancelled = new Error("cancelled");
          cancelled.cancelled = true;
          throw cancelled;
        }
        await writable.write(data.bytes);
        bytes = data.bytes.byteLength;
      } else {
      /* 公众号视频只能先在页面上下文取成 Blob（mpvideo 直链在后台/下载器里是 403），
       * 默认目录把 blob: 交给 chrome.downloads，自选目录由这里 fetch 同一个 blob:；
       * blob: 只对显式登记的 pageBlob 放行，不放开任意本地协议。 */
      const pageBlob = file.pageBlob === true && /^blob:/i.test(url);
      if (!pageBlob && !saveMediaUrlAllowed(url)) throw new Error("不支持的媒体地址");
      const controller = new AbortController();
      let idleTimer = null;
      const bumpIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => controller.abort(), SAVE_MEDIA_IDLE_MS);
      };
      let response;
      try {
        bumpIdle();
        response = await fetch(url, { credentials: pageBlob ? "omit" : "include", cache: "no-store", signal: controller.signal });
        /* 重定向后的最终地址也要复核：跳到内网/非 http(s) 一律拒绝。 */
        if (!pageBlob && !saveMediaUrlAllowed(response.url)) throw new Error("媒体地址重定向到不受支持的地址");
      } catch (error) {
        clearTimeout(idleTimer);
        if (error && error.name === "AbortError") throw new Error("读取媒体超时");
        throw new Error("读取媒体失败：" + String((error && error.message) || error));
      }
      try {
        if (!response.ok) throw new Error("媒体地址返回 HTTP " + response.status);
        const type = String(response.headers.get("content-type") || "").trim();
        if (type && !SAVED_MEDIA_TYPE.test(type)) throw new Error("媒体类型不受支持：" + type);
        const declared = Number(response.headers.get("content-length") || 0);
        if (declared > MAX_SAVED_MEDIA_BYTES) throw new Error("媒体文件过大");
        if (!response.body) throw new Error("媒体响应为空");
        const reader = response.body.getReader();
        try {
          while (true) {
            if (shouldCancel && shouldCancel()) {
              controller.abort();
              const cancelled = new Error("cancelled");
              cancelled.cancelled = true;
              throw cancelled;
            }
            bumpIdle();
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength) {
              bytes += value.byteLength;
              if (bytes > MAX_SAVED_MEDIA_BYTES) throw new Error("媒体文件过大");
              await writable.write(value);
            }
          }
        } finally {
          try { reader.releaseLock(); } catch { /* 忽略 */ }
        }
        if (!bytes) throw new Error("媒体内容为空");
      } catch (error) {
        if (error && error.name === "AbortError") throw new Error("读取媒体超时");
        throw error;
      } finally {
        clearTimeout(idleTimer);
      }
      }
    }
    await writable.close();
  } catch (error) {
    try { await writable.abort(); } catch { /* 忽略 */ }
    throw error;
  }
  return { ok: true, filename };
}

/* 单个媒体失效不阻断同篇笔记的正文与其余文件，但失败必须一路回传给调用方：
 * 以前这里只 console.warn 一句，UI 照样报「已保存」，
 * 结果是最该看到的东西（md 里的图链）指向一批并不存在的文件。
 *
 * 媒体（图片/视频）不在这里等 settle —— 一篇 65 图或一个 48MB 视频会把 SW 吊在一次长下载上。
 * 改成把 downloadId 交给 downloadList，整批下完后统一核一次状态，见 verifyDownloads。 */
async function downloadOne(file, dirHandle, taskId) {
  const filename = String(file.filename || "");
  if (filename.length > MAX_RELATIVE_PATH) {
    return { ok: false, filename, error: "filename too long (" + filename.length + ")" };
  }
  if (dirHandle) {
    if (!(await saveDirWritable(dirHandle))) {
      return { ok: false, filename, error: "自定义下载目录未授权，请打开扩展设置重新选择或授权该目录" };
    }
    try {
      return await writeFileToDir(dirHandle, file, taskId ? () => isCancelled(taskId) : null);
    } catch (error) {
      if (error && error.cancelled) return { ok: false, cancelled: true, filename, error: "已取消" };
      return { ok: false, filename, error: String((error && error.message) || error) };
    }
  }
  let id;
  try {
    id = await chrome.downloads.download({
      filename,
      url: file.url || dataUrl(file),
      /* 结论：同名文件一律覆盖，不用 uniquify / prompt。
       * 不用 "uniquify"：Chrome 是**逐文件**加 " (1)" 后缀，一篇 65 张图的笔记会变成
       *   xxx (1).png、yyy (1).jpg……而 md 里的引用是落盘前就按原名拼好的，
       *   当场全部脱钩——比覆盖更糟。
       * 不用 "prompt"：65 个文件弹 65 次对话框，不可用。
       * "overwrite" 的真实代价：同一天、同标题、同作者的两次抓取会互相覆盖。这是刻意选择——
       *   同一篇重抓本来就该幂等覆盖；跨笔记撞名概率低，且撞名时保留旧文件会让
       *   md 引用指向新内容，更危险。 */
      conflictAction: "overwrite",
    });
  } catch (error) {
    return { ok: false, filename, error: String((error && error.message) || error) };
  }
  /* 小文件（md / comments.json）当场等 settle，确知写完了再报成功。 */
  if (SETTLE_MIME.test(file.mime || "")) {
    const settled = await settleDownload(id);
    return settled.ok ? { ok: true } : { ok: false, filename, error: settled.error };
  }
  /* 媒体只登记 id，由 downloadList 统一核对，核不上的会进 failed。 */
  return { ok: true, filename, id };
}

/* 一批媒体下完后核对真实状态。
 *
 * 为什么必须核：chrome.downloads.download() 的 promise 在「下载条目建出来」时就 resolve，
 * 磁盘满、路径超长、被安全软件拦下都会在之后异步变成 interrupted。不核的后果不是少一个文件，
 * 而是 md 里留下指向不存在文件的图链，UI 还报「已提交」——正是本扩展最该避免的那种失败。
 *
 * 判据：
 *   complete    → 成功
 *   interrupted → 失败（带 chrome 给的 error 串）
 *   pending/in_progress → 还在写。图片多为 data: URL，通常毫秒级收尾；视频可能几十秒。
 *                         这里只在仍有 pending 时补等一次，剩下的按成功算——
 *                         正在进行的下载不构成失败证据，且 md 写完不影响它继续落盘。
 *   查不到记录  → 失败。核不上就是核不上，宁可让引用消失，也不留悬空链接。 */
const VERIFY_CHUNK = 16;
const VERIFY_RETRY_MS = 800;

/* DownloadsQuery.id 只接受**单个整数**，传数组会被 API 直接拒掉（不是返回空）。
 * 早期版本写的就是 { id: ids }，异常被 catch 吞成 []，于是每一张图都被判成
 * 「下载记录不存在」——字节明明落盘了，md 里却一条引用都没有。
 * 这里逐条查再拼起来；单条失败只丢那一条，不影响同一批的其它文件。 */
async function searchByIds(ids) {
  if (!ids.length) return [];
  const results = await Promise.all(
    ids.map(async (id) => {
      try {
        const items = await chrome.downloads.search({ id });
        return items && items[0] ? [items[0]] : [];
      } catch {
        return [];
      }
    })
  );
  return results.flat();
}

async function verifyDownloads(entries) {
  let done = 0;
  const failed = [];
  for (let i = 0; i < entries.length; i += VERIFY_CHUNK) {
    const chunk = entries.slice(i, i + VERIFY_CHUNK);
    let items = await searchByIds(chunk.map((item) => item.id));
    let byId = new Map((items || []).map((item) => [item.id, item]));

    const classify = () => {
      const pending = [];
      for (const entry of chunk) {
        if (entry.settled) continue;
        const item = byId.get(entry.id);
        if (!item) {
          entry.settled = true;
          failed.push({ filename: entry.filename, error: "下载记录不存在，无法确认已落盘" });
        } else if (item.state === "complete") {
          entry.settled = true;
          done++;
        } else if (item.state === "interrupted") {
          entry.settled = true;
          failed.push({ filename: entry.filename, error: item.error || "interrupted" });
        } else {
          pending.push(entry);
        }
      }
      return pending;
    };

    let pending = classify();
    if (pending.length) {
      await new Promise((resolve) => setTimeout(resolve, VERIFY_RETRY_MS));
      items = await searchByIds(pending.map((item) => item.id));
      byId = new Map((items || []).map((item) => [item.id, item]));
      pending = classify();
      /* 仍在写：按成功算。md 已引用它，而下载本身还在跑。 */
      for (const entry of pending) {
        if (entry.settled) continue;
        entry.settled = true;
        done++;
      }
    }
  }
  return { done, failed };
}

/* 返回 {done, failed:[{filename,error}], cancelled}。
 * 带 taskId 时每一轮都问一次是否已取消——用户点「取消」不该继续往下写盘。 */
async function downloadList(files, taskId) {
  let done = 0;
  const failed = [];
  const staged = [];
  const list = files || [];
  /* 空清单必须报错而不是回 {done:0, failed:[]}：调用方按「没有 failed 就是成功」判断，
   * 空清单会被读成「已保存」，而实际一个文件都没写（暂存被别的标签页清掉时就是这个样子）。 */
  if (!list.length) {
    return { done: 0, failed: [{ filename: "", error: "没有待下载的文件（暂存可能已被清空）" }], cancelled: false };
  }
  let saveDir = null;
  try {
    saveDir = await getSaveDirHandle();
  } catch (error) {
    /* 自选目录句柄读不出来（IndexedDB 损坏 / 扩展重载后权限失效）时，
     * 沿用 downloadOne 的「自定义下载目录未授权」文案，让内容脚本显示「目录未授权」
     * 并自动打开设置页重新授权；既不能静默退回默认下载目录，也不能丢掉弹出提示。 */
    const reason = "自定义下载目录未授权，请打开扩展设置重新选择或授权该目录（" +
      String((error && error.message) || error) + "）";
    return {
      done: 0,
      failed: list.map((file) => ({ filename: String((file && file.filename) || ""), error: reason })),
      cancelled: false,
      error: reason,
    };
  }
  for (const file of list) {
    if (taskId && isCancelled(taskId)) return { done, failed, cancelled: true };
    const result = await downloadOne(file, saveDir, taskId);
    if (result.cancelled) {
      failed.push({ filename: result.filename, error: result.error });
      return { done, failed, cancelled: true };
    }
    if (!result.ok) failed.push({ filename: result.filename, error: result.error });
    else if (result.id != null) staged.push({ filename: result.filename, id: result.id });
    else done++;
  }
  if (staged.length) {
    if (taskId && isCancelled(taskId)) {
      /* 已取消也核一遍：已经建出来的下载条目得如实回报，否则 UI 会以为一个都没写。 */
      const settled = await verifyDownloads(staged);
      return { done: done + settled.done, failed: failed.concat(settled.failed), cancelled: true };
    }
    const verified = await verifyDownloads(staged);
    done += verified.done;
    failed.push(...verified.failed);
  }
  return { done, failed, cancelled: false };
}

function extractRawNote(noteId) {
  const state = window.__INITIAL_STATE__;
  const detailMap = state && state.note && state.note.noteDetailMap;
  const detail = detailMap && detailMap[noteId];
  return detail && detail.note;
}

async function runInPage(tab, func, noteId, opts = {}) {
  const tabId = tab && tab.id;
  if (!tabId) return undefined;
  const results = await chrome.scripting.executeScript({
    world: "MAIN",
    target: { tabId },
    func,
    args: [noteId, opts],
  });
  return results && results[0] && results[0].result;
}

async function extractNoteData(noteId, opts) {
  const escapeBrackets = (value) => String(value || "").replace(/\[([^[]{0,6})\]/g, "［$1］");
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const getDetail = () => {
    const state = window.__INITIAL_STATE__;
    const map = state && state.note && state.note.noteDetailMap;
    return map && map[noteId];
  };
  const getNote = () => {
    const detail = getDetail();
    return detail && detail.note;
  };
  const liveCount = () => {
    const note = getNote();
    const images = note && Array.isArray(note.imageList) ? note.imageList : [];
    return images.filter((image) => image && image.livePhoto).length;
  };

  function readDomVideos() {
    const videoUrl = (video) => {
      if (!video) return "";
      const source = video.querySelector("source");
      return video.currentSrc || video.src || (source && source.src) || "";
    };
    const valid = (url) => /^https?:/i.test(url) && /(\.mp4|sns-video|video)/i.test(url);
    const slideSelectors = [".media-container .swiper-slide", ".note-slider .swiper-slide", ".swiper-slide"];
    for (const selector of slideSelectors) {
      const slides = [...document.querySelectorAll(selector)];
      if (!slides.length) continue;
      const seen = new Set();
      const videos = [];
      slides.forEach((slide, index) => {
        const url = videoUrl(slide.querySelector("video"));
        if (!valid(url) || seen.has(url)) return;
        seen.add(url);
        const rawIndex = slide.dataset && slide.dataset.swiperSlideIndex;
        const order = rawIndex != null && rawIndex !== "" && !Number.isNaN(Number(rawIndex)) ? Number(rawIndex) : index;
        videos.push({ src: url, order });
      });
      if (videos.length) return videos.sort((a, b) => a.order - b.order);
    }
    for (const selector of [".media-container video", ".note-container video", "#noteContainer video"]) {
      const seen = new Set();
      const videos = [];
      [...document.querySelectorAll(selector)].forEach((video, index) => {
        const url = videoUrl(video);
        if (!valid(url) || seen.has(url)) return;
        seen.add(url);
        videos.push({ src: url, order: index });
      });
      if (videos.length) return videos;
    }
    return [];
  }

  function findLiveUrl(value, seen = new Set()) {
    if (!value || typeof value !== "object" || seen.has(value)) return "";
    seen.add(value);
    if (typeof value.masterUrl === "string" && value.masterUrl) return value.masterUrl;
    if (Array.isArray(value.backupUrls) && value.backupUrls[0]) return value.backupUrls[0];
    for (const key of Object.keys(value)) {
      const url = findLiveUrl(value[key], seen);
      if (url) return url;
    }
    return "";
  }

  function readImage(item) {
    if (!item) return { imageUrl: "", width: 0, livePhoto: "" };
    const infoList = Array.isArray(item.infoList) ? item.infoList : [];
    let imageUrl = item.url || "";
    const byScene = (scene) => {
      if (!scene) {
        const first = infoList[0];
        return typeof first === "string" ? first : (first && first.url) || "";
      }
      const match = infoList.find((info) => info && info.imageScene === scene);
      return (match && match.url) || "";
    };
    for (const scene of ["FD_PRV_WEBP", "CRD_PRV_WEBP", "FD_WM_WEBP", "CRD_WM_WEBP", ""]) {
      if (imageUrl) break;
      imageUrl = byScene(scene);
    }
    let livePhoto = typeof item.livePhoto === "string" ? item.livePhoto : findLiveUrl(item.livePhoto);
    if (!livePhoto && item.livePhoto) livePhoto = findLiveUrl(item.stream);
    return { imageUrl, width: item.width, livePhoto };
  }

  function bestVideo(note) {
    const stream = note && note.video && note.video.media && note.video.media.stream;
    /* 注意：这个函数会被 toString 后注入页面 MAIN 世界执行，不能引用 background 模块里的
     * RN/常量——只能用参数和函数体内的东西。逻辑必须与 js/rn-format.js 的
     * streamHasAudio / videoOptions / pickDefaultQuality 保持一致：
     *   ① 是否有音轨：新版小红书高分辨率 fMP4 的 audioBitrate/audioDuration/audioChannels
     *      全是 0（音频拆到 media_v2.audio_stream），只有 format=mp4 的渐进流带音轨；
     *   ② 按「宽x高」去重：同分辨率有声优先于无声，都同状态再留码率高的；
     *   ③ 像素降序后，默认取「有声档里短边 ≤1080P 的最高一档」。
     * 不这样做的后果：默认下载到 4K 无声 fMP4，用户拿到的视频没有声音。 */
    const hasAudio = (item) => {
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
    };
    const seen = Object.create(null);
    const options = [];
    for (const codec of Object.keys(stream || {})) {
      const arr = stream[codec];
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        if (!item) continue;
        const candidate = item.masterUrl || (Array.isArray(item.backupUrls) && item.backupUrls[0]) || "";
        if (!candidate) continue;
        const width = Number(item.width) || 0;
        const height = Number(item.height) || 0;
        const pixels = width * height;
        const rank = Number(item.avgBitrate) || Number(item.videoBitrate) || Number(item.bitrate) || Number(item.size) || 0;
        const audio = hasAudio(item);
        const pref = audio === false ? 0 : 1;
        const key = pixels > 0 ? width + "x" + height : "u:" + candidate;
        const prev = seen[key];
        if (prev) {
          if (pref > prev.pref || (pref === prev.pref && rank > prev.rank)) {
            prev.url = candidate;
            prev.rank = rank;
            prev.pref = pref;
          }
          continue;
        }
        const entry = { url: candidate, width, height, px: pixels, rank, pref };
        seen[key] = entry;
        options.push(entry);
      }
    }
    options.sort((a, b) => b.px - a.px || b.rank - a.rank);
    if (!options.length) return "";
    /* 默认档（没有收到面板显式 videoUrl 时的兜底）：有声（或旧数据无音轨字段）的档位
     * 里取像素最大、同像素码率最高的一档；没有任何有声档时才退回无声档。
     * 不再按 1080P 限制——面板的 pickDefaultQuality 负责「短边 ≤1080P」的偏好，
     * 并会把选中档的 URL 显式传给后台；这里保持旧 API 的「缺省选面积最大档」语义。 */
    const withAudio = options.filter((e) => e.pref === 1);
    const pool = withAudio.length ? withAudio : options;
    let best = null;
    for (const e of pool) {
      if (!best || e.px > best.px || (e.px === best.px && e.rank > best.rank)) best = e;
    }
    return best ? best.url : "";
  }

  let domVideos = [];
  try {
    domVideos = readDomVideos();
    const note = getNote();
    if (note && (note.type || "normal") !== "video" && domVideos.length && !liveCount()) {
      // 实况数据由页面异步补进 INITIAL_STATE，短暂等待比过早退回普通图片更可靠。
      for (let retry = 0; retry < 8; retry++) {
        await sleep(250);
        if (liveCount()) break;
        domVideos = readDomVideos();
      }
    }
  } catch (error) {
    // DOM 兜底失败不应影响 INITIAL_STATE 中已有的图文数据。
  }

  const detail = getDetail();
  const note = detail && detail.note;
  if (!note) return undefined;

  const noteType = note.type || "normal";
  /* 视频笔记的 imageList 按封面/海报处理，由面板的「封面 下载/跳过」单独控制。
   * 默认保留；skipMedia 在视频贴只排除封面，不会误删后面追加的视频或评论配图。 */
  const images = (Array.isArray(note.imageList) ? note.imageList : []).map(readImage).filter((image) => Number(image.width) > 0);
  const files = [];
  const useDom = noteType !== "video" && images.length > 0 && images.every((image) => !image.livePhoto) && domVideos.length === images.length;
  const saveImages = noteType !== "video" || !opts.skipMedia;
  if (saveImages) images.forEach((image, index) => {
    files.push({ path: image.imageUrl, width: image.width, type: "note", video: false });
    if (image.livePhoto) files.push({ path: image.livePhoto, width: 0, type: "note", video: true });
    else if (useDom) files.push({ path: domVideos[index].src, width: 0, type: "note", video: true });
  });

  if (noteType === "video") {
    const url = bestVideo(note);
    if (url) files.push({ path: url, width: 0, type: "note", video: true });
  }
  files.forEach((file, index) => {
    file.id = noteId + "_" + index;
  });

  const comments = [];
  if (opts.withComment) {
    const source = (detail.comments && detail.comments.list) || (note.comments && note.comments.list) || [];
    const readComment = (comment, withReplies, root) => {
      const user = comment.userInfo || {};
      const rootId = root == null ? comment.id : root;
      const pictures = [];
      (comment.pictures || []).forEach((picture, index) => {
        const image = readImage({ infoList: picture.infoList });
        if (!image.imageUrl) return;
        const file = { path: image.imageUrl, width: image.width, type: "comment", id: comment.id + "_" + index, root: rootId, video: false };
        files.push(file);
        pictures.push(file);
      });
      return {
        createTime: comment.createTime,
        content: escapeBrackets(comment.content),
        id: comment.id,
        ipLocation: comment.ipLocation || "",
        likeCount: comment.likeCount,
        pictures,
        user: { id: user.userId, username: user.nickname },
        subComments: withReplies ? (comment.subComments || []).map((reply) => readComment(reply, false, rootId)) : [],
      };
    };
    for (const comment of source) comments.push(readComment(comment, true));
  }

  if (opts.skipMedia && noteType !== "video") {
    files.length = 0;
    for (const comment of comments) {
      comment.pictures.length = 0;
      for (const reply of comment.subComments || []) reply.pictures.length = 0;
    }
  }

  return {
    noteTitle: note.title,
    noteCreateDate: note.time || note.lastUpdateTime || Date.now(),
    noteUser: note.user ? { id: note.user.userId, username: note.user.nickname } : null,
    noteTags: (note.tagList || []).map((tag) => tag.name),
    noteType,
    noteContent: escapeBrackets(note.desc),
    noteImageList: files,
    noteId,
    noteComments: comments,
  };
}

function inferExtension(url) {
  if (url.includes("jpeg")) return ".jpg";
  if (url.includes("jpg")) return ".jpg";
  if (url.includes("webp")) return ".webp";
  if (url.includes("mp4")) return ".mp4";
  if (url.includes("png")) return ".png";
  return ".jpg";
}

function normalizeMediaUrl(value, options = {}) {
  try {
    let url = String(value || "");
    const cdnIndex = url.indexOf("sns-webpic-qc.xhscdn.com/");
    if (cdnIndex >= 0) {
      let end = url.indexOf("!");
      if (end <= cdnIndex) end = url.length;
      const parts = url.substring(cdnIndex, end).split("/");
      parts.splice(0, 3);
      url = "https://sns-img-bd.xhscdn.com/" + parts.join("/");
      if (options.fileInfo && options.fileInfo.width) {
        url += "?imageView2/2/w/" + options.fileInfo.width + "/format/jpg";
      }
    }
    return /^http:\/\/(sns-[a-z0-9-]+\.xhscdn\.com\/)/i.test(url) ? "https://" + url.substring(7) : url;
  } catch (error) {
    return value;
  }
}

function commentTime(value) {
  const date = new Date(value);
  return date.getFullYear() + "-" + (date.getMonth() + 1) + "-" + date.getDate() + " " +
    date.getHours() + ":" + date.getMinutes() + ":" + date.getSeconds();
}

/* 评论区格式与三站共用 RN.commentsMarkdown：一条一级评论一个有序列表项，
 * 作者头像/主页链接/IP 归属这些站内信息不进正文——它们没法在纯 markdown 里体面地表达，
 * 硬写成 <a>/<small> 只会在编辑器里变成一坨标签。IP 归属并进时间，和什么值得买一致。
 * 评论配图仍然入清单，引用挂在文字后面，不丢内容。 */
function appendComments(body, note, files, filePaths, layout) {
  const contentOf = (item) => {
    let text = String((item && item.content) || "").replace(/\s*\n\s*/g, " ").trim();
    const pictures = ((item && item.pictures) || [])
      .map((picture) => filePaths[picture.id])
      .filter(Boolean)
      .map((path) => `![](${globalThis.__RN.rel(path)})`);
    if (pictures.length) text = [text, pictures.join(" ")].filter(Boolean).join(" ");
    return text;
  };
  const timeOf = (item) => {
    const stamp = commentTime(item.createTime);
    return item.ipLocation ? stamp + " · " + item.ipLocation : stamp;
  };
  const toComment = (item) => ({
    author: (item.user && item.user.username) || "匿名",
    time: timeOf(item),
    text: contentOf(item),
    replies: (item.subComments || []).map((reply) => ({
      author: (reply.user && reply.user.username) || "匿名",
      time: timeOf(reply),
      text: contentOf(reply),
    })),
  });

  const section = globalThis.__RN.commentsMarkdown((note.comments || []).map(toComment));
  if (!section) return body;

  const path = layout.mediaStem + "-comments.json";
  files.push({ filename: layout.comments, text: JSON.stringify(note.comments), mime: "application/json" });
  return body + "\n\n" + section + `\n\n[评论](${globalThis.__RN.rel(path)})\n`;
}

async function assembleAndStore(downloadId, note, options) {
  if (!options.rnOnly || isCancelled(downloadId)) return;
  const RN = globalThis.__RN;
  const rawTitle = note.rawTitle || "";
  const nick = (note.user && note.user.username) || "";
  const timeMs = note.createDate || Date.now();
  const layout = RN.layout(rawTitle, nick, timeMs);

  let content = note.content || "";
  for (const tag of note.tags || []) {
    content = content.replaceAll(`#${tag}[话题]#`, "").replaceAll(`#${tag}［话题］#`, "");
  }
  let body = "# " + (rawTitle.trim() || "未命名文件") + "\n\n" + content + "\n";
  const files = [];
  const filePaths = Object.create(null);
  const commentRoots = Object.create(null);
  (note.comments || []).forEach((comment, index) => {
    if (comment && comment.id) commentRoots[comment.id] = index + 1;
  });
  let bodyIndex = 0;
  let imageIndex = 0;
  let videoIndex = 0;
  let commentImageIndex = 0;

  for (const file of note.fileInfos) {
    const source = file.fileUrl && file.fileUrl.url ? file.fileUrl.url : file.fileUrl;
    if (/^(blob|data):/i.test(source || "")) continue;
    const url = normalizeMediaUrl(source, { fileInfo: file });
    const video = !!file.video || /\.(?:mp4|mov|m4v)(\?|$)/i.test(url);
    const extension = video ? ".mp4" : (/(?:format\/jpg|\.jpe?g)/i.test(url) ? ".jpg" : inferExtension(url));
    const isComment = file.type === "comment";
    let path;
    if (isComment) {
      const root = commentRoots[file.root] || 0;
      path = RN.commentPath(layout.mediaStem, root, ++commentImageIndex, extension);
    } else {
      path = video
        ? RN.mediaPath(layout.mediaStem, ++videoIndex, extension, true)
        : RN.mediaPath(layout.mediaStem, ++imageIndex, extension);
      body += `\n![${++bodyIndex}](${RN.rel(path)})\n`;
    }
    if (file.id) filePaths[file.id] = path;
    files.push({ filename: layout.prefix + path, url });
  }

  if (options.withComment && note.comments && note.comments.length) {
    body = appendComments(body, note, files, filePaths, layout);
  }

  // 用户可能在 MAIN 世界取数或组装期间取消，取消后绝不留下可下载清单。
  if (isCancelled(downloadId)) return;
  const markdown = RN.frontmatter({
    title: rawTitle,
    nick,
    timeMs,
    type: note.noteType,
    counts: { images: imageIndex, videos: videoIndex },
    noteId: note.noteId,
    tags: note.tags,
  }) + "\n\n" + body.replace(/\n+$/, "") + "\n";
  files.push({ filename: layout.md, text: markdown, mime: "text/markdown" });
  await putFiles(downloadId + ":rn", files);
}

async function saveData(tab, downloadId, options) {
  const raw = await runInPage(tab, extractNoteData, downloadId, options);
  if (!raw || isCancelled(downloadId)) return;
  const note = {
    rawTitle: raw.noteTitle || "",
    createDate: raw.noteCreateDate,
    user: raw.noteUser,
    tags: raw.noteTags,
    content: raw.noteContent,
    noteId: raw.noteId,
    noteType: raw.noteType,
    comments: raw.noteComments,
    fileInfos: (raw.noteImageList || []).map((file) => ({
      ...file,
      fileUrl: file.path,
      video: !!file.video,
    })),
  };
  if (options.videoUrl) {
    const video = note.fileInfos.find((file) => file.video);
    if (video) video.fileUrl = options.videoUrl;
  }
  await assembleAndStore(downloadId, note, {
    withComment: !!options.withComment,
    rnOnly: !!options.rnOnly,
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      switch (message.type) {
      case "cancel": {
        /* content/index.js 发 cancel 时不带 downloadId，必须保留「全部任务取消」的语义；
         * 带 id 时只取消那一条，两个标签页互不牵连。 */
        const id = message.data && message.data.downloadId;
        if (id) {
          const task = tasks.get(id);
          if (task) task.cancelled = true;
        } else {
          tasks.forEach((task) => {
            task.cancelled = true;
          });
        }
        return undefined;
      }
      case "getNote":
        return runInPage(sender.tab, extractRawNote, message.downloadId);
      case "saveData":
        startTask(message.downloadId);
        try {
          await saveData(sender.tab, message.downloadId, message);
        } finally {
          endTask(message.downloadId);
        }
        return undefined;
      case "download": {
        /* download 是 saveData 之后的独立消息，这里重新登记任务，
         * 用户在这期间点取消才能被 downloadList 感知到。 */
        startTask(message.downloadId);
        try {
          const data = await getFiles(message.downloadId + ":rn");
          return await downloadList(data && data.files, message.downloadId);
        } finally {
          endTask(message.downloadId);
        }
      }
      /* downloadFiles / downloadUrl 默认不带 taskId，返回里的 cancelled 恒为 false。
       * 这两条消息原本来自没有取消入口的页面（豆瓣/微博/少数派/下厨房/值得买/Discuz/公众号），
       * 消息里也没有 downloadId 可以挂任务。现在 clip-common 的 deliver 会带上
       * data.taskId（同一套 downloadId），这里就顺手接上——带则逐轮问取消，
       * 不带则维持原样，不造一个永远不成立的钩子。
       *
       * 注意这里只登记、不注销：一个任务对应 deliver 的整个生命周期（可能几十批），
       * 每批都 endTask 的话，落在批与批之间的那次取消会找不到任务而变成空操作，
       * 下一批照旧写盘。注销由 deliver 收尾时发来的 taskEnd 负责。 */
      case "downloadFiles": {
        const files = message.data && message.data.files || [];
        const taskId = (message.data && message.data.taskId) || "";
        /* 空批次直接回成功：调用方按批下发，一页图里失败的图已经进了 failedWrite，
         * 不会再发空批。真收到空批时不该谎报失败（与 downloadList 的空清单判定区分开）。 */
        if (!files.length) return { done: 0, failed: [], cancelled: false };
        if (!taskId) return await downloadList(files);
        startTask(taskId);
        return await downloadList(files, taskId);
      }
      case "taskEnd": {
        /* deliver 结束（正常、取消、异常都一样）时注销任务。
         * 标签页中途被关掉时这一条不会来，条目会留到 SW 被回收——几条内存记录，
         * 比每批注销导致取消漏判划算。 */
        endTask(message.data && message.data.taskId);
        return undefined;
      }
      case "downloadUrl": {
        const data = message.data || {};
        const files = [{ filename: data.filename, url: data.url }];
        if (data.md && data.mdFilename) {
          files.push({ filename: data.mdFilename, text: data.md, mime: "text/markdown" });
        }
        return await downloadList(files);
      }
      case "open-settings": {
        /* 自选下载目录权限失效时由内容脚本触发：直接打开设置页让用户重新选文件夹。 */
        try { chrome.runtime.openOptionsPage(); } catch { /* 忽略 */ }
        return { ok: true };
      }
      case "fetchText": {
        /* 只给谷德适配器调用腾讯公开 getinfo；不做任意 URL 的通用代理。 */
        const raw = message.data && message.data.url;
        try {
          const url = new URL(raw || "");
          if (url.origin !== "https://vv.video.qq.com" || url.pathname !== "/getinfo") {
            return { ok: false, error: "unsupported endpoint" };
          }
          const response = await fetch(url, { credentials: "omit" });
          const text = await response.text();
          if (text.length > 1024 * 1024) return { ok: false, error: "response too large" };
          return { ok: response.ok, status: response.status, text };
        } catch (error) {
          return { ok: false, error: String(error?.message || error) };
        }
      }
      case "fetchMedia": {
        /* 图床只认页面 Referer 时，内容脚本的 fetch 既被 CORS 拦、带不了来源，
         * 而这里（带 host 权限 + rules/douban-referer.json / rules/weibo-referer.json
         * 补 Referer）能拿到 200。取回字节再交给内容脚本拼 data: URL，绕开跨域读取限制。
         *
         * error 串是对 content/ 的公开契约，会原样写进 md 尾注与状态栏，改动前先通知对侧：
         *   missing url / unsupported scheme / host not allowed / HTTP <status> /
         *   not image: <content-type> / too large / timeout / <底层异常 message>
         * 一律短、英文、可直接展示；要中文化请在 content 侧映射，别改这里的字面量。 */
        const url = message.data && message.data.url;
        if (!url) return { ok: false, error: "missing url" };
        if (!/^https?:/i.test(url)) return { ok: false, error: "unsupported scheme" };
        /* 只代理已知图床。这个接口本质上是「让扩展带着 host 权限替任意页面取任意
         * URL」，不设白名单就等于把 SW 变成一个只挡 content-type 的开放代理；
         * 页面上的第三方脚本或将来某个站点的注入都能拿它扫内网/探端口（返回的
         * 错误码就足以区分服务是否在跑）。白名单只放本扩展各站点实际使用的图床，
         * 新增站点时按需往这里加域名。 */
        if (!mediaHostAllowed(url)) return { ok: false, error: "host not allowed" };
        const MAX_BYTES = 15 * 1024 * 1024;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
          const response = await fetch(url, { signal: controller.signal });
          if (!response.ok) return { ok: false, error: "HTTP " + response.status };
          /* 图床 200 也可能回一张 HTML 错误页/验证页，类型不对就不往下走，
           * 否则 base64 出来的是网页，存成 .png 一张都打不开。 */
          const type = response.headers.get("content-type") || "";
          if (!/^image\//i.test(type)) return { ok: false, error: "not image: " + (type || "(none)") };
          /* content-length 可能不存在（chunked/压缩），Number(null) 是 0 而不是
           * NaN，直接比会静默跳过预检；写死 || 0 让语义显式。真正的上限仍由下面
           * 读取后的字节数兜底。 */
          if (Number(response.headers.get("content-length") || 0) > MAX_BYTES) return { ok: false, error: "too large" };
          const buffer = await response.arrayBuffer();
          if (buffer.byteLength > MAX_BYTES) return { ok: false, error: "too large" };
          const bytes = new Uint8Array(buffer);
          let binary = "";
          for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
          }
          return { ok: true, type, base64: btoa(binary) };
        } catch (error) {
          if (error && error.name === "AbortError") return { ok: false, error: "timeout" };
          return { ok: false, error: String((error && error.message) || error) };
        } finally {
          clearTimeout(timer);
        }
      }
      case "clearData":
        /* 必须带 downloadId：不带时以前走 store.clear()，会把整个 keyval-store 抹掉——
         * 另一个标签页正在保存的任务（`<它的 id>:rn`）也一起没了，那边 download 取到
         * undefined，0 个文件却报成功。现在缺 id 直接拒绝，让调用方的 bug 当场暴露。 */
        if (!message.downloadId) {
          return { error: "clearData requires downloadId" };
        }
        await clearFiles(message.downloadId + ":rn");
        return undefined;
      default:
        return false;
      }
    } catch (error) {
      const text = String((error && error.message) || error);
      /* 下载类消息既有调用方读 res.failed、也有调用方读 res.error：
       * 用本次请求里真实的文件名填 failed，同时保留 error 字段，
       * 避免出现 filename:"" 时按文件名反查匹配不上而误报「已保存」。 */
      if (message && /^(?:download|downloadFiles|downloadUrl)$/.test(message.type)) {
        let files = [];
        if (message.type === "downloadFiles") files = (message.data && message.data.files) || [];
        else if (message.type === "downloadUrl") {
          const data = message.data || {};
          files = [{ filename: data.filename }];
          if (data.mdFilename) files.push({ filename: data.mdFilename });
        }
        else {
          const stored = await getFiles(message.downloadId + ":rn").catch(() => null);
          files = (stored && stored.files) || [];
        }
        return {
          done: 0,
          failed: files.map((file) => ({ filename: String((file && file.filename) || ""), error: text })),
          cancelled: false,
          error: text,
        };
      }
      return { error: text };
    }
  })().then(sendResponse, (error) => sendResponse({ error: String((error && error.message) || error) }));
  return true;
});

/* 图床放行规则走静态声明（manifest 的 declarative_net_request → rules/douban-referer.json、
 * rules/weibo-referer.json），不在这里动态注册：静态规则在扩展加载时就生效，不依赖 service worker 被唤醒。
 * 只补 Referer 请求头，不试图改响应头绕 CORS —— 实测改响应头对页面内 fetch 的 CORS 检查无效，
 * 但补 Referer 后后台 fetch 能直接 200，所以字节统一由 background 代取。 */
