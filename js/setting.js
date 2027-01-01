document.getElementById('version').textContent = `v${chrome.runtime.getManifest().version}`;
// 站点数从列表里数出来，加站点时不用回来改文案
document.getElementById('site-count').textContent =
  document.querySelectorAll('.sites li').length;

/* ---------------- 下载目录设置 ----------------
 * 默认交给 chrome.downloads.download：<浏览器默认下载目录>/Clipper/<标题>/。
 * 自选文件夹用 File System Access API：用户在这里点按钮、选文件夹，
 * 目录句柄（FileSystemDirectoryHandle）存进 keyval-store 的 saveDirHandle；
 * 后台 service worker 保存时读出句柄直接写盘，路径为 <自选文件夹>/<标题>/。
 * 目录句柄只能由用户在带手势的页面里取得，所以选择入口只放在本设置页。
 * 自选目录写盘要后台跨域取各站图床字节，这批 host 在 manifest.optional_host_permissions
 * 里（安装时不索取）：点「选择自定义文件夹…」时先申请权限，同意了才弹文件夹对话框；
 * 恢复默认时交还这批权限。默认目录模式不需要它们。 */
(() => {
  const DB_NAME = 'keyval-store';
  const STORE = 'keyval';
  const KEY = 'saveDirHandle';
  const currentEl = document.getElementById('save-dir-current');
  const noteEl = document.getElementById('save-dir-note');
  const pickBtn = document.getElementById('pick-save-dir');
  const resetBtn = document.getElementById('reset-save-dir');
  const statusEl = document.getElementById('save-dir-status');
  if (!currentEl || !noteEl || !pickBtn || !resetBtn || !statusEl) return;
  let refreshing = false;

  const DEFAULT_PATH = '默认：浏览器下载目录 / Clipper/';
  const DEFAULT_NOTE = '所有内容保存在浏览器默认下载目录下的 Clipper/ 里，与浏览器自带下载分开。';

  function openDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function getSavedDir() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const request = tx.objectStore(STORE).get(KEY);
      request.onsuccess = () => { db.close(); resolve(request.result || null); };
      request.onerror = () => { db.close(); reject(request.error); };
    });
  }

  async function putSavedDir(handle) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      if (handle) store.put(handle, KEY);
      else store.delete(KEY);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('IndexedDB transaction aborted')); };
    });
  }

  function setStatus(text, isError) {
    /* 先切 role 再改文本：role=status 隐含 polite，role=alert 隐含 assertive，
     * 不额外写 aria-live（它会覆盖 alert 的 assertive 语义）。 */
    statusEl.setAttribute('role', isError ? 'alert' : 'status');
    statusEl.textContent = text || '';
    statusEl.classList.toggle('is-error', !!isError);
  }

  async function permissionOf(handle) {
    try {
      if (handle && typeof handle.queryPermission === 'function') {
        return await handle.queryPermission({ mode: 'readwrite' });
      }
    } catch { /* 当成未知，由保存时再拦 */ }
    return 'unknown';
  }

  /* 可选 host 权限（manifest.optional_host_permissions，19 条站点图床）：
   * 安装时不索取，首次选择自定义文件夹时在点击手势内一次性申请；已授权时 request 直接返回 true 不弹窗。
   * 用 getManifest() 现读，避免和 manifest 各维护一份清单。 */
  function optionalOrigins() {
    return (chrome.runtime.getManifest().optional_host_permissions || []).slice();
  }

  async function requestMediaHosts() {
    const origins = optionalOrigins();
    if (!origins.length) return true;
    if (!chrome.permissions || typeof chrome.permissions.request !== 'function') return true;
    return !!(await chrome.permissions.request({ origins }));
  }

  async function hostsGranted() {
    const origins = optionalOrigins();
    if (!origins.length || !chrome.permissions || typeof chrome.permissions.contains !== 'function') return true;
    try { return await chrome.permissions.contains({ origins }); } catch { return true; }
  }

  /* 恢复默认目录后交还这批可选权限（下次选自定义目录会重新询问）。失败不影响恢复。 */
  async function releaseMediaHosts() {
    const origins = optionalOrigins();
    if (!origins.length || !chrome.permissions || typeof chrome.permissions.remove !== 'function') return;
    try {
      await chrome.permissions.remove({ origins });
    } catch { /* 忽略 */ }
  }

  async function refresh() {
    refreshing = true;
    try {
    let handle = null;
    try { handle = await getSavedDir(); } catch (error) { setStatus('读取下载目录设置失败：' + String((error && error.message) || error), true); }
    if (!handle) {
    currentEl.textContent = DEFAULT_PATH;
    noteEl.textContent = DEFAULT_NOTE;
    resetBtn.hidden = true;
    pickBtn.textContent = '选择自定义文件夹…';
    syncTree(false);
    return;
  }
  syncTree(true);
  const perm = await permissionOf(handle);
    const hostsOk = await hostsGranted();
    currentEl.textContent = `自定义：${handle.name || '已选文件夹'}/`;
    noteEl.textContent = perm === 'granted'
      ? (hostsOk
        ? '保存时直接写入该文件夹：<文件夹>/<标题>/…（不再额外套一层 Clipper/）。浏览器出于安全只向扩展提供文件夹名称，不显示完整路径。'
        : '站点图床访问权限已被收回，自选目录暂时写不进媒体；点下方按钮重新授权（已选文件夹记录保留）。')
      : '该文件夹的写入权限已失效（扩展重载或浏览器重启后会这样）。点下方「重新选择并授权…」，在系统文件夹对话框里重新选中同一个文件夹（浏览器会记住上次位置），点「选择文件夹」即可恢复。';
    resetBtn.hidden = false;
    pickBtn.textContent = perm === 'granted' && hostsOk ? '更换文件夹…' : '重新选择并授权…';
    } finally {
      refreshing = false;
    }
  }

  /* 目录结构示意跟随模式：自选目录写入 <所选文件夹>/<标题>/，不再套一层 Clipper/。 */
  function syncTree(custom) {
    const label = document.getElementById('dir-tree-label');
    const tree = document.getElementById('dir-tree');
    if (!label || !tree) return;
    if (!tree.dataset.defaultText) tree.dataset.defaultText = tree.textContent;
    label.textContent = custom
      ? '所选文件夹 / 一篇笔记一个文件夹（不再额外套 Clipper/）'
      : 'Clipper/ 独立目录 · 一篇笔记一个文件夹';
    tree.textContent = custom
      ? tree.dataset.defaultText.replace(/^Clipper\//, '<所选文件夹>/')
      : tree.dataset.defaultText;
  }

  /* 浏览器自带弹窗很窄，原生目录选择器弹出时弹窗可能被关掉导致句柄拿不到。
   * 如果当前是工具栏弹窗，先引导到设置标签页再选。 */
  async function isPopup() {
    try {
      if (chrome.runtime.getContexts) {
        const list = await chrome.runtime.getContexts({ contextTypes: ['POPUP'] });
        const here = location.href.split(/[?#]/)[0];
        return (list || []).some((ctx) => ctx && ctx.documentUrl && ctx.documentUrl.split(/[?#]/)[0] === here);
      }
    } catch { /* 判不出就按普通页面处理 */ }
    return false;
  }

  pickBtn.addEventListener('click', async () => {
    /* 同步上锁：isPopup() 要等一次 IPC，期间按钮仍可点会并发触发两套权限/目录流程。
     * 所有早退都放进 try，finally 一定把按钮恢复。 */
    if (pickBtn.disabled || resetBtn.disabled || refreshing) return;
    pickBtn.disabled = true;
    setStatus('');
    try {
      if (await isPopup()) {
        setStatus('已在新标签页打开设置页，请在那边选择文件夹。');
        try { chrome.runtime.openOptionsPage(); } catch { /* 忽略 */ }
        return;
      }
      if (typeof showDirectoryPicker !== 'function') {
        setStatus('当前浏览器不支持自选文件夹，请继续使用默认目录。', true);
        return;
      }
      /* 顺序：先要图床 host 权限，再弹文件夹选择框。
       * 没有这批可选权限，后台写自选目录时取不回任何站点的媒体字节；拒绝/关窗则停在原地，
       * 不动原有设置（继续用默认目录或已保存的文件夹）。 */
      let granted = false;
      let hostsBefore = true;
      try {
        hostsBefore = await hostsGranted();
        granted = await requestMediaHosts();
      } catch (error) {
        throw new Error('申请站点图床访问权限失败：' + String((error && error.message) || error));
      }
      if (!granted) {
        setStatus('未授予站点图床访问权限，无法写入自选文件夹；继续使用默认下载目录即可。', true);
        return;
      }
      /* 只是图床权限被收回、文件夹本身仍可写：授权后直接沿用原文件夹，不再弹一次选择框。 */
      if (!hostsBefore) {
        const existing = await getSavedDir().catch(() => null);
        if (existing && (await permissionOf(existing)) === 'granted') {
          setStatus('已重新授予站点图床访问权限，继续写入：' + (existing.name || '所选文件夹'));
          return;
        }
      }
      /* 权限掉了（常见于扩展重载/重启浏览器）直接重新走 showDirectoryPicker：
       * 同一 id 会让系统对话框默认回到上次选的文件夹，用户点一下「选择文件夹」
       * 就拿到新的 readwrite 授权；比 requestPermission 的浏览器弹窗更可靠。 */
      const handle = await showDirectoryPicker({ id: 'xhx-download-root', mode: 'readwrite', startIn: 'downloads' });
      let perm = await permissionOf(handle);
      if (perm !== 'granted' && typeof handle.requestPermission === 'function') {
        perm = await handle.requestPermission({ mode: 'readwrite' });
      }
      if (perm !== 'granted' && perm !== 'unknown') throw new Error('未获得该文件夹的写入权限');
      await putSavedDir(handle);
      setStatus('已设置下载目录：' + (handle.name || '所选文件夹'));
    } catch (error) {
      if (error && error.name === 'AbortError') setStatus('已取消选择');
      else setStatus('选择失败：' + String((error && error.message) || error), true);
    } finally {
      pickBtn.disabled = false;
      await refresh();
    }
  });

  resetBtn.addEventListener('click', async () => {
    if (resetBtn.disabled || pickBtn.disabled || refreshing) return;
    resetBtn.disabled = true;
    setStatus('');
    try {
      await putSavedDir(null);
      /* 等权限真正交还再放开按钮，否则随后的 pick 会看到尚未撤销的 origins，
       * 跳过授权又随后被这里的 remove 收回。 */
      await releaseMediaHosts();
      setStatus('已恢复默认下载目录（浏览器默认下载目录 / Clipper/）');
    } catch (error) {
      setStatus('恢复默认失败：' + String((error && error.message) || error), true);
    } finally {
      resetBtn.disabled = false;
      await refresh();
    }
  });

  refresh();
})();
