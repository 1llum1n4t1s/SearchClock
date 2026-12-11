// Firefox 用ソースディレクトリ firefox-build/ を作る。
// manifest.firefox.json を manifest.json として配置し、_locales / icons / src を同梱する（*.test.* は除く）。
// 使い方: bun scripts/build-firefox.js [出力ディレクトリ]
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(ROOT, 'firefox-build'));
if (out === ROOT || ROOT.startsWith(out + path.sep)) throw new Error(`出力先が不正です: ${out}`);

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'manifest.firefox.json'), path.join(out, 'manifest.json'));

const skip = (name) => /\.DS_Store$|\.swp$|~$|\.test\.(js|mjs)$/.test(name);
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip(entry.name)) continue;
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else if (entry.isFile()) fs.copyFileSync(src, dst);
    else throw new Error(`通常ファイルではありません: ${src}`);
  }
}
for (const dir of ['_locales', 'icons', 'src']) copyDir(path.join(ROOT, dir), path.join(out, dir));

const m = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
for (const file of [...(m.background?.scripts ?? []), ...Object.values(m.icons ?? {})]) {
  if (!fs.existsSync(path.join(out, file))) throw new Error(`manifest が参照するファイルがありません: ${file}`);
}
console.log(`firefox-build 構築完了: ${out} (version ${m.version})`);
