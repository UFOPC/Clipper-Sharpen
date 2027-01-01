/* 可选 host 权限（optional_host_permissions）的行为单测。
 *
 * 1. manifest 划分：必选 8 条（默认模式 + DNR）与可选 19 条（自选目录图床）互不重叠，合计 27 条；
 * 2. 把真实的 js/setting.js 放进 vm 里跑（DOM / chrome / IndexedDB 打桩），锁住顺序与失败态：
 *    - 点「选择自定义文件夹…」先 chrome.permissions.request({origins: 可选清单})，同意了才 showDirectoryPicker；
 *    - 拒绝 / 关窗：不弹文件夹选择框、不动已保存目录、状态栏提示「未授予」；
 *    - 已授权：request 直接 true，正常选文件夹并写入 saveDirHandle；
 *    - 仅图床权限被收回（文件夹仍可写）：设置页给出提示，点按钮只重新申请权限、不重弹选择框；
 *    - 恢复默认：清掉 saveDirHandle 并 chrome.permissions.remove 同一批 origins；
 *    - request 抛错（如丢了用户手势）：不弹选择框、按钮恢复可用；
 *    - 降级：manifest 无可选清单或环境没有 chrome.permissions API 时不拦，直接进选择文件夹。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const EXT = process.env.EXT_DIR || path.resolve(".");
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
const settingCode = fs.readFileSync(path.join(EXT, "js/setting.js"), "utf8");
const OPTIONAL = manifest.optional_host_permissions || [];

let bad = 0;
const check = (name, cond, extra) => {
  console.log((cond ? "  PASS  " : "  FAIL  ") + name);
  if (!cond) {
    bad++;
    if (extra) console.log("        " + extra);
  }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const flush = () => new Promise((resolve) => setImmediate(resolve));

/* ① manifest 划分 */
{
  const required = new Set(manifest.host_permissions.map((p) => /^\*:\/\/([^/]+)\/\*$/.exec(p)?.[1]));
  const optional = new Set(OPTIONAL.map((p) => /^\*:\/\/([^/]+)\/\*$/.exec(p)?.[1]));
  check("必选 host_permissions 为 8 条", manifest.host_permissions.length === 8 && !required.has(undefined));
  check("可选 optional_host_permissions 为 19 条", OPTIONAL.length === 19 && !optional.has(undefined));
  check("必选与可选无重叠、合计 27 条", [...optional].every((h) => !required.has(h)) && new Set([...required, ...optional]).size === 27);
  check("默认模式站点不在可选里", ["*.xiaohongshu.com", "*.doubanio.com", "*.sinaimg.cn", "vv.video.qq.com"].every((h) => !optional.has(h)));
}

/* ② 设置页脚本沙箱 */
function makeEl(id) {
  const el = {
    id,
    textContent: "",
    hidden: false,
    disabled: false,
    listeners: {},
    attrs: {},
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute(name, value) { this.attrs[name] = value; },
    getAttribute(name) { return this.attrs[name] || null; },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
  };
  return el;
}

function makeIndexedDB(store) {
  return {
    open() {
      const request = {};
      const db = {
        objectStoreNames: { contains: () => true },
        close() {},
        transaction() {
          const tx = {};
          const os = {
            get(key) {
              const req = {};
              queueMicrotask(() => { req.result = store[key]; if (req.onsuccess) req.onsuccess(); });
              return req;
            },
            put(value, key) { store[key] = value; },
            delete(key) { delete store[key]; },
          };
          Object.defineProperty(tx, "oncomplete", {
            set(fn) { if (typeof fn === "function") queueMicrotask(fn); },
          });
          Object.defineProperty(tx, "onerror", { set() {} });
          Object.defineProperty(tx, "onabort", { set() {} });
          tx.objectStore = () => os;
          return tx;
        },
      };
      request.result = db;
      queueMicrotask(() => { if (request.onsuccess) request.onsuccess(); });
      return request;
    },
  };
}

function makeEnv(opts = {}) {
  const store = Object.assign({}, opts.store || {});
  const els = {};
  for (const id of ["version", "site-count", "save-dir-current", "save-dir-note", "pick-save-dir", "reset-save-dir", "save-dir-status"]) {
    els[id] = makeEl(id);
  }
  const calls = [];
  const state = { hostsGranted: opts.hostsGranted !== false };
  const chrome = {
    runtime: {
      getManifest: () => opts.manifest || manifest,
      getContexts: async () => [],
      openOptionsPage: () => calls.push(["openOptionsPage"]),
    },
  };
  if (!opts.noPermissionsApi) {
    chrome.permissions = {
      contains: async ({ origins }) => {
        calls.push(["contains", origins]);
        return state.hostsGranted;
      },
      request: async ({ origins }) => {
        calls.push(["request", origins]);
        if (opts.requestThrows) throw new Error("must be called during a user gesture");
        const ok = opts.requestResult !== undefined ? opts.requestResult : true;
        if (ok) state.hostsGranted = true;
        return ok;
      },
      remove: ({ origins }) => {
        calls.push(["remove", origins]);
        return Promise.resolve(true);
      },
    };
  }
  const defaultHandle = {
    name: "我的文档",
    queryPermission: async () => "granted",
    requestPermission: async () => "granted",
  };
  const sandbox = {
    chrome,
    console,
    location: { href: "chrome-extension://test/setting.html" },
    document: {
      getElementById: (id) => els[id] || null,
      querySelectorAll: (sel) => (sel === ".sites li" ? new Array(18).fill({}) : []),
    },
    showDirectoryPicker: async (pickerOpts) => {
      calls.push(["picker", pickerOpts && pickerOpts.id]);
      return opts.handle || defaultHandle;
    },
    indexedDB: makeIndexedDB(store),
  };
  vm.createContext(sandbox);
  vm.runInContext(settingCode, sandbox, { filename: "js/setting.js" });
  return { els, calls, store, state };
}

async function click(env, id) {
  const handlers = env.els[id].listeners.click || [];
  assert.equal(handlers.length, 1, `${id} 应只有一个 click 监听`);
  await handlers[0]();
  await flush();
}

const order = (env) => env.calls.map((c) => c[0]).filter((n) => n === "request" || n === "picker" || n === "remove");

/* ③ 首次选择：先申请权限，再弹文件夹选择框 */
{
  const env = makeEnv();
  await flush();
  await click(env, "pick-save-dir");
  const seq = order(env);
  check("顺序：request → picker", same(seq, ["request", "picker"]), JSON.stringify(seq));
  check("申请清单 = manifest.optional_host_permissions", same(env.calls.find((c) => c[0] === "request")[1], OPTIONAL));
  check("同意后保存文件夹句柄", env.store.saveDirHandle && env.store.saveDirHandle.name === "我的文档");
  check("状态显示已设置下载目录", env.els["save-dir-status"].textContent.includes("已设置下载目录"));
  check("选择按钮恢复可用", env.els["pick-save-dir"].disabled === false);
}

/* ④ 拒绝授权：不弹选择框、不改旧设置、状态栏报未授予 */
{
  const oldHandle = { name: "旧目录", queryPermission: async () => "granted" };
  const env = makeEnv({ requestResult: false, store: { saveDirHandle: oldHandle } });
  await flush();
  env.calls.length = 0;
  await click(env, "pick-save-dir");
  check("拒绝授权：不调用 showDirectoryPicker", !env.calls.some((c) => c[0] === "picker"));
  check("拒绝授权：不覆盖已保存目录", env.store.saveDirHandle === oldHandle);
  check("拒绝授权：状态栏说明未授予", env.els["save-dir-status"].textContent.includes("未授予站点图床访问权限"));
  check("错误状态用 role=alert 播报", env.els["save-dir-status"].getAttribute("role") === "alert");
  check("拒绝授权：按钮恢复可用", env.els["pick-save-dir"].disabled === false);
}

/* ⑤ 已授权：request 仍调用（返回 true 不弹窗），正常选文件夹 */
{
  const env = makeEnv({ hostsGranted: true });
  await flush();
  await click(env, "pick-save-dir");
  check("已授权时照常选文件夹并写入句柄", same(order(env), ["request", "picker"]) && env.store.saveDirHandle?.name === "我的文档");
}

/* ⑥ 仅图床权限被收回（文件夹仍可写）：设置页提示，点按钮只重申请、不重弹选择框 */
{
  const oldHandle = { name: "旧目录", queryPermission: async () => "granted" };
  const env = makeEnv({ hostsGranted: false, store: { saveDirHandle: oldHandle } });
  await flush();
  check("权限被收回时设置页给出提示", env.els["save-dir-note"].textContent.includes("站点图床访问权限已被收回"));
  check("按钮提示重新授权", env.els["pick-save-dir"].textContent === "重新选择并授权…");
  env.calls.length = 0;
  await click(env, "pick-save-dir");
  check("只重新申请权限，不弹文件夹选择框", env.calls.some((c) => c[0] === "request") && !env.calls.some((c) => c[0] === "picker"));
  check("重新授权后沿用原文件夹并提示", env.els["save-dir-status"].textContent.includes("已重新授予站点图床访问权限") && env.store.saveDirHandle === oldHandle);
  check("刷新后提示恢复为直接写入", env.els["save-dir-note"].textContent.includes("保存时直接写入该文件夹"));
}

/* ⑦ 恢复默认：清掉 saveDirHandle 并交还可选权限 */
{
  const oldHandle = { name: "旧目录", queryPermission: async () => "granted" };
  const env = makeEnv({ store: { saveDirHandle: oldHandle } });
  await flush();
  check("有自选目录时显示恢复默认按钮", env.els["reset-save-dir"].hidden === false);
  env.calls.length = 0;
  await click(env, "reset-save-dir");
  const removed = env.calls.find((c) => c[0] === "remove");
  check("恢复默认：清掉 saveDirHandle", !("saveDirHandle" in env.store));
  check("恢复默认：交还同一批可选 origins", !!removed && same(removed[1], OPTIONAL));
  check("恢复默认：状态文案与默认提示", env.els["save-dir-status"].textContent.includes("已恢复默认下载目录") && env.els["save-dir-note"].textContent.includes("默认下载目录"));
}

/* ⑧ request 抛错（丢手势/被浏览器拒）：不弹选择框，按钮恢复可用并显示原因 */
{
  const env = makeEnv({ requestThrows: true });
  await flush();
  await click(env, "pick-save-dir");
  check("request 抛错时不弹选择框", !env.calls.some((c) => c[0] === "picker"));
  check("request 抛错：状态栏给出原因", env.els["save-dir-status"].textContent.includes("申请站点图床访问权限失败"));
  check("request 抛错：按钮恢复可用", env.els["pick-save-dir"].disabled === false);
}

/* ⑨ 降级：没有 chrome.permissions API / manifest 没有可选清单，都不拦选择文件夹 */
{
  const env = makeEnv({ noPermissionsApi: true });
  await flush();
  await click(env, "pick-save-dir");
  check("无 permissions API：直接进选择框并保存", same(order(env), ["picker"]) && env.store.saveDirHandle?.name === "我的文档");
}
{
  const env = makeEnv({ manifest: Object.assign({}, manifest, { optional_host_permissions: [] }) });
  await flush();
  await click(env, "pick-save-dir");
  check("无可选清单：不调用 request，直接进选择框", same(order(env), ["picker"]) && env.store.saveDirHandle?.name === "我的文档");
}

console.log(bad ? `\n✗ ${bad} 项未通过` : "\n✓ 可选 host 权限：先申请后选目录、拒绝不落盘、恢复默认交还、降级不拦");
process.exit(bad ? 1 : 0);
