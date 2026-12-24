// Google ドメインリストが 5 箇所で同期しているか検証する。
//   1-2. manifest.json の content_scripts[0].matches と host_permissions
//   3-4. manifest.firefox.json の content_scripts[0].matches と host_permissions
//   5.   src/background/background.js の GOOGLE_DOMAINS 配列
//
// 片側欠落は無音の部分機能不全（DNR は動くが content script が注入されない／その逆）を生むため、
// bun --bun run build に組み込んで CI とローカルビルドで自動チェックする。

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(ROOT, 'manifest.json');
const BACKGROUND_PATH = path.join(ROOT, 'src/background/background.js');

function stripPattern(pattern) {
  // 解釈できないパターンは、差分として見えるようにそのまま返す
  // `*://www.google.com/search*` → `www.google.com`
  // `*://www.google.com/*`       → `www.google.com`
  const m = pattern.match(/^\*:\/\/([^/]+)\//);
  return m ? m[1] : pattern;
}

function extractFromManifest(name, manifestJson, key) {
  const arr = key === 'matches'
    ? manifestJson.content_scripts?.[0]?.matches
    : manifestJson.host_permissions;
  if (!Array.isArray(arr)) {
    throw new Error(`${name}: ${key} が配列ではありません`);
  }
  return arr.map(stripPattern);
}

function extractFromBackground(source) {
  // const GOOGLE_DOMAINS = [ ... ]; ブロックを抽出
  const m = source.match(/const\s+GOOGLE_DOMAINS\s*=\s*\[([\s\S]*?)\];/);
  if (!m) throw new Error('background.js: GOOGLE_DOMAINS 配列が見つかりません');
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

function diff(label, expected, actual) {
  const missing = expected.filter((d) => !actual.includes(d));
  const extra = actual.filter((d) => !expected.includes(d));
  const ok = missing.length === 0 && extra.length === 0;
  return { label, ok, missing, extra };
}

function main() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const background = fs.readFileSync(BACKGROUND_PATH, 'utf8');

  const matches = extractFromManifest('manifest.json', manifest, 'matches');
  const hostPerms = extractFromManifest('manifest.json', manifest, 'host_permissions');
  const bgDomains = extractFromBackground(background);

  // 真実の源は background.js の GOOGLE_DOMAINS とする（コードがコメントで「真実の源」を持つ慣習）
  const checks = [
    diff('manifest.content_scripts.matches', bgDomains, matches),
    diff('manifest.host_permissions', bgDomains, hostPerms),
  ];
  // Firefox 版 manifest も同じドメインを持つこと
  const firefox = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.firefox.json'), 'utf8'));
  checks.push(
    diff('manifest.firefox.content_scripts.matches', bgDomains, extractFromManifest('manifest.firefox.json', firefox, 'matches')),
    diff('manifest.firefox.host_permissions', bgDomains, extractFromManifest('manifest.firefox.json', firefox, 'host_permissions')),
  );

  const failed = checks.filter((c) => !c.ok);

  console.log('🔍 Google ドメインリスト同期チェック');
  console.log(`  真実の源 (background.js): ${bgDomains.length} ドメイン`);
  for (const c of checks) {
    const status = c.ok ? '✅' : '❌';
    console.log(`  ${status} ${c.label}: ${c.ok ? 'OK' : `差分あり (不足=${c.missing.length}, 余剰=${c.extra.length})`}`);
    if (c.missing.length) console.log(`     不足: ${c.missing.join(', ')}`);
    if (c.extra.length) console.log(`     余剰: ${c.extra.join(', ')}`);
  }

  if (failed.length) {
    console.error(`\n❌ 同期失敗: background.js の GOOGLE_DOMAINS と次を揃えてください: ${failed.map((c) => c.label).join(', ')}`);
    process.exit(1);
  }
  console.log('\n🎉 全 5 箇所のドメインリストが一致しています。');
}

main();
