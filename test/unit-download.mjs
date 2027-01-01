/* md / comments.json 的「确知写完了才报成功」
 *
 * chrome.downloads.download() 的 promise 在**下载条目建出来**时就 resolve，
 * 磁盘满、路径超长、权限不足这类失败会在之后异步变成 interrupted——
 * 只等 promise 的话，`downloadOne` 一律返回 ok，UI 报「已保存」而文件根本不存在。
 *
 * 所以对小文件（text/markdown、application/json）加一层有界等待：
 *   onChanged 收到 complete    → 成功
 *   onChanged 收到 interrupted → 失败，带上 Chrome 给的 error code
 *   3 秒内什么都没有            → 按成功（宁可漏报，不把杀软扫尾误判成失败）
 * 视频/大图不进这条路：等待会把 service worker 吊在一次长下载上。
 *
/* 这个用例守八件事（后几条是行为契约，只断结果不够）：
 *   ① interrupted → failed 带 error，且不影响同一批里的其他文件
 *   ② complete → failed 为空
 *   ③ 一直 in_progress → 超时按成功，且**耗时 ≥ 3000ms**（证明等待真的发生）
 *   ④ 媒体不进 3 秒长等待，但仍要批量核对：in_progress **不算失败**
 *   ⑤ comments.json 同样走等待，并且**事件一到就收尾**（不等满 3 秒）
 *   ⑥ 事件全错过、3s 后才是 interrupted → 超时点的终局校验必须抓到（否则误报成功）
 *   ⑦ 媒体 interrupted → 必须进 failed（改之前这里一律报成功，md 里留下悬空链接）
 *   ⑧ 媒体查不到下载记录 → 必须进 failed（核不上就是核不上，宁可让引用消失）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, "..");

const fails = [];
const ok = (cond, msg) => {
  console.log((cond ? "  PASS  " : "  FAIL  ") + msg);
  if (!cond) fails.push(msg);
};

/* ---------- 可编程的 chrome 桩 ----------
 * plan 是队列：每次 downloads.download 消费一条，描述这个 id 的结局。
 *   search   —— search({id}) 回报的 state（complete / interrupted / in_progress）
 *   searchSeq—— 按次覆盖 search 的返回值（数组，每次调用 shift 一个；元素可为 state
 *               字符串或 {state,error}），用来测「首次 in_progress、超时点才 interrupted」
 *   error    —— 上面那条 state 对应的 error code
 *   emit     —— 主动发一次 onChanged（{state, error, after:毫秒}），用来测事件路径
 */
let listener;
let seq = 0;
const calls = [];
const plan = [];
const states = new Map();
const handlers = new Set();

/* ---------- 极简 IndexedDB 桩 ----------
 * background.js 的暂存清单走 keyval-store，[11] 要验证「download 从库里取不到清单」
 * 时的行为，所以这里必须真的能 get/put/delete。只实现用到的那三个方法：
 * 每个操作返回一个带 result 的 request，事务在下一个微任务 complete。
 */
const store = new Map();
const fakeRequest = (compute) => {
  const request = {};
  queueMicrotask(() => {
    try {
      request.result = compute();
    } catch (error) {
      request.error = error;
    }
  });
  return request;
};
const fakeStore = {
  get: (key) => fakeRequest(() => store.get(key)),
  put: (value, key) => fakeRequest(() => { store.set(key, value); return key; }),
  delete: (key) => fakeRequest(() => { store.delete(key); return undefined; }),
  clear: () => fakeRequest(() => { store.clear(); return undefined; }),
};
const fakeDb = {
  objectStoreNames: { contains: () => true },
  createObjectStore: () => fakeStore,
  transaction: () => {
    const transaction = {};
    Object.defineProperty(transaction, "objectStore", { value: () => fakeStore });
    queueMicrotask(() => queueMicrotask(() => transaction.oncomplete && transaction.oncomplete()));
    return transaction;
  },
  close: () => {},
};
globalThis.indexedDB = {
  open: () => {
    const request = { result: fakeDb };
    queueMicrotask(() => request.onsuccess && request.onsuccess());
    return request;
  },
};

globalThis.chrome = {
  runtime: { onMessage: { addListener(fn) { listener = fn; } } },
  scripting: { async executeScript() { return [{ result: undefined }]; } },
  downloads: {
    async download(options) {
      calls.push(options);
      const id = ++seq;
      const spec = plan.shift() || { search: "complete" };
      /* spec.missing：条目建得出来但 Chrome 那边查不到记录（真实场景是记录被清理/竞态），
       * 用来测「核不上就报失败」。所以这条不登记进 states。 */
      if (!spec.missing) states.set(id, spec);
      if (spec.emit) {
        setTimeout(() => {
          const delta = { id, state: { current: spec.emit.state } };
          if (spec.emit.error) delta.error = { current: spec.emit.error };
          for (const fn of [...handlers]) fn(delta);
        }, spec.emit.after == null ? 0 : spec.emit.after);
      }
      return id;
    },
    async search({ id: wanted }) {
      /* 真实 Chrome 的 DownloadsQuery.id 只接受单个整数，传数组会被 schema 校验直接拒掉。
       * 早期这个桩「好心」支持了数组，于是 searchByIds({id:[…]}) 这种错误写法在单测里
       * 一路绿灯，到真机上却每次抛异常被 catch 成 []，65 张图全被判成「查不到记录」，
       * md 里一条图片引用都没有。桩必须和真 API 一样严格，否则它只会替代码撒谎。 */
      if (Array.isArray(wanted)) {
        throw new TypeError("Invalid value for argument 1. Property 'id': Expected 'integer' but got 'array'");
      }
      if (!Number.isInteger(wanted)) {
        throw new TypeError("Invalid value for argument 1. Property 'id': Expected 'integer'");
      }
      const ids = [wanted];
      const specOf = (id) => {
        const spec = states.get(id) || {};
        let state = spec.search || "complete";
        let error = spec.error;
        /* searchSeq 按调用顺序消费：第 1 次是监听落地兜竞态，第 2 次是 3s 超时点的终局校验。
         * 元素可以是 state 字符串，也可以是 { state, error }。 */
        if (Array.isArray(spec.searchSeq) && spec.searchSeq.length) {
          const next = spec.searchSeq.shift();
          if (typeof next === "string") state = next;
          else if (next && typeof next === "object") {
            state = next.state || state;
            error = next.error || error;
          }
        }
        return { state, error };
      };
      const out = [];
      for (const id of ids) {
        const spec = states.get(id);
        if (!spec) continue;                 // 记录不存在 → 不返回条目
        const { state, error } = specOf(id);
        const item = { id, state };
        if (error) item.error = error;
        out.push(item);
      }
      return out;
    },
    onChanged: {
      addListener(fn) { handlers.add(fn); },
      removeListener(fn) { handlers.delete(fn); },
    },
  },
};

await import(pathToFileURL(path.join(EXT, "js/background.js")).href);
const ask = (message) => new Promise((resolve) => listener(message, { tab: { id: 7 } }, resolve));
const md = (filename = "标题/a.md") => ({ type: "downloadFiles", data: { files: [{ filename, text: "# x", mime: "text/markdown" }] } });

console.log("\n[1] md 异步 interrupted");
plan.push({ search: "interrupted", error: "Invalid filename" });
let res = await ask(md());
ok(res.failed.length === 1, "failed 里有一条");
ok(res.failed[0] && res.failed[0].error === "Invalid filename", "error 原样透传：" + (res.failed[0] || {}).error);
ok(res.failed[0] && res.failed[0].filename === "标题/a.md", "failed 里带得出是哪个文件");
ok(res.done === 0, "done 不计这条");

console.log("\n[2] md complete");
plan.push({ search: "complete" });
res = await ask(md());
ok(res.failed.length === 0 && res.done === 1, "成功且 failed 为空");
ok(res.cancelled === false, "cancelled 为 false");

console.log("\n[3] md 一直 in_progress → 3s 超时按成功");
plan.push({ search: "in_progress" });
let t0 = Date.now();
res = await ask(md());
let took = Date.now() - t0;
ok(res.done === 1 && res.failed.length === 0, "超时按成功，不误报");
ok(took >= 3000, `耗时 ${took}ms ≥ 3000ms（有界等待确实发生了）`);

console.log("\n[4] 媒体不卡 3 秒长等待，但仍要核对");
plan.push({ search: "in_progress" }); // 仍在写：不算失败，只补等一次 800ms
t0 = Date.now();
res = await ask({ type: "downloadFiles", data: { files: [{ filename: "images/a.jpg", url: "https://cdn.test/a.jpg" }] } });
took = Date.now() - t0;
ok(took < 2000, `媒体耗时 ${took}ms < 2000ms（没走 3 秒长等待）`);
ok(res.done === 1 && res.failed.length === 0, "仍在写的媒体按成功算，不误报");

console.log("\n[5] comments.json 也走等待，且事件一到就收尾");
plan.push({ search: "in_progress", emit: { state: "complete", after: 30 } });
t0 = Date.now();
res = await ask({ type: "downloadFiles", data: { files: [{ filename: "标题/a-comments.json", text: "[]", mime: "application/json" }] } });
took = Date.now() - t0;
ok(res.done === 1 && res.failed.length === 0, "onChanged complete → 成功");
ok(took >= 20 && took < 3000, `耗时 ${took}ms：等到了事件，没等满超时`);

console.log("\n[6] 事件路径：search 报 in_progress，18ms 后 interrupted");
plan.push({ search: "in_progress", emit: { state: "interrupted", error: "FILE_NO_SPACE", after: 18 } });
t0 = Date.now();
res = await ask(md());
took = Date.now() - t0;
ok(res.failed.length === 1 && res.failed[0].error === "FILE_NO_SPACE", "onChanged 的 error code 原样透传");
ok(took < 1000, `耗时 ${took}ms：事件到了就收尾，没等满 3 秒`);

console.log("\n[7] 同批多个文件互不牵连");
plan.push({ search: "complete" }, { search: "interrupted", error: "Invalid filename" }, { search: "complete" });
res = await ask({
  type: "downloadFiles",
  data: {
    files: [
      { filename: "a/1.md", text: "# 1", mime: "text/markdown" },
      { filename: "a/2.md", text: "# 2", mime: "text/markdown" },
      { filename: "a/3.md", text: "# 3", mime: "text/markdown" },
    ],
  },
});
ok(res.done === 2 && res.failed.length === 1, "2 成 1 败，逐条如实计数");
ok(res.failed[0].filename === "a/2.md", "失败的正是第 2 条");

console.log("\n[8] 3s 后才 interrupted：超时点的终局校验必须抓到");
plan.push({ searchSeq: ["in_progress", { state: "interrupted", error: "FILE_NO_SPACE" }] });
const t8 = Date.now();
const slow = await ask(md("标题/slow.md"));
const dt8 = Date.now() - t8;
ok(slow.failed.length === 1, "超时点查到 interrupted 时按失败报（改之前这里会报成功）");
ok(slow.failed[0] && slow.failed[0].error === "FILE_NO_SPACE", "error 原样透传：" + (slow.failed[0] || {}).error);
ok(slow.done === 0, "done 不计这条");
ok(dt8 >= 3000 && dt8 < 6000, `等待仍有界、没被拖长（实际 ${dt8}ms）`);

console.log("\n[9] 媒体 interrupted 必须进 failed（改之前一律报成功）");
plan.push({ search: "interrupted", error: "FILE_NO_SPACE" });
res = await ask({ type: "downloadFiles", data: { files: [{ filename: "images/full.jpg", url: "https://cdn.test/full.jpg" }] } });
ok(res.failed.length === 1, "磁盘满的图片进 failed");
ok(res.failed[0] && res.failed[0].error === "FILE_NO_SPACE", "error 原样透传：" + (res.failed[0] || {}).error);
ok(res.failed[0] && res.failed[0].filename === "images/full.jpg", "failed 里带得出是哪个文件");
ok(res.done === 0, "done 不计这条");

console.log("\n[10] 媒体查不到下载记录 → 失败");
plan.push({ missing: true });
res = await ask({ type: "downloadFiles", data: { files: [{ filename: "images/ghost.jpg", url: "https://cdn.test/ghost.jpg" }] } });
ok(res.failed.length === 1, "核不上记录时按失败报");
ok(res.done === 0, "done 不计这条");

console.log("\n[11] 空清单不能被读成成功");
res = await ask({ type: "downloadFiles", data: { files: [] } });
ok(res.done === 0 && res.failed.length === 0, "downloadFiles 空批仍回成功（各站按批下发，空批是正常的）");
const empty = await ask({ type: "download", downloadId: "no-such-task" });
ok(empty.failed.length === 1, "download 取到空清单必须报失败，不能报「已保存」");
ok(empty.done === 0, "空清单 done 为 0");

console.log("\n[12] IndexedDB 读失败：downloadFiles / downloadUrl 同时回 error 与真实文件名 failed");
{
  const original = globalThis.indexedDB.open;
  globalThis.indexedDB.open = () => {
    const request = {};
    queueMicrotask(() => { request.error = new Error("IDB unavailable"); request.onerror && request.onerror(); });
    return request;
  };
  try {
    const batch = await ask({ type: "downloadFiles", data: { files: [{ filename: "Clipper/标题/a.jpg", url: "https://cdn.test/a.jpg" }] } });
    ok(batch.error && batch.failed.length === 1 && batch.failed[0].filename === "Clipper/标题/a.jpg",
      "downloadFiles 抛错带回真实文件名与 error");
    const single = await ask({ type: "downloadUrl", data: { filename: "Clipper/标题/v.mp4", url: "https://cdn.test/v.mp4", mdFilename: "Clipper/标题/v.md", md: "# v" } });
    ok(single.error && single.failed.length === 2 && single.failed.some((f) => f.filename === "Clipper/标题/v.mp4") && single.failed.some((f) => f.filename === "Clipper/标题/v.md"),
      "downloadUrl 抛错带回媒体与 md 的真实文件名");
  } finally {
    globalThis.indexedDB.open = original;
  }
}

console.log("\n[13] 自选目录句柄读取失败：保留「自定义下载目录未授权」提示文案与真实文件名");
{
  const original = globalThis.indexedDB.open;
  globalThis.indexedDB.open = () => {
    const request = {};
    queueMicrotask(() => { request.error = new Error("IDB unavailable"); request.onerror && request.onerror(); });
    return request;
  };
  try {
    const broken = await ask({ type: "downloadFiles", data: { files: [{ filename: "Clipper/标题/a.jpg", url: "https://cdn.test/a.jpg" }] } });
    ok(String(broken.error || "").includes("自定义下载目录未授权"), "返回 error 含「自定义下载目录未授权」以触发设置页提示");
    ok(broken.failed.length === 1 && broken.failed[0].filename === "Clipper/标题/a.jpg" && String(broken.failed[0].error).includes("自定义下载目录未授权"),
      "failed 带真实文件名与同一提示文案");
  } finally {
    globalThis.indexedDB.open = original;
  }
}

console.log(fails.length ? `\n✗ ${fails.length} 项未通过` : "\n✓ 全部通过");
if (fails.length) process.exit(1);
