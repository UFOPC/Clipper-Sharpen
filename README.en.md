# Xiao Hong Xia · Clipper-Sharpen

> A Chrome / Edge extension (Manifest V3) that saves Xiaohongshu notes, Discuz forum threads (Chiphell, PCbeta,
> Enshan, Erji), Douban reviews and group topics, SSPAI articles, SMZDM articles, WeChat public-account posts,
> The Paper articles, single Weibo posts, Xiachufang recipes, Fengniao photo threads, Xitek articles,
> ABBS architecture threads, and ArchDaily / gooood projects — together with their images, videos, and comments — as a Markdown
> file with YAML frontmatter plus media organized into dedicated folders.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](./LICENSE)

[中文](./README.md) · **English**

> **Note:** the extension UI is Chinese-only, and every supported site is a Chinese-language platform.
> This English README is provided for reference and for readers who prefer English documentation.

---

## What problem does it solve?

There is no shortage of tools that turn web pages into Markdown. But at the "mixed text + original images + comments" stage, nearly all of them leave manual cleanup work:
image order is lost, comments have nowhere to go, filenames are full of illegal characters, and relative paths in the `.md` render as dead links.

This extension does exactly one thing: **click once on the page, and get a folder you can drop straight into your note vault.**

| | |
|---|---|
| Body | Preserves heading levels, paragraphs, quotes, and lists; strips the site's decorative elements (share bars, recommendations, edit buttons) |
| Images | Saved in body order; extensions are inferred from the **real MIME type**, not guessed from the URL suffix |
| Video | Xiaohongshu videos are selectable by quality tier; SMZDM in-page videos are saved after decrypting their hotlink protection |
| Comments | Optional "Body + Comments"; floor number, IP location, like count, and reply-to target are all preserved |
| Naming | Everything goes under a dedicated top-level `Clipper/` folder inside the browser's default download directory, kept apart from built-in browser downloads; below it: `<title>/YYYY.MM.DD_<title>_<author>.md`. Whitespace and brackets from titles stay out of paths, the author remains only in the Markdown filename, and untitled posts go into `Clipper/未命名文件_<author>_<date>/` to separate different authors and publication dates |

## Supported sites

| Site | Domain | Content | Notes |
|---|---|---|---|
| Xiaohongshu | `xiaohongshu.com` | Image-text notes, video notes (quality selectable), Live Photos, original video, comments | Offers "Body", "Body + Comments", and "Images: Download / Skip"; video-note covers have a separate Download / Skip option |
| Chiphell | `chiphell.com` | Thread body and all images | Supports "OP only" (`authorid`) and cross-page threads |
| PCbeta | `bbs.pcbeta.com` | Thread body and all images | Same Discuz engine as Chiphell — no extra JS |
| Enshan | `right.com.cn` | Thread body and all images | Same engine as above; the site runs slider captcha, so scripted runs hit a challenge |
| Erji | `erji.net` | Thread body, images, replies | Threads are not statically cached; served via `forum.php?mod=viewthread` |
| Douban | `douban.com` | Long-form movie / book / music reviews, group topics, personal timelines, with images | Reviews and timelines are verified; group pages answer 403 to automated requests, so their class names are matched through a candidate list — when the body cannot be found the button reports "unrecognised" and nothing is written. Images live on `doubanio.com` and return 418 to bare requests; the worker attaches a Referer and fetches the bytes. On timelines `h1.topic-title` is an empty shell, so the title falls back to the first 24 characters of the body; the album images are not in the DOM at all (they hang off `window._CONFIG.topic.photos` and are rendered by page JS), so they are read from the inline config instead, and a trailing "## 图片" section lists every image the body never referenced — the reference count always equals the number of files written |
| SSPAI | `sspai.com` | Article body, images, comments | Direct image requests return 403; bytes are fetched by the content script |
| SMZDM | `post.smzdm.com` | Article body, images, in-page video, comments | Only `/p/` article pages; image `.jpg` suffixes are unreliable, MIME must be restored |
| WeChat public accounts | `mp.weixin.qq.com` | Article body, images and videos (video-channel posts and embedded videos) | Same tree as every other site; single-article manual saving only. Videos are fetched into Blobs in the page context before saving (`mpvideo.qpic.cn` direct links get 403 in the downloader); the panel has an independent "Videos: Download / Skip" row; videos whose player has not issued a link are omitted with a closing note |
| The Paper | `thepaper.cn` | Article body, original images, tags, comments, embedded audio/video and listen-to-article audio | Only `/newsDetail_forward_<id>`; merges hot/new comments by ID and keeps one level of replies; plain MP3/MP4 downloads are supported, while HLS (m3u8), DRM and iframes are not |
| Weibo | `m.weibo.cn` | **Single post only** — image-text or gallery, upgraded to `/large/` originals | **One post at a time**: only `/status/<id>` and `/detail/<id>`; user timelines, topic feeds and bulk saving are not supported. Video posters do not count as images, and videos are not downloaded |
| Xiachufang | `xiachufang.com` | Recipe intro, ingredient table, step images, finished-dish images | Strips the `?imageView2/…` thumbnail instruction to get the original; the CDN answers bare requests with 200, no Referer needed |
| Fengniao | `m.fengniao.com` / `bbs.fengniao.com` | Photo threads, originals, EXIF and replies | Supports `/forum/<id>` and `_p<postid>` permalinks; images are fetched in the background with Referer so HTML error pages are never saved as JPGs |
| Xitek | `vision.xitek.com` | Main-site news, contest articles and originals | `/news/` only; `forum.xitek.com` is currently unreachable and has no forum adapter |
| ABBS | `abbs.com.cn` | Architecture threads, section articles, images, pagination and replies | Supports Jute forum floors and first-level `/read.php` articles such as news, report, topic and books on both the bare domain and www; `readn.php` is excluded; images are upgraded to HTTPS |
| ArchDaily | `archdaily.com` / `archdaily.cn` | Projects, galleries, public audio previews and external video links | Body and gallery image counts use two lines with one shared image toggle; gallery goes to `gallery/`, public audio previews to `media/` |
| gooood | `gooood.cn` | Architecture, landscape and interior projects with originals and public video | Independent image/video Download-Skip controls; resolves non-DRM Tencent iframe videos through public `getinfo` |
| Toutiao | `toutiao.com` / `m.toutiao.com` | Body text, images and hashtags of articles and posts | Single `/article/<id>` and `/w/<id>` pages only; body video players are not downloaded, "Body" only (no comments); image URLs carry an `x-signature` and are fetched by the worker unchanged |

> The Paper audio and video both use standard Markdown references `![audio N](./media/file.mp3)` — playable in any reader that resolves local relative paths (Obsidian, Typora, VS Code preview).

> The desktop Weibo adapter (`weibo.com/detail/<mid>`) is wired into the manifest, but its API fields are built
> entirely from the public endpoints and **have never been checked under a logged-in session**, so it is left
> out of the table for now.

## Installation

**From a Release**

1. Download the latest `Clipper-Sharpen-<version>.zip` and extract it to a permanent folder (not the Desktop — it disappears when the Desktop is cleaned).
2. Open `chrome://extensions` (or `edge://extensions` on Edge)
3. Turn on "Developer mode" in the top-right corner
4. Click "Load unpacked" and select the extracted folder
5. Open any supported site — a red capsule appears on the page

**From source:** same as above, but select the repository root in step 4 — the repository *is* the unpacked extension directory.

> The repository root is the **only** source; `dist/` is a build mirror produced by `build.ps1` — never edit code there.
> There is no runtime build step (no bundling, no third-party libraries). `build.ps1` only verifies manifest references,
> runs `node --check`, rebuilds `dist/Clipper-Sharpen/` and packs `dist/Clipper-Sharpen-<version>.zip`.
> Release: `powershell -NoProfile -ExecutionPolicy Bypass -File build.ps1 -Bump 0.8.2`.

> Upgrading: replace the files in the folder, then click the refresh button for that extension on the extensions page.

## Usage

| Action | Result |
|---|---|
| Hover the capsule | Opens the options panel |
| Click the capsule | Saves with the current options (image-text note = body + images; video note = body + selected quality) |
| Panel "Body" | Saves body and media only, without comments |
| Panel "Body + Comments" | Body + comment section (including one level of nested replies) |
| Panel "Images: Download / Skip" | If skipped, only the `.md` is written; no media is fetched |
| Panel "Video quality" | Quality tiers with per-tier size; defaults to the highest tier with audio whose shorter side is ≤ 1080p. Newer REDnote videos put 1080p/2K/4K in muted fMP4 (audio is a separate stream), so those tiers are labelled "无声" (muted) and the default lands on the 720p progressive MP4 that carries AAC |
| Click the capsule while downloading | Cancels this save (media already on disk is kept; the md is still written, marked "cancelled"; works on Xiaohongshu and the 10 clip-common sites) |

**Batch download is intentionally not offered.** Batching would mean opening dozens of detail pages and requesting write access to disk; it is unfriendly to the sites and easily gets accounts flagged by risk control.

### Download folder

By default everything is saved under a `Clipper/` subfolder of the browser's default download directory, kept apart from built-in browser downloads. In the settings page's "Download folder" section, clicking "Choose a custom folder…" **first** asks for the optional host permissions covering each site's media CDNs (`optional_host_permissions` in the manifest, 19 entries; not requested at install, and silently granted once accepted), and **then** opens the system folder dialog; later saves are written directly to `<chosen folder>/<title>/…` (without an extra `Clipper/` level). Click "Restore default" to switch back and hand those optional permissions back. If the media-host permission is later revoked on the browser's extensions page, the settings page says so and the same button regrants it (no need to pick the folder again while it is still writable).

## Output layout

```
Clipper/
└── S101CanyonWeekend/
    ├── 2026.08.03_S101CanyonWeekend_Jane Doe.md
    ├── 2026.08.03_S101CanyonWeekend-comments.json
    ├── images/
    │   ├── 2026.08.03_S101CanyonWeekend-01.png
    │   └── 2026.08.03_S101CanyonWeekend-02.jpg
    ├── media/
    │   └── 2026.08.03_S101CanyonWeekend-01.mp4
    └── comments/
        ├── 2026.08.03_S101CanyonWeekend-01-c1.png
        └── 2026.08.03_S101CanyonWeekend-01-c2.png
```

All sites use this layout under a dedicated top-level `Clipper/` folder inside the browser's default download directory, so output never mixes with built-in browser downloads. In the `comments/` examples, `01` identifies the owning top-level comment and is inherited by nested replies; `cN` is a global comment-image counter for the whole post and never resets within an individual comment.

```yaml
---
来源: 小红书
作者: 张三
时间: 2026-08-03_14:22:31
类型: 图文+视频
链接: https://www.xiaohongshu.com/explore/xxxx
---
```

The frontmatter keys (`来源` source / `作者` author / `时间` time / `类型` type / `链接` link / `tags`) and the `类型` values are intentionally Chinese — the output targets Chinese note vaults.

`类型` (type) is derived from what the note actually contains: images and video → `图文+视频`; video only → `视频`; audio can produce `图文+音频`, `音视频` or `图文+音视频`; images only or no media → `图文`.
It describes **the note itself** and does not change with save options like "Skip" — otherwise saving the same post twice would yield two different types.

### Two invariants

1. **Body reference count == body-media file count across `images/` + `media/` == the count shown on the panel.** Any mismatch is a bug.
   Comment images under `comments/` are excluded from this equation; they have their own references immediately after the corresponding comment text. Each referenced video produces one primary file, so alternative quality tiers or original-video copies do not distort the count.
2. **Relative paths in the `.md` must be valid URIs.** Whitespace and brackets are removed from title-derived path segments, but other fragments such as author names may still contain them.
   CommonMark link destinations can be truncated or broken by those characters, so references into `images/`, `media/`, and `comments/` are still URI-escaped.
   (`encodeURIComponent` cannot be used: it leaves `( ) ' ! *` untouched, and a parenthesis in the path breaks the link just the same.)

## Site-specific gotchas (field notes)

**SSPAI's hotlink protection.** Requests issued by `chrome.downloads.download` carry no Referer, and `declarativeNetRequest`'s
`modifyHeaders` has no effect on download requests — those are sent directly by the browser process, outside any path an extension can rewrite. The fix: the content script first
`fetch`es the image (with the page origin, 200) → blob → `data:` URL → hands that to the downloader.

**SMZDM's fake suffixes.** The trailing `.jpg` in `xxx.png_e1080.jpg` is a server-side instruction; the actual response is `image/png`:

| URL | Status | Real type | Size |
|---|---|---|---|
| `xxx.png_e1080.jpg` | 200 | `image/png` | 697 KB |
| `xxx.png_fo710.jpg` | 200 | `image/png` | 284 KB |
| `xxx.png` (bare) | 403 | — | — |

The extension name is therefore inferred from **the segment before the instruction**; no extra probe request is sent, and the md references cannot drift from what lands on disk when the downloader renames by MIME.
Video URLs are signed (`?t=…&sign=…`) and **must not** be rewritten to another tier — any modification invalidates them.

**Chiphell's author mode.** Entering "OP only" via the `authorid` parameter changes how floor ownership is determined; entering from page 2 requires going back to page 1 to read the metadata (folder name, author, time), or you get a replier instead of the OP.

**Chiphell's attachment grid.** Images the author uploaded but never inserted into the body are laid out at the bottom of the post inside `div.pattl > ignore_js_op > dl.tattl > div.savephotop` — **outside `td.t_f`**. Scanning only `td.t_f` drops them all (measured on tid=2915041: 7 inline + 29 in the grid = 36). `postImages()` / `postBody()` now merge "`td.t_f` + the same post's grid" and dedupe by URL.

**SMZDM's comment authors.** `.display-nickname` appears 40 times on the page and all of them are **comment** authors; the body author exists only in `meta[property="article:author"]`.

## Add a Discuz site

Discuz! X3 thread pages are consistent enough that the four Discuz sites (Chiphell, PCbeta, Enshan, Erji) share a single engine, `content/discuz.js`: body `td.t_f[id^="postmessage_"]`, author `.authi .xw1`, posted time `em[id^="authorposton"]`, attachment grid `.pattl / .tattl`, quotes `.quote`, pagination `.pg a`, breadcrumb `#pt`.

Adding a site takes two edits and **no new content script**:

1. Add an entry to the `SITES` table at the top of `content/discuz.js` — a `host` regex, a `source` label, `parse()` (URL → tid / page / authorId) and `pageUrl()` (the pagination URL).
2. Add the domain to **both** `content_scripts.matches` and `web_accessible_resources[].matches` in `manifest.json`.

Those two lists do not follow the same rules, and confusing them breaks the whole extension:

| | `content_scripts.matches` | `web_accessible_resources[].matches` |
|---|---|---|
| Path patterns | allowed | **rejected** — origin-level `*://<host>/*` only |
| Real example | `*://m.weibo.cn/status/*`, `*://post.smzdm.com/p/*` | `*://m.weibo.cn/*`, `*://post.smzdm.com/*` |

Copying a path-level pattern into the second list makes Chrome refuse to load the extension with `Invalid value for 'web_accessible_resources[0]'. Invalid match pattern.` Check both lists by hand; a bad pattern only surfaces when Chrome refuses to load the whole extension.

Verify with the regression scripts:

```bash
# Old vs new engine must produce byte-identical output
PW=… PW_EXE=… node test/regress-discuz.mjs <old-dir> <new-dir> <thread-snapshot.html>

# New site on a real page: open → inject → click → assert body and frontmatter
PW=… PW_EXE=… node test/e2e-real-discuz.mjs https://bbs.pcbeta.com/viewthread-1079227-1-1.html
```

## WeChat public accounts

Single-article manual saving only; the output tree is identical to every other site (`Clipper/<title>/` with
`YYYY.MM.DD_<title>_<account>.md` plus `images/` and `media/`). Bulk scraping, importing article history, and subscription
feeds are out of scope — WeChat has explicit terms against bulk fetching, and this extension stays clear of them.

Videos:

- Both **video-channel posts** (`.rich_media_area_primary.video_channel`, player inside `#js_mpvedio.mpvideo_wrp`, with
  `#js_content` only holding the share blurb) and **embedded videos** in regular articles (`.js_mpvedio` boxes inside
  `#js_content`; the tail panels are noise) are saved as `media/<date>_<title>-01.mp4` and referenced as
  `![视频 1](./media/…)`; the frontmatter `类型` is derived from the actual content (`视频` for a video-only post,
  `图文+视频` for mixed articles).
- `mpvideo.qpic.cn` links only work in the **public-account page context**: a content-script `fetch` returned 200/206 in
  tests; a service-worker fetch of the same URL was flaky (206 once, 403 another time); `chrome.downloads` on the direct
  link always fails with `SERVER_FORBIDDEN`. The content script therefore fetches the video into a Blob on the page and
  hands it to the background; the custom download folder streams the same `blob:` URL. No host permission was added.
- Only the quality the player has **currently signed** is kept (from `<video src>`, valid for the page session; switch
  quality in the player first for another rendition). The player is lazy: when no `<video>` or link exists yet, or only an
  iframe player is present, the reference is omitted and `有 N 个视频未能保存（未取到视频直链）` is appended; a link that
  expired after the page sat idle is omitted with its reason (e.g. `HTTP 403`).
- The panel has two rows: "Images: Download / Skip" and "Videos: Download / Skip" (the video row only appears on pages
  that actually contain videos); both default to Download, stored in `chrome.storage.local` under `wx-prefs`.

## Project structure

```
manifest.json          MV3 manifest: sixteen content scripts (eighteen sites) + one service worker
js/
  background.js        message routing, IndexedDB staging, Xiaohongshu fetching and assembly
  rn-format.js         naming / frontmatter / text-image layout / quality tiers, shared by all sites
  setting.js|css       options page (site list and version number)
content/
  index.js|css         Xiaohongshu: capsule, panel, comment expansion, progress, quality, original video
  discuz.js|css        Discuz! X engine (Chiphell / PCbeta / Enshan / Erji): author mode, paging, attachment grid
  douban.js|css        Douban: reviews, group topics and timelines, with Referer-guarded image bytes
  sspai.js|css         SSPAI: includes hotlink-protection handling
  smzdm.js|css         SMZDM: includes MIME restoration and video decryption
  wechat.js            WeChat public accounts: body, images and videos (video-channel posts / embedded videos)
  thepaper.js          The Paper: body, original images, comments, embedded audio/video and listen-to-article audio
  clip-common.js       Shared engine with independent image/video controls, comments and failure notes
  dom-to-md.js         Shared DOM-to-Markdown conversion and image placeholders
  fengniao.js          Fengniao mobile threads: OP floors, EXIF and pagination
  xitek.js             Xitek main-site articles
  abbs.js              ABBS: forum, section articles, HTTPS images and pagination
  archdaily.js         ArchDaily: public article API and full project gallery
  gooood.js            gooood: safe-html, original CDN images and public Tencent video
  toutiao.js           Toutiao: article / weitoutiao body, images and hashtags (no comments)
  weibo.js|css         Weibo: single post only, images upgraded to `/large/`
  weibo-desktop.js     Weibo desktop: experimental, API not verified under a login
  xiachufang.js|css    Xiachufang: recipe parsing, thumbnail-instruction stripping
  format-size.js       size formatting (base 1000, no library)
setting.html           options page
test/                  Playwright end-to-end tests
```

### Background message protocol

Content scripts talk to the service worker via `chrome.runtime.sendMessage`:

| `type` | Payload | Purpose |
|---|---|---|
| `getNote` | `{downloadId}` | Enters the page's MAIN world to fetch the raw note object |
| `saveData` | `{downloadId, withComment, rnOnly, videoUrl, skipMedia}` | Assembles the file list and writes it to IndexedDB |
| `download` | `{downloadId}` | Downloads the listed files one by one |
| `downloadFiles` | `{data:{files:[…], taskId?}}` | Hands over a batch of files directly (used by the site adapters); when `taskId` is present, the cancel flag is checked on every round |
| `downloadUrl` | `{data:{url, filename, md?, mdFilename?}}` | Downloads media first, then (optionally) writes the md |
| `fetchMedia` | `{data:{url}}` | Fetches image bytes in the worker (bypassing CORS), returns `{ok, type, base64}`; only hosts on the `MEDIA_SUFFIXES` allowlist are fetched |
| `clearData` | `{downloadId}` | Clears the IndexedDB staging for one save (missing id fails with `clearData requires downloadId`) |
| `cancel` | `{downloadId?}` | Cancels a save: with an id only that task, without an id every running task |
| `taskEnd` | `{data:{taskId}}` | Cancel-task bookkeeping: the content side calls it after writing the md so the worker can drop the task entry |

Staging uses IndexedDB rather than memory: MV3 service workers get recycled, and in-memory variables do not survive a cancellation or an idle period.

**Anti-hotlink protection comes in two flavours.** For SSPAI, a `fetch` from the content script is enough: it carries the page origin, the CDN answers 200, and the bytes reach the downloader as a `data:` URL. `declarativeNetRequest` cannot solve this on its own — `chrome.downloads` requests are issued by the browser process, so `modifyHeaders` never sees them. The other flavour really needs a `Referer`, and an in-page `fetch` is blocked by CORS: Douban's image host (`doubanio.com`, 418 without it) and Weibo's (`sinaimg.cn`, 403) fall here. Those go through a static DNR rule that sets the header plus `fetchMedia`, which pulls the bytes in the service worker and inlines them as a `data:` URL. The rules live in `rules/douban-referer.json` and `rules/weibo-referer.json` and are scoped to `xmlhttprequest` only, so they never rewrite an image you open directly. Where a CDN serves a plain URL to anyone (Xiachufang), the URL is handed straight to the downloader with no fetch at all.

## Tests

```bash
npm i playwright && npx playwright install chromium

# Loads the repository root by default; can also point at another extension directory
EXT_DIR=/path/to/extension node test/panel-fit.mjs
node test/unit-kind.mjs
```

Tests fall into two groups: `unit-*` run assembly and formatting logic directly in Node (with stubbed `chrome`); the rest use Playwright to launch a real browser,
load the extension, feed it real page snapshots, and assert on what gets downloaded. Assertions revolve around the two invariants above; there is no pixel comparison.

Run all zero-dependency unit tests with `npm test` (same as `node test/run-unit.mjs`: one subprocess per file, PASS/FAIL summary).
CI (`.github/workflows/test.yml`) runs only this unit group on push / PR — browser cases need the uncommitted page snapshots and stay out of CI.

Playwright and Chromium paths are resolved by `test/_env.mjs`; no test hardcodes a user directory:
Playwright comes from `PW` (entry file) → `PW_ROOT` (node_modules dir) → the local WorkBuddy bundled copy → `node_modules/playwright`;
Chromium comes from `PW_EXE` → the newest `chromium-*` in the local ms-playwright cache → Playwright's own resolution.
On another machine just run `npm i playwright && npx playwright install chromium` (or pass `PW=… PW_EXE=…`); no test edits needed.

**Check the baseline before touching body serialization.** Every site shares the single walker in
`content/dom-to-md.js`, and its behavior is locked by the golden baseline in `test/dump-md.mjs`:

```bash
node test/dump-md.mjs --check   # byte-for-byte compare, reports only the first difference
node test/dump-md.mjs           # rebuild the baseline (run before a change, confirm it is intended)
```

`unit-thepaper-walk.mjs` and `unit-wechat-walk.mjs` are the offline version of the same idea: the old
implementation is copied in as `LEGACY()` and run against the new `walkWith` over identical synthetic
DOM, comparing body text and media lists character by character. They need no snapshots and can run in CI.

`unit-wechat-video.mjs` uses a mini DOM to cover WeChat videos: video-channel posts (`video_channel`) and embedded
`.js_mpvedio` boxes, switching to `blob:` URLs (with `pageBlob`) after prefetch, omitting references with a closing
note when prefetch fails, keeping the `类型` unchanged when videos are skipped, and counting/noting unstarted players
and iframe-only players.

Page snapshots (`test/fixtures/*.html`) are not committed for copyright reasons; tests that need them require you to supply your own.
`test/golden/` is derived from those snapshots and falls under the same restriction, so it is not committed either —
drop the snapshots in and rerun `dump-md.mjs` to rebuild it.

## Privacy

- No data collection, no telemetry, no communication with any server
- All network requests happen only on the site you are browsing and its image/video CDNs, solely to fetch content back and write it locally
- Four `permissions`, matching `manifest.json` one to one:
  - `downloads` — writing files to disk
  - `scripting` — running the extractor in the MAIN world of Xiaohongshu pages to read the raw note object
  - `storage` — remembering panel options
  - `declarativeNetRequestWithHostAccess` — adding a single `Referer` request header for the Douban, Weibo and Fengniao image hosts (three static rules under `rules/`)
- `host_permissions` (8 entries, matching `manifest.json` one to one):
  - Default mode (8): `*.xiaohongshu.com`, `*.doubanio.com`, `*.sinaimg.cn`, `cdnfile.sspai.com`, `cdn-static.sspai.com`, `vv.video.qq.com`, `bbs.qn.img-space.com`, `*.toutiaoimg.com` — reading Xiaohongshu note data, fetching image bytes for Douban / Weibo / Fengniao / SSPAI and signed Toutiao image URLs in the background, and Tencent's public `getinfo` for gooood videos
- `optional_host_permissions` (19 entries, matching `manifest.json` one to one): not requested at install; asked in the click gesture the first time you choose a custom folder, and handed back when you click "Restore default":
  - Custom download folder (19): `*.xhscdn.com`, `*.qpic.cn`, `*.qlogo.cn`, `*.thepaper.cn`, `*.chuimg.com`, `*.xiachufang.com`, `*.adsttc.com`, `*.archdaily.com`, `*.archdaily.cn`, `*.gooood.cn`, `*.zdmimg.com`, `*.smzdm.com`, `*.chiphell.com`, `*.pcbeta.com`, `*.right.com.cn`, `*.erji.net`, `*.abbs.com.cn`, `*.xitek.com`, `*.tc.qq.com` (the Tencent video CDN returned by `getinfo` for gooood; measured host `omex.tc.qq.com` — the earlier whole-domain `*.qq.com` was over-broad) — only used after you pick a custom folder on the settings page, when the worker fetches media bytes directly and writes them into that folder; unused once you restore the default folder
- `content_scripts` cover the eighteen supported sites only (the capsule plus that site's adapter); site media domains for custom-folder writes are listed under `optional_host_permissions` above
- `minimum_chrome_version`: `116` — the settings page uses `chrome.runtime.getContexts` to tell popup context apart, and `scripting.executeScript` with `world: "MAIN"` needs 95+

## Disclaimer

This project is intended solely for **local backup of content you have already legally accessed**. Users must comply with the terms of service and content copyright of the target sites.
Do not use it for bulk scraping, redistribution, or commercial purposes. Copyright in all text and images in the output belongs to the original authors.

## License

[Apache-2.0](./LICENSE). No third-party runtime dependencies (no bundler, no external libraries); `build.ps1` only verifies and compresses.
