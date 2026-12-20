document.getElementById('version').textContent = `v${chrome.runtime.getManifest().version}`;
// 站点数从列表里数出来，加站点时不用回来改文案
document.getElementById('site-count').textContent =
  document.querySelectorAll('.sites li').length;

/* ---------------- 下载目录设置 ----------------
 * 默认交给 chrome.downloads.download：<浏览器默认下载目录>/Clipper/<标题>/。
 * 自选文件夹用 File System Access API：用户在这里点按钮、选文件夹，
 * 目录句柄（FileSystemDirectoryHandle）存进 keyval-store 的 saveDirHandle；
 * 后台 service worker 保存时读出句柄直接写盘，路径为 <自选文件夹>/<标题>/。
 * 目录句柄只能由用户在带手势的页面里取得，所以选择入口只放在本设置页。 */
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

  async function refresh() {
    let handle = null;
    try { handle = await getSavedDir(); } catch (error) { setStatus('读取下载目录设置失败：' + String((error && error.message) || error), true); }
    if (!handle) {
      currentEl.textContent = DEFAULT_PATH;
      noteEl.textContent = DEFAULT_NOTE;
      resetBtn.hidden = true;
      pickBtn.textContent = '选择自定义文件夹…';
      return;
    }
    const perm = await permissionOf(handle);
    currentEl.textContent = `自定义：${handle.name || '已选文件夹'}/`;
    noteEl.textContent = perm === 'granted'
      ? '保存时直接写入该文件夹：<文件夹>/<标题>/…（不再额外套一层 Clipper/）。浏览器出于安全只向扩展提供文件夹名称，不显示完整路径。'
      : '该文件夹的写入权限已失效（扩展重载或浏览器重启后会这样）。点下方「重新选择并授权…」，在系统文件夹对话框里重新选中同一个文件夹（浏览器会记住上次位置），点「选择文件夹」即可恢复。';
    resetBtn.hidden = false;
    pickBtn.textContent = perm === 'granted' ? '更换文件夹…' : '重新选择并授权…';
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
    setStatus('');
    if (await isPopup()) {
      setStatus('已在新标签页打开设置页，请在那边选择文件夹。');
      try { chrome.runtime.openOptionsPage(); } catch { /* 忽略 */ }
      return;
    }
    if (typeof showDirectoryPicker !== 'function') {
      setStatus('当前浏览器不支持自选文件夹，请继续使用默认目录。', true);
      return;
    }
    pickBtn.disabled = true;
    try {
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
    resetBtn.disabled = true;
    setStatus('');
    try {
      await putSavedDir(null);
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
