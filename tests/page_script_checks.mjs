// index.html の中に書いたスクリプト（src の無い <script>）の書き方の検査。node だけで動きます。
//
//   node tests/page_script_checks.mjs
//
// *.js は CI の node --check で調べていますが、ページの中のスクリプトは、その対象になりません。
// ここで取り出して、JavaScript として読めるか（書き間違いがないか）だけを確かめます（動かしはしません）。
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
  .filter((match) => !/\bsrc\s*=/i.test(match[1]))
  .map((match) => match[2]);

if (scripts.length === 0) {
  throw new Error("index.html の中に、スクリプトが見つかりません");
}
scripts.forEach((code, i) => {
  // 読むだけで、動かさない（書き間違いがあれば SyntaxError になる）
  new vm.Script(code, { filename: `index.html の中のスクリプト（${i + 1} 個目）` });
});

console.log(`page script checks passed (${scripts.length})`);
