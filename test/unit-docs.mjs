/* 文档 / 清单同步的零依赖单测（M2）。
 *
 * 手改 manifest 后最容易漏更的地方：README 的 host_permissions / optional_host_permissions
 * 逐条清单、站点数 / content_scripts 数、发版示例里的版本号、设置页的站点计数。
 * 这里把「文档里写的」和「manifest / setting.html / setting.js 里真的」逐项对齐，
 * 以后加站或调整权限只改代码不改文档会直接红。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const EXT = process.env.EXT_DIR || path.resolve(".");
const read = (name) => fs.readFileSync(path.join(EXT, name), "utf8");
const manifest = JSON.parse(read("manifest.json"));
const zh = read("README.md");
const en = read("README.en.md");
const html = read("setting.html");

/* manifest 的 host 权限：*://*.a.com/* → *.a.com；*://b.a.com/* → b.a.com */
const hostOf = (pattern) => {
  const m = /^\*:\/\/([^/]+)\/\*$/.exec(pattern);
  assert.ok(m, `host_permissions 出现非 *://host/* 形态：${pattern}`);
  return m[1];
};
const manifestHosts = new Set(manifest.host_permissions.map(hostOf));
const optionalHosts = new Set((manifest.optional_host_permissions || []).map(hostOf));
assert.equal(manifestHosts.size, manifest.host_permissions.length, "host_permissions 不应有重复条目");
assert.equal(optionalHosts.size, (manifest.optional_host_permissions || []).length, "optional_host_permissions 不应有重复条目");
for (const h of optionalHosts) {
  assert.ok(!manifestHosts.has(h), `同一 host 不应同时出现在必选与可选权限：${h}`);
}

/* 从「- 默认模式（8）：`a` / `b` …」这一行取反引号里的条目，遇到说明性括号即止 */
function tokensAfterColon(line) {
  const start = line.search(/[：:]/);
  assert.ok(start > 0, `找不到冒号：${line.slice(0, 40)}`);
  const body = line.slice(start + 1).split(/[（(]|\s—\s/)[0];
  return [...body.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
}
function lineByPrefix(text, prefix) {
  const line = text.split(/\r?\n/).find((l) => l.trimStart().startsWith(prefix));
  assert.ok(line, `README 缺少「${prefix}」这一行`);
  return line;
}

const zhDefault = tokensAfterColon(lineByPrefix(zh, "- 默认模式（8）"));
const zhCustom = tokensAfterColon(lineByPrefix(zh, "- 自选下载目录（19）"));
const enDefault = tokensAfterColon(lineByPrefix(en, "- Default mode (8)"));
const enCustom = tokensAfterColon(lineByPrefix(en, "- Custom download folder (19)"));

assert.equal(zhDefault.length, 8, "README 默认模式应列 8 条");
assert.equal(zhCustom.length, 19, "README 自选下载目录应列 19 条");
assert.deepEqual(enDefault, zhDefault, "中英文 README 默认模式清单应一致");
assert.deepEqual(enCustom, zhCustom, "中英文 README 自选下载目录清单应一致");
assert.deepEqual(new Set(zhDefault), manifestHosts, "README 默认模式清单与 manifest.host_permissions 必须一一对应");
assert.deepEqual(new Set(zhCustom), optionalHosts, "README 自选下载目录清单与 manifest.optional_host_permissions 必须一一对应");
assert.equal(manifestHosts.size, 8, "manifest.host_permissions 应为 8 条");
assert.equal(optionalHosts.size, 19, "manifest.optional_host_permissions 应为 19 条");

/* 权限收紧回归：不得再出现整域 *.qq.com；谷德视频 CDN 走 *.tc.qq.com；getinfo 走 vv.video.qq.com */
assert.ok(!manifestHosts.has("*.qq.com") && !optionalHosts.has("*.qq.com"), "整域 *.qq.com 过宽，应已收紧为 *.tc.qq.com");
assert.ok(optionalHosts.has("*.tc.qq.com"), "谷德腾讯视频 CDN 需要 *.tc.qq.com（可选权限）");
assert.ok(manifestHosts.has("vv.video.qq.com"), "谷德 getinfo 需要 vv.video.qq.com（必选）");

/* DNR 三条静态规则请求的域必须在必选 host_permissions 里：可选权限未授予时规则也要生效 */
for (const rule of manifest.declarative_net_request.rule_resources) {
  for (const r of JSON.parse(read(rule.path))) {
    const domain = String((r.condition && r.condition.urlFilter) || "").replace(/^\|\|/, "").toLowerCase();
    assert.ok(domain, `${rule.path} 缺少 urlFilter 域名`);
    const covered = [...manifestHosts].some((h) => h === domain || h.endsWith("." + domain) || h === "*." + domain);
    assert.ok(covered, `${rule.path} 的 ${domain} 必须在 host_permissions 里（放进可选权限会让规则未授权时失效）`);
  }
}

/* 设置页从 manifest 现读可选清单并在点击手势内申请；不要把图床清单写死成第二份 */
const settingJs = read("js/setting.js");
assert.ok(settingJs.includes("chrome.permissions.request"), "setting.js 缺少 chrome.permissions.request");
assert.ok(settingJs.includes("chrome.permissions.remove"), "setting.js 缺少恢复默认时的 chrome.permissions.remove");
assert.ok(settingJs.includes("optional_host_permissions"), "setting.js 应从 manifest.optional_host_permissions 取申请清单");
assert.ok(!/xhscdn\.com|qpic\.cn|archdaily\.com|toutiaoimg\.com/.test(settingJs), "setting.js 不应写死图床域名清单");

/* 文档里的计数声明 */
assert.ok(zh.includes(`\`host_permissions\` | ${manifest.host_permissions.length} 条`), "README 权限表的 host_permissions 条数应与 manifest 一致");
assert.ok(zh.includes(`\`optional_host_permissions\` | ${manifest.optional_host_permissions.length} 条`), "README 权限表的 optional_host_permissions 条数应与 manifest 一致");
assert.ok(en.includes(`\`host_permissions\` (${manifest.host_permissions.length} entries`), "README.en 的 host_permissions 条数应与 manifest 一致");
assert.ok(en.includes(`\`optional_host_permissions\` (${manifest.optional_host_permissions.length} entries`), "README.en 的 optional_host_permissions 条数应与 manifest 一致");
assert.ok(zh.includes(`${manifest.content_scripts.length} 个 content script`), "README 项目结构的 content script 数应与 manifest 一致");
assert.ok(en.includes("sixteen content scripts (eighteen sites)") && manifest.content_scripts.length === 16, "英文 README 的 content script 计数与 manifest 一致");

/* 站点数：README 站点表行数 == 设置页 site-count == 18 */
const zhLines = zh.split(/\r?\n/);
const tableTail = zhLines.slice(zhLines.findIndex((l) => l.startsWith("| 站点 | 域名 |")) + 2);
const tableRows = [];
for (const l of tableTail) {
  if (!l.startsWith("|")) break;
  tableRows.push(l);
}
const siteCount = tableRows.length;
assert.equal(siteCount, 18, "README 站点表应有 18 行");
assert.ok(zh.includes(`| \`content_scripts\` | ${siteCount} 个站`), "README 的站点数应与站点表行数一致");
const settingCount = /id="site-count">(\d+)</.exec(html);
assert.ok(settingCount, "setting.html 缺少 #site-count");
assert.equal(Number(settingCount[1]), siteCount, "设置页站点计数应与站点表一致");

/* 发版示例的版本号跟随 manifest.version */
assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
assert.ok(zh.includes(`-Bump ${manifest.version}\``), "README 的发版示例版本应等于 manifest.version");
assert.ok(en.includes(`-Bump ${manifest.version}\``), "README.en 的发版示例版本应等于 manifest.version");

/* 最低浏览器版本 */
assert.equal(manifest.minimum_chrome_version, "116", "manifest 应声明 minimum_chrome_version");
assert.ok(zh.includes(`\`minimum_chrome_version\` | \`${manifest.minimum_chrome_version}\``), "README 权限表应写明最低版本");
assert.ok(en.includes(`\`minimum_chrome_version\`: \`${manifest.minimum_chrome_version}\``), "README.en 权限表应写明最低版本");

console.log(`✓ 文档同步：${manifestHosts.size} 必选 + ${optionalHosts.size} 可选 host 权限 / ${siteCount} 站 / ${manifest.content_scripts.length} 个 content script / v${manifest.version} / Chrome ${manifest.minimum_chrome_version}+`);
