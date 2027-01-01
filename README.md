# 小红虾 · Clipper-Sharpen

> 一个 Chrome / Edge 扩展（Manifest V3）：把小红书笔记、Discuz 论坛帖子（Chiphell / 远景 / 恩山 / 耳机大家坛）、
> 豆瓣影评与小组话题、少数派文章、什么值得买文章、微信公众号文章、澎湃新闻文章、单篇微博、下厨房菜谱、
> 蜂鸟摄影帖、色影无忌主站文章、ABBS 建筑帖、ArchDaily / 谷德建筑案例，
> 连同图片、视频、评论，存成一份带 YAML frontmatter 的 Markdown + 分类媒体目录。

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](./LICENSE)

**中文** · [English](./README.en.md)

---

## 它解决什么问题

把网页存成 Markdown 的工具不少，但落到「图文混排 + 原图 + 评论」这一步，几乎都要手工收拾：
图片顺序丢了、评论没地方放、文件名带着一堆非法字符、md 里的相对路径渲染出来是死链。

这个扩展只做一件事：**在页面上点一下，得到一个能直接放进笔记库的目录**。

| | |
|---|---|
| 正文 | 保留标题层级、段落、引用、列表；站点自己的装饰性元素（分享栏、推荐位、编辑入口）剔除 |
| 图片 | 按正文出现顺序落盘，扩展名按**真实 MIME** 推，不按 URL 后缀猜 |
| 视频 | 小红书视频按档位（清晰度）选择；什么值得买的站内视频解密防盗链后落盘 |
| 评论 | 可选「正文+回复」，楼层、IP 属地、点赞数、被回复对象一并保留 |
| 命名 | 顶层统一收进默认下载目录下的 `Clipper/`，与浏览器自带下载分开；其下为 `<标题>/YYYY.MM.DD_<标题>_<作者>.md`，标题中的空白与括号不进路径，作者只留在 MD 文件名；无标题归入 `Clipper/未命名文件_<作者>_<发布日期>/`，避免不同作者或日期的内容混放 |

## 支持的站点

| 站点 | 域名 | 内容 | 备注 |
|---|---|---|---|
| 小红书 | `xiaohongshu.com` | 图文笔记、视频笔记（选清晰度）、实况图、原视频、评论 | 支持「正文」「正文+回复」「图片下载/跳过」；视频贴的封面可单独下载/跳过 |
| Chiphell | `chiphell.com` | 论坛帖子正文与全部图片 | 支持「只看楼主」（`authorid`）与跨页翻页 |
| 远景论坛 | `bbs.pcbeta.com` | 论坛帖子正文与全部图片 | 与 Chiphell 共用一套 Discuz 引擎，零新增 JS |
| 恩山无线 | `right.com.cn` | 论坛帖子正文与全部图片 | 同上；站方有滑块风控，脚本化跑会撞验证码 |
| 耳机大家坛 | `erji.net` | 论坛帖子正文、图片、回复 | 帖子不静态化，走 `forum.php?mod=viewthread` |
| 豆瓣 | `douban.com` | 影评 / 书评 / 乐评长文、小组话题、个人动态，及配图 | 影评与个人动态已实测；小组页对自动化回 403，类名按多候选兜底，认不出正文时按钮报「未识别」且一个文件都不写。图片在 `doubanio.com`，裸请求回 418，后台补 Referer 后取字节。动态页的 `h1.topic-title` 是空壳，标题退回正文首句前 24 字；整组相册图不在 DOM 里（挂在 `window._CONFIG.topic.photos`，由页面 JS 渲染），改为读内联脚本里的配置取全，md 末尾补「## 图片」把没被正文引用的图按原序列出，保证引用数 == 落盘数 |
| 少数派 | `sspai.com` | 文章正文、图片、评论 | 图片直连 403，走内容脚本取字节 |
| 什么值得买 | `post.smzdm.com` | 文章正文、图片、站内视频、评论 | 只认 `/p/` 文章页；图片后缀 `.jpg` 不可信，MIME 要还原 |
| 微信公众号 | `mp.weixin.qq.com` | 文章正文、图片与视频（视频型文章、图文内嵌视频） | 结构与其它站点一致；只做单篇手动。视频在页面上下文取成 Blob 再交后台落盘（`mpvideo.qpic.cn` 直链在下载器里会被 403），面板可单独「视频 下载/跳过」；未起播取不到直链的视频省略引用并在文末注记 |
| 澎湃新闻 | `thepaper.cn` | 文章正文、原图、标签、评论、内嵌音视频与「听全文」 | 只认 `/newsDetail_forward_<id>`；评论合并热评/新评并按 ID 去重，保留一级回复；普通 MP3/MP4 直接下载，HLS（m3u8）、DRM 与 iframe 不处理 |
| 微博 | `m.weibo.cn` | **单篇**图文 / 组图，取 `/large/` 原图 | **只做单篇**：仅 `/status/<id>` 与 `/detail/<id>`，用户主页、话题页、批量都不支持；视频封面不算配图，不下视频 |
| 下厨房 | `xiachufang.com` | 菜谱简介、用料表、逐步图、成品图 | 图片剥掉 `?imageView2/…` 取原图；CDN 裸请求即 200，无需 Referer |
| 蜂鸟摄影 | `m.fengniao.com` / `bbs.fengniao.com` | 作品帖、原图、EXIF、回复 | 支持 `/forum/<id>` 与 `_p<postid>` 永久链接；后台带 Referer 取图，HTML 错误页不会存成 JPG |
| 色影无忌 | `vision.xitek.com` | 主站资讯、赛事文章与原图 | 只注入 `/news/`；`forum.xitek.com` 当前不可达，未做论坛适配 |
| ABBS建筑论坛 | `abbs.com.cn` | 建筑帖子、栏目文章、图片、分页与回复 | 论坛用 Jute `tr.odd` 楼层；裸域 / www 的 news、report、topic、books 等一级栏目 `/read.php` 共用文章抽取；`readn.php` 不在支持范围；图片升级 HTTPS |
| ArchDaily | `archdaily.com` / `archdaily.cn` | 建筑案例、图库、公开音频预览与外部视频链接 | 面板分两行统计正文图片/图库图片，共用一个图片开关；图库存 `gallery/`，公开音频预览存 `media/` |
| 谷德设计网 | `gooood.cn` | 建筑、景观、室内案例、原图与公开视频 | 图片与视频各有独立下载/跳过开关；腾讯 iframe 经公开 `getinfo` 解析非 DRM MP4 |
| 今日头条 | `toutiao.com` / `m.toutiao.com` | 图文文章、微头条的正文、图片与话题 | 只认 `/article/<id>` 与 `/w/<id>` 单页；正文播放器不下载，只备 `正文`（不抓评论）；图片带 `x-signature`，原样交给后台代取 |

> 今日头条的 `/article/` 与 `/w/`（微头条）由 `content/toutiao.js` 适配；自动展开播放器的视频页、推荐流和批量列表不归这里管。

> 澎湃音频与视频统一使用标准 Markdown 引用 `![音频 N](./media/文件.mp3)`，
> 任何支持本地相对路径的阅读器都能直接播放（Obsidian、Typora、VS Code 预览均可）。

> 表格、弹窗、`manifest.content_scripts.matches` 三处**顺序一致**。浏览器扩展详情页按 manifest 的
> 顺序逐条列出 `*://*.<域名>/*`，扩展改不了那串文案，但可以保证顺序对得上，从上往下逐条能对上号。
> 末尾另有多出来两行 `*://*.doubanio.com/*` / `*://*.sinaimg.cn/*`（图床的 host 权限），
> 是浏览器自动补在 `content_scripts.matches` 之后的。
> 微博桌面版（`weibo.com/detail/<mid>`）的适配器已在 manifest 里，但接口字段全部按公开接口构造、
> **没在登录态下验证过**，所以站点表暂不计入；等实测过再补成正式支持。
> 下厨房详情页有滑块风控，脚本化访问会拿到验证页，它的回归用例喂的是用户保存的页面快照。

> **加站时两个 matches 不是一回事**：`content_scripts.matches` 可以带路径
> （`*://m.weibo.cn/status/*` 收窄到单篇微博页）；`web_accessible_resources[].matches`
> **只允许 origin 级模式**，路径必须是 `/*`，写成 `/status/*` Chrome 会直接拒绝加载整个扩展，
> 报 `Invalid value for 'web_accessible_resources[0]'. Invalid match pattern.`。
> 加站时两处手改，改完先在浏览器里加载一次，别等发出去才发现。

## 安装

**从 Release 安装**

1. 下载最新的 `Clipper-Sharpen-<版本>.zip` 并解压到一个固定目录（别放桌面，删了就没了）
2. 打开 `chrome://extensions`（Edge 是 `edge://extensions`）
3. 右上角打开「开发者模式」
4. 点「加载已解压的扩展程序」，选中解压出来的目录
5. 打开任一支持的站点，页面右侧会出现一枚红色胶囊

> 需要 Chromium 内核 **Chrome / Edge 116 及以上**（manifest 声明 `minimum_chrome_version: 116`）。

**从源码安装**：同上，第 4 步选仓库根目录即可 —— 仓库本身就是解压后的扩展目录。

> 仓库根是**唯一源码**，`dist/` 只是 `build.ps1` 生成的产物镜像，不要在里面改代码。
> 运行时没有构建步骤（无打包、无外部库）；`build.ps1` 只负责校验清单引用、`node --check`、
> 重建 `dist/Clipper-Sharpen/` 并打出 `dist/Clipper-Sharpen-<版本>.zip`。
> 发版：`powershell -NoProfile -ExecutionPolicy Bypass -File build.ps1 -Bump 0.8.2`。

> 升级：替换目录里的文件后，回到扩展页点一下该扩展的刷新按钮。

## 用法

| 动作 | 结果 |
|---|---|
| 悬停胶囊 | 展开参数面板 |
| 点胶囊 | 按当前参数直接保存（图文贴＝正文 + 图片；视频贴＝正文 + 所选清晰度） |
| 面板「正文」 | 只存正文与媒体，不带评论 |
| 面板「正文+回复」 | 正文 + 评论区（含楼中楼一层） |
| 面板「图片 下载 / 跳过」 | 跳过则只落 md，媒体一个都不抓 |
| 面板「视频清晰度」 | 档位列表带各档体积，默认选中短边 ≤ 1080P 的最高**有声**一档；小红书新版把 1080P/2K/4K 放在无声 fMP4 里（音频单独拆流），面板会在这些档位标「无声」，只有 720P 渐进 mp4 带 AAC 时默认就落在它上面 |
| 下载中再点胶囊 | 取消本次保存（已落盘的媒体保留，md 仍会写出并标注「已取消」；小红书与 10 个共用 clip-common 的站点均支持） |

**不提供批量下载。** 批量要连点几十个详情页、还要写盘权限，对站点不友好，也容易把账号送进风控。

### 下载目录

默认保存在浏览器默认下载目录的 `Clipper/` 子目录下，与浏览器自带下载分开。在设置页「下载目录」里点「选择自定义文件夹…」时，浏览器会**先**请求访问各站点图床的可选权限（manifest 的 `optional_host_permissions`，19 条；安装时不索取，已授权则不再弹窗），同意后**再**弹出系统文件夹对话框；授权文件夹后，后续保存直接写入 `<所选文件夹>/<标题>/…`（不再额外套一层 `Clipper/`）。点「恢复默认」切回默认目录并交还这批可选权限。若图床权限之后在浏览器扩展页被收回，设置页会提示并可用同一按钮重新授予（文件夹仍可写时无需重选）。

## 产物形态

```
Clipper/
└── S101峡谷两日游/
    ├── 2026.08.03_S101峡谷两日游_张三.md
    ├── 2026.08.03_S101峡谷两日游-comments.json
    ├── images/
    │   ├── 2026.08.03_S101峡谷两日游-01.png
    │   └── 2026.08.03_S101峡谷两日游-02.jpg
    ├── media/
    │   └── 2026.08.03_S101峡谷两日游-01.mp4
    └── comments/
        ├── 2026.08.03_S101峡谷两日游-01-c1.png
        └── 2026.08.03_S101峡谷两日游-01-c2.png
```

所有站点共用这套结构，全部落在浏览器默认下载目录下的 `Clipper/` 里，不和 Edge / Chrome 自带下载混放。`comments/` 示例中的 `01` 是所属一级评论序号，二级评论沿用所属一级评论的序号；`cN` 是整篇内容内全局递增的评论图序号，不按单条评论重置。

```yaml
---
来源: 小红书
作者: 张三
时间: 2026-08-03_14:22:31
类型: 图文+视频
链接: https://www.xiaohongshu.com/explore/xxxx
---
```

`类型` 按笔记里实际有什么来判：有图有视频 → `图文+视频`，只有视频 → `视频`；音频参与判断时可得到 `图文+音频`、`音视频` 或 `图文+音视频`；只有图或无媒体 → `图文`。
它描述的是**笔记本身**，不随「跳过」这类保存选项变化 —— 否则同一篇贴存两次会得到两种类型。

### 两条不变式

1. **正文引用数 == `images/` + `media/` 中的正文媒体数 == 面板计数。** 三者不等就是 bug。
   `comments/` 中的评论图不计入这条等式；它们在对应评论文字后另有自己的引用。每段被引用的视频只产生一个主文件，不把其他清晰度或原片副本混入计数。
2. **md 里的相对路径必须是合法 URI。** 标题中的空白与括号在命名时移除；作者名等其余片段仍可能含空格或括号，
   而 CommonMark 的链接目标会被这些字符截断或拆坏。因此写入 `images/`、`media/`、`comments/` 的引用仍统一经过 URI 转义。
   （不能用 `encodeURIComponent`：它对 `( ) ' ! *` 一个都不转，括号留在路径里照样把链接拆坏。）

## 各站点的坑（实测记录）

**少数派的防盗链。** `chrome.downloads.download` 发出的请求带不上 Referer，而 `declarativeNetRequest` 的
`modifyHeaders` 对下载请求完全无效 —— 那是浏览器进程直接发的，不经扩展能改写的链路。解法是内容脚本先
`fetch`（带页面来源，200）→ blob → `data:` URL → 再交给下载器。

**什么值得买的假后缀。** `xxx.png_e1080.jpg` 尾部那个 `.jpg` 是服务端指令，真实返回的是 `image/png`：

| URL | 状态 | 真实类型 | 体积 |
|---|---|---|---|
| `xxx.png_e1080.jpg` | 200 | `image/png` | 697 KB |
| `xxx.png_fo710.jpg` | 200 | `image/png` | 284 KB |
| `xxx.png`（裸地址） | 403 | — | — |

所以扩展名从**指令前面那段**推，不发额外请求探测，也不会因为下载器按 MIME 改名而让 md 引用与落盘对不上。
视频地址是签名过的（`?t=…&sign=…`），**不能**做档位改写，改了就失效。

**Chiphell 的作者模式。** 带 `authorid` 参数进入「只看楼主」时，楼层归属要改判；从第 2 页进入时必须回第 1 页
取元信息（目录名、作者、时间），否则会取到回帖人。

**Chiphell 的附件格。** 作者上传但没插进正文的图，Discuz 排在帖子底部
`div.pattl > ignore_js_op > dl.tattl > div.savephotop` 里，**在 `td.t_f` 之外**。
只扫 `td.t_f` 会整批漏图（实测 tid=2915041：正文 7 张、附件格 29 张，共 36 张）。
`postImages()` / `postBody()` 现按「`td.t_f` + 同楼层附件格」合并，按 URL 去重。

**值得买的评论作者。** 页面上 `.display-nickname` 出现 40 次，全是**评论**作者；正文作者只在
`meta[property="article:author"]` 里。

## 加一个 Discuz 站

Discuz! X3 的帖子页结构在各站之间高度一致，所以四个 Discuz 站共用 `content/discuz.js` 一份引擎：
正文 `td.t_f[id^="postmessage_"]`、作者 `.authi .xw1`、发帖时间 `em[id^="authorposton"]`、
附件格 `.pattl / .tattl`、引用 `.quote`、翻页 `.pg a`、面包屑 `#pt`。

新增站点只要两处改动：

1. `content/discuz.js` 顶部的 `SITES` 里加一条 —— 域名正则、`source` 名、`parse()`（URL → tid/page/authorid）、
   `pageUrl()`（翻页地址）。**不需要写新的 content script。**
2. `manifest.json` 里 `content_scripts.matches` 与 `web_accessible_resources.matches` 各加该域名 ——
   后者**只能写 `*://<域名>/*`**（origin 级），别把前者的 `/status/*` 这类路径顺手抄过去，
   否则整个扩展加载失败（见上文「加站时两个 matches 不是一回事」）。

改完用两个脚本验：

```bash
# 老站回归：新旧适配层输出必须逐字节一致（37 个文件 / 36 张图）
PW=… PW_EXE=… node test/regress-discuz.mjs <旧版目录> <新版目录> <帖子快照.html>

# 新站实跑：真页面打开 → 注入 → 点胶囊 → 断言正文与 frontmatter
PW=… PW_EXE=… node test/e2e-real-discuz.mjs https://bbs.pcbeta.com/viewthread-1079227-1-1.html

# 豆瓣：额外断言「每张图都拿到真字节」（裸请求会 418，不能退回原地址）
PW=… PW_EXE=… node test/e2e-real-douban.mjs https://movie.douban.com/review/17890635/

# 豆瓣小组话题：小组/社区侧对自动化回 403，真页面跑不了，用例用自造页面离线跑
PW=… node test/douban-topic.mjs

# 微博：断言图片已升级成 /large/ 且拿到真字节（裸请求会 403）
PW=… PW_EXE=… node test/e2e-real-weibo.mjs https://m.weibo.cn/status/5359048358626912

# 下厨房：站方滑块风控拦自动化，改用本地页面快照离线跑
SNAP=~/Pictures/某菜谱.html PW=… PW_EXE=… node test/e2e-xcf-snapshot.mjs

# 澎湃新闻：断言真实作者/时间/标签、原图、评论/回复、MP3/MP4、跳过媒体与失败引用清理
PW=… PW_EXE=… node test/e2e-real-thepaper.mjs https://www.thepaper.cn/newsDetail_forward_34440595

# 蜂鸟：移动帖、跨页原图、EXIF 与评论
PW=… PW_EXE=… node test/e2e-real-fengniao.mjs https://m.fengniao.com/thread/12092851.html

# 色影无忌主站：正文、两张原图与日期
PW=… PW_EXE=… node test/e2e-real-xitek.mjs https://vision.xitek.com/news/202602/02-370406.html

# ABBS：100 张 HTTPS 图片、分页与回复
PW=… PW_EXE=… node test/e2e-real-abbs.mjs "https://www.abbs.com.cn/bbs/post/view?bid=52&id=341741224&sty=1&tpg=1&age=100"

# ABBS 各资讯栏目；蜂鸟桌面桥接
PW=… PW_EXE=… node test/e2e-real-abbs-articles.mjs
PW=… PW_EXE=… node test/fengniao-desktop.mjs

# ArchDaily + 谷德：异步正文、完整图库、原图与公开视频
PW=… PW_EXE=… node test/e2e-real-architecture.mjs
```

`PW` / `PW_EXE` 指向任意一份 playwright 与 chromium 即可，不必装进仓库。

## 公众号

单篇手动剪藏，落盘结构与其它站点完全一致：`Clipper/<标题>/` 目录下 `YYYY.MM.DD_标题_公众号名.md`
配 `images/` 与 `media/`。批量抓取、历史文章导入、订阅推送都不在本扩展范围内——微信对批量抓取有明确条款，
这条线不碰。

视频：

- **视频型文章**（页面是 `.rich_media_area_primary.video_channel`，播放器在 `#js_mpvedio.mpvideo_wrp`，
  `#js_content` 只是分享简介）与**图文内嵌视频**（`#js_content` 里的 `.js_mpvedio` 容器，尾部面板是噪声）
  都会存：视频落 `media/<日期>_<标题>-01.mp4`，正文写 `![视频 1](./media/…)`，frontmatter「类型」按实际内容判
  （纯视频文章是「视频」，图文夹视频是「图文+视频」）。
- `mpvideo.qpic.cn` 直链只在**公众号页面上下文**里可用：内容脚本 `fetch` 实测 200/206；后台 SW 直接 fetch
  同一 URL 时通时 403；`chrome.downloads` 直接下直链必然 `SERVER_FORBIDDEN`。所以内容脚本先在同页把视频取成
  Blob，再交后台落盘；自选目录由后台取同一个 `blob:` URL 流式写盘。没有为此新增任何 host 权限。
- 只保留播放器**当前签发**的那一档画质（`<video src>` 里的 `dis_k` / `dis_t`，随页面会话有效；要换档先在播放器里
  切画质）。播放器是懒加载的：还没起播（没有 `<video>` 或没有直链）或只有 iframe 播放器时，正文省略引用并在文末注记
  「有 N 个视频未能保存（未取到视频直链）」；已起播但页面久置后直链失效时同样省略并记原因（如 `HTTP 403`）。
- 面板两行开关：「图片 下载/跳过」「视频 下载/跳过」（只有页面里有视频时才显示视频行）；默认都下载，
  偏好存在 `chrome.storage.local` 的 `wx-prefs`。

## 项目结构

```
manifest.json          MV3 清单：16 个 content script / 18 个站点 + 一个 service worker
js/
  background.js        消息路由、IndexedDB 暂存、小红书取数与组装
  rn-format.js         命名 / frontmatter / 图文混排 / 清晰度档位，所有站点共用
  setting.js|css       设置页（站点列表与版本号）
content/
  index.js|css         小红书：胶囊、面板、评论展开、进度、清晰度、原视频
  discuz.js|css        Discuz! X 通用引擎（Chiphell / 远景 / 恩山 / 耳机大家坛）：作者模式、跨页、附件格
  douban.js|css        豆瓣：影评 / 书评 / 乐评 + 小组话题 + 个人动态，图片经后台补 Referer 取字节
  wechat.js            微信公众号：正文、图片与视频（视频型文章 / 图文内嵌）解析
  thepaper.js          澎湃新闻：正文、原图、评论、内嵌音视频与听全文
  clip-common.js       新站共用引擎（图片/视频独立开关、评论与失败注记）
  dom-to-md.js         通用 DOM → Markdown 与图片占位
  fengniao.js          蜂鸟摄影移动帖：楼主楼层、EXIF 与分页
  xitek.js             色影无忌主站文章
  abbs.js              ABBS：论坛、各资讯栏目、HTTPS 图片与分页
  archdaily.js         ArchDaily：公开正文接口与完整项目图库
  gooood.js            谷德：safe-html、CDN 原图与腾讯公开视频
  toutiao.js           今日头条：文章 / 微头条的正文、图片与话题（不抓评论）
  sspai.js|css         少数派：含防盗链处理
  smzdm.js|css         什么值得买：含 MIME 还原与视频解密
  weibo.js|css         微博：单篇图文，图片升级到 `/large/` 原图
  weibo-desktop.js     微博桌面版：实验，接口未在登录态验证
  xiachufang.js|css    下厨房：菜谱解析，剥掉缩略图转码指令
  format-size.js       体积格式化（1000 进制，不引库）
setting.html           设置页
test/                  Playwright 端到端用例
```

### 后台消息协议

内容脚本通过 `chrome.runtime.sendMessage` 与 service worker 通信：

| `type` | 载荷 | 作用 |
|---|---|---|
| `getNote` | `{downloadId}` | 进页面 MAIN 世界取原始 note 对象 |
| `saveData` | `{downloadId, withComment, rnOnly, videoUrl, skipMedia}` | 组装文件清单并写入 IndexedDB |
| `download` | `{downloadId}` | 按清单逐个落盘 |
| `downloadFiles` | `{data:{files:[…], taskId?}}` | 直接下发一批文件（各站适配层用这条）；带 `taskId` 时每轮会检查取消标志 |
| `downloadUrl` | `{data:{url, filename, md?, mdFilename?}}` | 先下媒体，再（可选）写 md |
| `fetchMedia` | `{data:{url}}` | 后台代取图片字节（绕开 CORS），返回 `{ok, type, base64}`；仅放行 `MEDIA_SUFFIXES` 白名单内的图床域名 |
| `clearData` | `{downloadId}` | 清空该次保存的 IndexedDB 暂存（缺 id 会报错 `clearData requires downloadId`） |
| `cancel` | `{downloadId?}` | 取消保存：带 id 只取消该任务，不带则取消全部在跑任务 |
| `taskEnd` | `{data:{taskId}}` | 取消任务收尾：content 侧写盘完成后调用，注销 background 侧的任务条目 |

**防盗链分两种**：少数派是「内容脚本 fetch 就够」；`doubanio.com` / `sinaimg.cn` 这类是
「必须带 Referer，页面内 fetch 又被 CORS 挡住」，只能由静态 DNR 规则改请求头 + `fetchMedia`
后台代取，取回的字节内联成 `data:` URL 再交给下载器。规则分别在
`rules/douban-referer.json`（418）、`rules/weibo-referer.json`（403）与 `rules/fengniao-referer.json`（蜂鸟图床）。

暂存走 IndexedDB 而不是内存：MV3 的 service worker 会被回收，内存变量活不过一次取消或一次空闲。

## 测试

```bash
npm i playwright && npx playwright install chromium

# 默认加载仓库根目录；也可以指向别处的扩展目录
EXT_DIR=/path/to/extension node test/panel-fit.mjs
node test/unit-kind.mjs
```

用例分两类：`unit-*` 在 Node 里直接跑组装与格式化逻辑（打桩 `chrome`），其余用 Playwright 起真实浏览器
加载扩展、喂真实页面快照、断言下载到的东西。断言围绕上面那两条不变式，不做像素比对。

`unit-*` 全部零依赖，一键跑全部单测：`npm test`（等价 `node test/run-unit.mjs`，逐个起子进程汇总 PASS/FAIL）。
CI 见 `.github/workflows/test.yml`：push / PR 时只跑这组单测；浏览器用例依赖不入库的页面快照，不进 CI。

```bash
npm test                                             # 全部 unit-*（零依赖，CI 同款）
for f in test/unit-*.mjs; do node "$f" || echo "FAIL $f"; done   # 等价的 shell 写法
```

**离线全量**（不碰真站，约三分半；改完任何 `content/` 或 `js/` 都该跑这一条）：

```bash
export SNAP=~/Pictures/<菜谱页面快照>.html
for f in test/unit-*.mjs test/xhs-*.mjs test/smzdm-*.mjs test/sspai-*.mjs \
         test/e2e-discuz-blocked.mjs test/e2e-xcf-snapshot.mjs \
         test/one-click.mjs test/chh-attach.mjs test/quality-default.mjs \
         test/panel-compare.mjs test/panel-fit.mjs test/douban-topic.mjs; do
  node "$f" >/dev/null 2>&1 || echo "FAIL $f"
done
```

`e2e-real-*` 要真页面（会撞风控），`regress-discuz` 要一个旧版扩展目录做基线，两者不在上面这条里。

今日头条有两个离线用例（不碰真站）：

```bash
node test/unit-toutiao.mjs        # manifest 注入范围 / 适配器匹配 / 标题与链接归一
node test/unit-media-hosts.mjs    # fetchMedia 白名单放行 *.toutiaoimg.com
node test/e2e-toutiao-snapshot.mjs # 用自己保存的头条快照跑完整剪藏链路（放 test/fixtures/toutiao-*.html）
```

共享胶囊（clip-common）的定位回归：`node test/clip-place.mjs`（合成页含隐藏 h1 + 吸顶页头 + 右侧交互元素，验证胶囊只认可见锚点、与网页按钮相撞时在竖直方向让到最近的空位）。
Playwright 与 Chromium 的路径由 `test/_env.mjs` 统一探测，测试代码里不再写死用户名目录：
Playwright 依次取 `PW`（入口文件）→ `PW_ROOT`（node_modules 目录）→ 本机 WorkBuddy 自带副本 →
`node_modules/playwright`；Chromium 依次取 `PW_EXE` → 本机 ms-playwright 缓存里最新的 `chromium-*` →
交给 Playwright 自己解析。换机 / 团队协作只需 `npm i playwright && npx playwright install chromium`
（或显式 `PW=… PW_EXE=…`），不用改任何用例。

其中两个守的是「整篇内容一个字节都不落」的底线：`unit-name`（落盘名的字符清洗与长度闸门——
Chrome 对非法 filename 是直接 reject，不是截断）与 `unit-download`（md / comments.json
必须确知写完了才算成功，视频大图不等待）。

`unit-clip-cancel` 守的是「取消」这件事在两边都成立：content 侧每批开头停手、
background 侧每轮问一次 `isCancelled(taskId)`，并且取消之后仍要把半成品笔记写下去
（盘上散着一堆没有索引的图最难受）。它同时钉住一条容易退化的推论：后台回
`cancelled:true` 的那一批不能算成功——`downloadList` 只回一个计数、不回文件名，
把计数对回文件名就只能靠猜，猜错就是悬空链接。

**改正文序列化逻辑时先看基准**。所有站点共用 `content/dom-to-md.js` 这一份 walker，
它的行为由 `test/dump-md.mjs` 的 golden 基准守着：

```bash
node test/dump-md.mjs --check   # 与基准逐字符比对，只报第一处差异
node test/dump-md.mjs           # 重建基准（改之前先跑，确认改动是想要的）
```

`unit-thepaper-walk.mjs` 与 `unit-wechat-walk.mjs` 是同一思路的离线版：把旧实现抄成 `LEGACY()`
与新的 `walkWith` 跑同一批合成 DOM，逐字符比对正文与媒体清单。这两个不需要快照，能进 CI。

`unit-wechat-video.mjs` 用一套 mini DOM 覆盖公众号视频：视频型文章（`video_channel`）与图文内嵌 `.js_mpvedio`、
预取成功换 `blob:` URL（带 `pageBlob`）/ 预取失败省略引用并注记 / 跳过视频不改「类型」、
播放器未起播与 iframe 播放器的计数和注记。

页面快照（`test/fixtures/*.html`）因版权原因不入库，缺快照的用例需要你自备。
`test/golden/` 是快照的派生物，受同一条限制，所以也不入库——放了快照再跑一次 `dump-md.mjs` 就能重建。

## 隐私

- 不采集任何数据，不发遥测，不与任何服务端通信
- 全部网络请求只发生在你正在浏览的站点与其图片/视频 CDN 上，目的仅是把内容取回来写到本地

权限清单与 `manifest.json` 一一对应：

| 项 | 内容 | 用途 |
|---|---|---|
| `permissions` | `downloads` / `scripting` / `storage` / `declarativeNetRequestWithHostAccess` | 落盘；在小红书页 MAIN 世界取原始 note；记住面板选项；只给豆瓣、微博、蜂鸟图床补 `Referer` 请求头（三条静态规则见 `rules/`） |
| `host_permissions` | 8 条（逐条见下） | 默认模式：小红书取数，豆瓣 / 微博 / 蜂鸟 / 少数派图床与头条带签名图片由后台代取，腾讯 `getinfo` 仅用于谷德公开视频 |
| `optional_host_permissions` | 19 条（逐条见下） | 自选下载目录：首次点「选择自定义文件夹…」时在点击手势内申请，后台据此直接取回各站点图片 / 视频字节写入所选目录；安装时不索取，点「恢复默认」即交还 |
| `content_scripts` | 18 个站（见上表） | 只在对应页面注入胶囊与适配层；自选目录模式取字节的站点媒体域名见下面的 `optional_host_permissions` |
| `minimum_chrome_version` | `116` | 设置页用 `chrome.runtime.getContexts` 区分弹窗形态；`scripting.executeScript` 的 `world: "MAIN"` 需 95+，一并按 116 兜底 |

`host_permissions` 与 `optional_host_permissions` 逐条对应 `manifest.json`：

- 默认模式（8）：`*.xiaohongshu.com` / `*.doubanio.com` / `*.sinaimg.cn` / `cdnfile.sspai.com` / `cdn-static.sspai.com` / `vv.video.qq.com` / `bbs.qn.img-space.com` / `*.toutiaoimg.com`（`manifest.host_permissions`）
- 自选下载目录（19）：`*.xhscdn.com` / `*.qpic.cn` / `*.qlogo.cn` / `*.thepaper.cn` / `*.chuimg.com` / `*.xiachufang.com` / `*.adsttc.com` / `*.archdaily.com` / `*.archdaily.cn` / `*.gooood.cn` / `*.zdmimg.com` / `*.smzdm.com` / `*.chiphell.com` / `*.pcbeta.com` / `*.right.com.cn` / `*.erji.net` / `*.abbs.com.cn` / `*.xitek.com` / `*.tc.qq.com`（`manifest.optional_host_permissions`；谷德腾讯视频 `getinfo` 返回的 CDN，实测为 `omex.tc.qq.com`；旧版整域 `*.qq.com` 过宽已收紧）

## 免责声明

本项目仅用于**个人已合法访问内容的本地备份**。使用者需自行遵守目标站点的服务条款与内容版权，
请勿用于批量抓取、二次分发或商业用途。产物中的文字与图片版权归原作者所有。

## License

[Apache-2.0](./LICENSE)。无第三方运行时依赖（无打包、无外部库）；`build.ps1` 只做校验与压缩，不引入依赖。
