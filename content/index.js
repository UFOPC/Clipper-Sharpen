(() => {
  let cancelled = true;

  async function ask(message) {
    const response = await chrome.runtime.sendMessage(message);
    if (response && response.error) throw new Error(response.error);
    return response;
  }

  function currentNoteId() {
    const match = location.pathname.match(/\/explore\/([^/]+)(\/.*)*/i);
    return match ? match[1] : null;
  }

  function containersFor(downloadId) {
    return [...document.querySelectorAll(".xhx-download-container")]
      .filter((container) => container.dataset.id === String(downloadId));
  }

  function setDownloading(downloadId, downloading) {
    cancelled = !downloading;
    for (const container of containersFor(downloadId)) {
      container.classList.toggle("xhx-hide", downloading);
    }
  }

  /* 小红书的胶囊没有独立状态位（index.css 里也没有 error 类），
   * 所以直接把胶囊文字临时换掉再还原——零新增节点、零新增 CSS 规则。 */
  function showBrandText(container, text) {
    const label = container.querySelector(".xhx-brand-text");
    if (!label) return;
    if (!label.dataset.label) label.dataset.label = label.textContent;
    label.textContent = text;
    setTimeout(() => {
      label.textContent = label.dataset.label;
    }, 4000);
  }

  /* 条数来自后台返回的 res.failed，取消不算失败。
   * 自定义下载目录权限失效时后台会回明确原因，胶囊直接提示「目录未授权」，
   * 比只显示「失败 3」更能让用户知道去设置页点一下重新授权。 */
  function showWriteFailure(container, count, note) {
    showBrandText(container, note || ("失败 " + count));
  }

  /* 与共用胶囊同款的完成统计/错误提示条，10 秒后自动清空。 */
  function showStatus(container, text, isError) {
    const el = container.querySelector(".xhx-dz-status");
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("is-error", !!isError);
    el.setAttribute("role", isError ? "alert" : "status");
    clearTimeout(el._timer);
    if (text) el._timer = setTimeout(() => { el.textContent = ""; }, 10000);
  }

  function wait(ms = 600) {
    return new Promise((resolve, reject) => {
      setTimeout(() => cancelled ? reject(new Error("cancel by user")) : resolve(), ms);
    });
  }

  async function expandAllComments() {
    const scroller = document.querySelector(".note-scroller");
    if (!scroller || scroller.querySelector(".no-comments")) return;
    const comments = scroller.querySelector(".comments-el");
    if (!comments) return;

    let remaining = 50;
    while (!scroller.querySelector(".end-container") && remaining-- > 0) {
      scroller.scrollTop += comments.clientHeight + 1000;
      await wait();
      scroller.scrollTop -= 400;
      await wait(60);
    }

    remaining = 1000;
    let showMore = document.querySelectorAll(".show-more");
    while (showMore.length && remaining-- > 0) {
      showMore.forEach((button) => button.click());
      if (showMore[0].scrollIntoViewIfNeeded) showMore[0].scrollIntoViewIfNeeded();
      else showMore[0].scrollIntoView();
      await wait();
      showMore = document.querySelectorAll(".show-more");
    }
  }

  async function onDownloadClick(event) {
    const container = event.target.closest(".xhx-download-container");
    if (!container) return;
    const downloadId = container.dataset.id;
    if (!downloadId) return;

    // 单击已经开工，双击的第二下不能被误判为取消。
    const now = Date.now();
    if (container.dataset.t0 && now - Number(container.dataset.t0) < 400) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    container.dataset.t0 = String(now);

    if (container.classList.contains("xhx-hide")) {
      event.preventDefault();
      event.stopPropagation();
      setDownloading(downloadId, false);
      ask({ type: "cancel" }).catch(() => {});
      return;
    }

    const withComment = !!event.target.closest(".xhx-download-with-comment");
    const loggedOut = !!document.querySelector(".note-scroller .comments-login");
    setDownloading(downloadId, true);
    showStatus(container, "");
    setTimeout(injectOnce, 300);

    let writeFailed = 0;
    let writeFailureNote = "";
    let writeError = false;
    let doneCount = 0;
    let errorText = "";
    try {
      if (withComment && !loggedOut) await expandAllComments();
      /* 必须带 downloadId：不带会清空整个暂存库，把另一个标签页正在保存的任务也删掉。 */
      await ask({ type: "clearData", downloadId });
      if (cancelled) return;
      await ask({
        type: "saveData",
        downloadId,
        withComment,
        rnOnly: true,
        videoUrl: container.dataset.videoUrl || "",
        skipMedia: container.dataset.media === "0",
      });
      if (!cancelled) {
        /* 后台返回 { done, failed, cancelled }；单条落盘失败**不会**让 ask() 抛错
         * （响应里没有 error 字段），必须自己看 failed。
         * 取消保持静默恢复，不当错误弹。 */
        const res = await ask({ type: "download", downloadId });
        doneCount = Number(res && res.done) || 0;
        if (res && res.failed && res.failed.length && !res.cancelled) {
          writeFailed = res.failed.length;
          errorText = String((res.failed[0] && res.failed[0].error) || (res.error || ""));
          if (res.failed.some((file) => /自定义下载目录未授权/.test(String((file && file.error) || "")))) writeFailureNote = "目录未授权";
        }
      }
    } catch (error) {
      /* 抛错 ≠ 取消。取消是用户按的，cancelled 已置位，静默恢复按钮就行；
       * 其余（扩展刚重载导致端口失效、后台回 error、页面结构变了）以前一律吞掉，
       * 于是「什么都没存」和「存好了」在界面上一模一样：按钮转一圈又变回「剪藏」。
       * 这里只认 cancelled，其余一定留话。 */
      if (!cancelled) {
        writeError = true;
        errorText = String((error && error.message) || error);
        console.warn("小红虾 · 保存中断", error);
      }
    } finally {
      setDownloading(downloadId, false);
      // 放在按钮恢复显示之后再说，否则提示就写在隐藏状态里，用户看不见
      if (writeFailed) {
        showWriteFailure(container, writeFailed, writeFailureNote);
        showStatus(container, writeFailureNote
          ? "目录未授权，请打开扩展设置重新选择或授权文件夹"
          : `保存失败：${errorText || "部分文件未写入"}（${writeFailed} 个失败）`, true);
        /* 自定义目录授权失效时直接把设置页打开，用户在那儿点一下重新选择文件夹即可。 */
        if (writeFailureNote) ask({ type: "open-settings" }).catch(() => {});
      }
      else if (writeError) {
        showBrandText(container, "失败");
        showStatus(container, `保存失败：${errorText || "保存中断"}`, true);
      }
      else if (doneCount > 0) {
        showStatus(container, `已提交 ${doneCount} 个文件（含正文与媒体）`);
      }
    }
  }

  function createPanel() {
    const panel = document.createElement("div");
    panel.className = "xhx-download-more";
    panel.innerHTML = '<div class="xhx-quality" hidden><div class="xhx-qhead">视频清晰度</div><div class="xhx-opts" role="radiogroup" aria-label="视频清晰度"></div></div>' +
      '<div class="xhx-photo-row" hidden><div class="xhx-photo-key">图片<span class="cnt"></span></div>' +
      '<div class="xhx-photo-seg"><button type="button" data-value="1">下载</button><button type="button" data-value="0">跳过</button></div></div>' +
      '<div class="xhx-divider"></div>' +
      '<div class="xhx-download-direct xhx-download-btn xhx-act-primary" role="button" tabindex="0">正文</div>' +
      '<div class="xhx-act-row"><div class="xhx-download-direct xhx-download-with-comment xhx-download-btn xhx-act-ghost" role="button" tabindex="0" title="带上评论">正文+回复</div></div>' +
      '<div class="xhx-origin-slot"></div>';
    return panel;
  }

  function createProgress() {
    const progress = document.createElement("div");
    progress.className = "xhx-load";
    progress.innerHTML = '<div class="xhx-loading">' + '<div class="xhx-obj"></div>'.repeat(6) + '</div>';
    return progress;
  }

  async function probeSize(url) {
    const controller = new AbortController();
    try {
      const response = await fetch(url, { signal: controller.signal });
      return Number(response.headers.get("Content-Length")) || 0;
    } finally {
      // 只需要响应头，拿到后立即中止响应体传输。
      controller.abort();
    }
  }

  async function probeOriginalVideo(container, panel, noteContainer, noteId) {
    const video = noteContainer.querySelector(".player-container video") || noteContainer.querySelector(".media-container video[src]");
    if (!video || container.dataset.videoProbed || container.querySelector(".xhx-download-video")) return;
    container.dataset.videoProbed = "1";

    const note = await ask({ type: "getNote", downloadId: noteId });
    const key = note && note.video && note.video.consumer && note.video.consumer.originVideoKey;
    if (!key) return;

    const RN = window.__RN;
    const nick = note.user && note.user.nickname || "";
    const title = note.title || "";
    const timeMs = note.time || note.lastUpdateTime;
    const layout = RN.layout(title, nick, timeMs);
    const mediaPath = RN.mediaPath(layout.mediaStem, 1, ".mp4", true);
    const url = "https://sns-video-hw.xhscdn.com/" + key;
    const markdown = RN.markdown({
      title,
      nick,
      timeMs,
      type: note.type,
      noteId: note.noteId || noteId,
      desc: note.desc || "",
      tags: (note.tagList || []).map((tag) => tag.name),
      media: [{ path: "./" + mediaPath, video: true }],
    });

    const button = document.createElement("div");
    button.title = "下载无水印原始视频";
    button.setAttribute("role", "button");
    button.tabIndex = 0;
    button.className = "xhx-download-direct xhx-download-video xhx-download-btn xhx-act-ghost";
    button.textContent = "原视频";
    button.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      ask({
        type: "downloadUrl",
        data: { url, filename: layout.prefix + mediaPath, mdFilename: layout.md, md: markdown },
      }).catch(() => {});
    };
    const block = document.createElement("div");
    block.className = "xhx-origin-block";
    block.appendChild(button);
    panel.querySelector(".xhx-origin-slot").appendChild(block);

    probeSize(url).then((size) => {
      if (!size) return;
      const info = document.createElement("div");
      info.className = "xhx-download-video-info";
      info.textContent = filesize.filesize(size);
      button.appendChild(info);
    }).catch(() => {});
  }

  function paintPhotoButtons(container, row) {
    const downloadMedia = container.dataset.media !== "0";
    row.querySelectorAll("button").forEach((button) => {
      const selected = (button.dataset.value === "1") === downloadMedia;
      button.classList.toggle("is-on", selected);
      button.setAttribute("aria-pressed", selected ? "true" : "false");
    });
  }

  function fillPhotoPanel(container, panel, note) {
    const cover = note?.type === "video";
    /* 视频贴的封面行叠加在清晰度面板里，不能套用图文贴的 128px 窄面板。 */
    panel.classList.toggle("is-photo", !cover);
    const row = panel.querySelector(".xhx-photo-row");
    const images = note && Array.isArray(note.imageList) ? note.imageList.filter((image) => image && image.width) : [];
    row.hidden = false;
    row.querySelector(".xhx-photo-key").firstChild.nodeValue = cover ? "封面" : "图片";
    row.querySelector(".cnt").textContent = images.length ? images.length + " 张" : "无";
    if (!container.dataset.media) container.dataset.media = "1";
    row.querySelectorAll("button").forEach((button) => {
      button.onclick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        container.dataset.media = button.dataset.value;
        paintPhotoButtons(container, row);
      };
    });
    paintPhotoButtons(container, row);
  }

  /* 档位列表进面板。只有一档时也照样画一行——早先为了「不显示只有一项的单选」直接不画，
   * 结果面板看起来跟图文贴一模一样，用户以为没识别到视频。一行也画，至少能看出视频被认出来了。 */
  function renderQuality(container, panel, list, defaultIndex, allowVideoUrl = true) {
    const quality = panel.querySelector(".xhx-quality");
    const options = panel.querySelector(".xhx-opts");
    quality.hidden = false;
    options.innerHTML = "";

    list.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = "xhx-opt" + (index === defaultIndex ? " is-on" : "") + (item.silent ? " is-silent" : "");
      row.setAttribute("role", "radio");
      row.setAttribute("tabindex", index === defaultIndex ? "0" : "-1");
      row.setAttribute("aria-checked", index === defaultIndex ? "true" : "false");
      row.innerHTML = '<span class="dot"></span><span class="txt"><span class="res"></span><span class="size"></span></span>';
      row.querySelector(".res").textContent = item.res;
      const sizeEl = row.querySelector(".size");
      if (item.silent) {
        /* 新版小红书的 fMP4 高分辨率档只有画面，音频拆在独立音频流里；
         * 下载单文件会无声，所以在档位上直接标出来，别让用户默默选到无声档。 */
        sizeEl.textContent = "无声";
        row.title = "该档位没有音轨（处理后的单文件会无声）；要声音请选未标「无声」的档位";
      }
      row.onclick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        options.querySelectorAll(".xhx-opt").forEach((option) => {
          option.classList.remove("is-on");
          option.setAttribute("aria-checked", "false");
          option.setAttribute("tabindex", "-1");
        });
        row.classList.add("is-on");
        row.setAttribute("aria-checked", "true");
        row.setAttribute("tabindex", "0");
        /* 显式传所选档位的 URL，不再用 index===0 代表「让后台自己挑」：
         * 第 0 档常是无声 4K fMP4，后台 bestVideo 会优先有声档，
         * 用户点它却拿到 720P 有声mp4 就与面板高亮不符。 */
        if (allowVideoUrl) container.dataset.videoUrl = item.url || "";
        container.classList.add("is-pinned");
      };
      row.onkeydown = (event) => {
        event.stopPropagation();
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          row.click();
        } else if (["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(event.key)) {
          event.preventDefault();
          const rows = [...options.querySelectorAll(".xhx-opt")];
          const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
          const next = rows[(rows.indexOf(row) + step + rows.length) % rows.length];
          if (next) { next.click(); next.focus(); }
        }
      };
      options.appendChild(row);
      if (!item.url) return;
      probeSize(item.url).then((size) => {
        if (!size) return;
        const readable = filesize.filesize(size);
        row.title = item.silent ? readable + " · 该档位没有音轨，下载后无声" : readable;
        sizeEl.textContent = item.silent ? readable + " · 无声" : readable;
      }).catch(() => {});
    });

    /* 面板选中的档位一律显式传给后台，保证与高亮一致（含第 0 档）。
     * 但图文混合笔记（note.type !== "video"）的主视频流并未作为独立文件加入清单，
     * 传 videoUrl 会覆盖第一张实况图的视频 URL——这类笔记只展示档位，不传 URL。 */
    container.dataset.videoUrl = allowVideoUrl && list[defaultIndex] && list[defaultIndex].url
      ? list[defaultIndex].url : "";
  }

  async function fillQuality(container, panel, noteId) {
    if (container.dataset.qLoaded) return;
    container.dataset.qLoaded = "1";
    const note = await ask({ type: "getNote", downloadId: noteId });
    const RN = window.__RN;
    const isVideo = !!(note && (note.type === "video" || note.video));
    const strictVideo = note?.type === "video";
    const stream = note && note.video && note.video.media && note.video.media.stream;
    const list = RN && RN.videoOptions ? RN.videoOptions(stream) : [];

    if (!list.length) {
      /* 视频贴但一档都摊不出来（stream 结构变了、或页面还没把播放地址补进来）：
       * 仍然显示「视频清晰度 / 原始画质」，让用户看见已识别为视频；保存时后台自己挑最高档。 */
      if (isVideo) renderQuality(container, panel, [{ res: "原始画质", url: "" }], 0, strictVideo);
      else {
        fillPhotoPanel(container, panel, note);
        return;
      }
    } else {
      renderQuality(container, panel, list, Math.max(0, RN.pickDefaultQuality ? RN.pickDefaultQuality(list) : 0), strictVideo);
    }

    /* 只有严格 type=video 才把 imageList 当封面；图文混合笔记仍走原有图片逻辑。 */
    if (strictVideo && note.imageList?.some((image) => image && image.width)) {
      fillPhotoPanel(container, panel, note);
    }
  }

  /* 小红书的作者行是 space-between：我们插进去的胶囊算第三个 flex 项，
   * 于是「关注 ↔ 胶囊」的间距由剩余空间平分，作者名长短一变就忽远忽近。
   * 量一次实际间距，用 margin-left 把它拉回固定值；space-between 会吃掉一半修正，
   * 所以迭代几轮收敛，不假设站点用哪种排布。 */
  function pinGap(container) {
    const mount = container.parentElement;
    if (!mount) return;
    /* 取最宽的那个匹配项：<button><span>关注</span></button> 会同时命中两层，
     * 只有外层才是那颗胶囊的边界，按内层文字量会把间距算大一圈。 */
    let follow = null;
    for (const el of mount.querySelectorAll("button, a, div, span")) {
      const text = (el.textContent || "").trim();
      if (text !== "关注" && text !== "已关注") continue;
      if (!el.offsetWidth) continue;
      if (!follow || el.offsetWidth > follow.offsetWidth) follow = el;
    }
    if (!follow) return;

    /* 间距对 margin 是仿射的：flex-end 下 1:1，space-between 下只有 1/2（另一半被另一个间隙吃掉）。
     * 所以先测两点求斜率，再解一次，而不是慢慢逼近——按固定步长逼近在 space-between 下误差会被放大 1.5 倍。
     *
     * 测量期间必须关掉过渡：胶囊上有 transition: all .2s，改完 margin 当场读 rect 拿到的还是旧位置，
     * 探针会测出斜率 0，然后以为自己算不出来直接放弃。 */
    const transition = container.style.transition;
    container.style.transition = "none";
    try {
      const target = 8;
      const put = (margin) => {
        container.style.marginLeft = margin + "px";
        return container.getBoundingClientRect().left - follow.getBoundingClientRect().right;
      };
      const gap0 = put(0);
      if (Math.abs(gap0 - target) <= 1) return;
      const probe = 20;
      const slope = (put(probe) - gap0) / probe;
      if (Math.abs(slope) < 0.05) {
        container.style.marginLeft = "";
        return;
      }
      let margin = (target - gap0) / slope;
      const gap1 = put(margin);
      if (Math.abs(gap1 - target) > 1) {
        // 字体重排/亚像素会让实际斜率略有偏差，按同一斜率再校一次就够
        margin += (target - gap1) / slope;
        put(margin);
      }
    } finally {
      // 先让最终位置落定，再放开过渡，否则恢复过渡的那一刻会把刚对齐的位移又滑一遍
      void container.offsetWidth;
      container.style.transition = transition;
    }
  }

  function injectOnce() {
    if (!location.pathname.startsWith("/explore")) return;
    const noteId = currentNoteId();
    const noteContainer = document.querySelector(".note-container");
    if (!noteId || !noteContainer) return;
    const mount = noteContainer.querySelector(".interaction-container .author-wrapper");
    /* 用 querySelector 而不是 innerHTML.includes：后者每 300ms 对整棵笔记 DOM
     * （含已展开的全部评论）做一次字符串序列化，评论多的笔记等于常驻十几个点的 CPU。 */
    if (!mount || noteContainer.querySelector('.xhx-download[data-id="' + noteId + '"]')) return;

    const container = document.createElement("div");
    container.className = "xhx-download xhx-download-container xhx-download-btn xhx-download-" + noteId;
    container.title = "小红虾 · 下载这篇笔记";
    container.dataset.id = noteId;
    container.style.position = "relative";
    container.style.display = "none";
    container.innerHTML = '<span class="xhx-download-main"><img class="xhx-brand-icon" src="' +
      chrome.runtime.getURL("icons/icon.svg") + '" alt=""><span class="xhx-brand-text">剪藏</span></span>';
    const panel = createPanel();
    container.appendChild(panel);
    container.appendChild(createProgress());
    const status = document.createElement("div");
    status.className = "xhx-dz-status";
    status.setAttribute("role", "status");
    container.appendChild(status);
    container.onclick = onDownloadClick;
    /* role="button" 放在 .xhx-download-main 上，不放外层容器：
     * ARIA button 的子元素会被当作 presentational，若套住整个下拉面板，
     * 里面的 radiogroup / radio / 按钮就无法被读屏正确播报。 */
    const trigger = container.querySelector(".xhx-download-main");
    trigger.setAttribute("role", "button");
    trigger.tabIndex = 0;
    trigger.title = "小红虾 · 下载这篇笔记";
    trigger.onkeydown = (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      /* 先拦默认与冒泡（含长按 repeat），避免站点把 Space/Enter 当作播放/滚动快捷键。 */
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      onDownloadClick(event);
    };
    panel.addEventListener("keydown", (event) => {
      const action = event.target && event.target.closest && event.target.closest(".xhx-download-direct");
      if (!action || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      action.click();
    });
    const loadPanel = () => {
      pinGap(container);
      fillQuality(container, panel, noteId).catch(() => {});
      probeOriginalVideo(container, panel, noteContainer, noteId).catch(() => {});
    };
    /* 鼠标悬停只懒加载数据，不 pin：移开后由 CSS :hover 自然收起；
     * 键盘聚焦才 pin，保证 Tab 进面板后不会被收起。 */
    container.onfocusin = () => {
      container.classList.add("is-pinned");
      loadPanel();
    };
    container.onfocusout = (event) => {
      if (!container.contains(event.relatedTarget)) container.classList.remove("is-pinned");
    };
    container.onmouseenter = loadPanel;
    mount.appendChild(container);
    pinGap(container);
  }

  function inject() {
    injectOnce();
    setTimeout(inject, 300);
  }

  document.addEventListener("click", (event) => {
    if (event.target && event.target.closest && event.target.closest(".xhx-download-container")) return;
    document.querySelectorAll(".xhx-download.is-pinned").forEach((container) => container.classList.remove("is-pinned"));
  }, true);

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", inject);
  else inject();
})();
