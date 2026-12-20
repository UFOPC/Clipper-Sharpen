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
  const run = spawnSync(process.execPath, [path.join(here, name)], { encoding: "utf8", env: process.env });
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
