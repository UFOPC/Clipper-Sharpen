/* 跑全部零依赖单测：node test/run-unit.mjs（或 npm test）。
 * 逐个起子进程，失败时打印该用例最后几行输出；全部通过退出码 0。
 * 浏览器用例不在这里：它们依赖不入库的页面快照，换机 / CI 跑不了全量。 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const files = fs.readdirSync(here).filter((name) => /^unit-.*\.mjs$/.test(name)).sort();
let failed = 0;

for (const name of files) {
  const started = Date.now();
  /* 固定 cwd 为仓库根：多数 unit-* 用 process.env.EXT_DIR || path.resolve(".") 找源码，
   * 从别处调用本脚本时子进程若继承调用者 cwd 会全部 ENOENT。
   * 相对路径形式的覆盖变量按「调用者 cwd」先解析成绝对路径，避免语义被 cwd 切换改写。 */
  const childEnv = { ...process.env };
  for (const key of ["EXT_DIR", "ABBS_SRC", "CLIP_SRC", "THEPAPER_SRC", "WECHAT_SRC"]) {
    const raw = childEnv[key];
    if (raw && !path.isAbsolute(raw)) childEnv[key] = path.resolve(raw);
  }
  const run = spawnSync(process.execPath, [path.join(here, name)], {
    encoding: "utf8",
    env: childEnv,
    cwd: path.resolve(here, ".."),
  });
  const ok = run.status === 0;
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${Date.now() - started}ms`);
  if (!ok) {
    for (const text of [run.stdout, run.stderr]) {
      if (text && text.trim()) console.log(text.trim().split(/\r?\n/).slice(-15).join("\n"));
    }
  }
}

console.log(`\n${files.length - failed}/${files.length} unit suites passed`);
process.exit(failed ? 1 : 0);
