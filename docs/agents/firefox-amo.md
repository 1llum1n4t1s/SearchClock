# Firefox AMO 対応

`src/` は Chrome と共有し、`manifest.firefox.json` と background.js の `importScripts` ガードだけで両対応する。別ソースツリーや strip マーカーは持たない。

## manifest.firefox.json の不変条件

- `background` は `scripts` 配列のみ（Firefox MV3 は `service_worker` 非対応）。順序は `ui-localizer.js` → `presets.js` → `background.js`（Chrome の `importScripts` と同じ）。`service_worker` キーは書かない。
- `browser_specific_settings.gecko.strict_min_version` は **`142.0`**。`data_collection_permissions` が Firefox 142+ 導入のため、両者を 142 で揃える。
- `data_collection_permissions.required` は `["none"]`。設定値（期間・維持モード）をブラウザ内の storage に保存するだけで、外部送信・収集をしない。
- gecko id は本拡張専用の UUID `{8990b5d4-a28a-4012-89d7-f2d928f3a8b3}`（他拡張と共有しない）。
- `content_scripts.matches` / `host_permissions` は `manifest.json` と同一に保つ（Google ドメインの同期は `check-domains` が `manifest.json` と `background.js` を検証する。`manifest.firefox.json` も同じ内容に更新すること）。
- version は `manifest.json` と `package.json` に一致させる（CI がタグ名と照合）。

## Firefox での差

- Firefox では MV3 の host 権限が利用者の許可制のため、掲載文に許可の確認手順を書く。
- DNR（`declarativeNetRequest`）の動的ルールは Chrome と同じ定義を使う。

## 初回 AMO 登録

AMO slug: `searchclock`（2026-12-12 に API で初回登録済み、AMO ID 3162607）。

初回は https://addons.mozilla.org/developers/ の「Submit a New Add-on」から、検証済み Firefox XPI をアップロードして登録する。GUID は `{8990b5d4-a28a-4012-89d7-f2d928f3a8b3}` を維持し、categories は `search-tools`、license は MIT とする（`.amo-metadata.json`）。PowerShell publisher は登録済み GUID への新 version 提出専用で、未登録の 404 では停止する。初回完了後は CI の `publish-firefox` job が新 version の提出を担う。人手レビューの承認・公開は CI 成功と区別する。AMO 用の secrets は `AMO_JWT_ISSUER` / `AMO_JWT_SECRET`。

## 掲載情報の更新

掲載文の正本は `webstore/store-listing.firefox.{ja,en}.txt`。スクリーンショットは AMO Developer Hub から手動アップロードする（`webstore/images/<ロケール>/screenshot-NN.png`）。

```powershell
bun "$HOME/.agents/skills/vava/scripts/update-amo-listing.mjs" --slug 'searchclock' --listing 'ja=webstore/store-listing.firefox.ja.txt' --listing 'en-US=webstore/store-listing.firefox.en.txt' --privacy 'ja=docs/privacy-policy.md' --name 'ja=SearchClock' --name 'en-US=SearchClock' --homepage 'https://github.com/1llum1n4t1s/SearchClock' --support-url 'https://github.com/1llum1n4t1s/SearchClock/issues' --category 'search-tools'
```

## 検証

```powershell
New-Item -ItemType Directory -Force firefox-build; Copy-Item manifest.firefox.json firefox-build/manifest.json; Copy-Item -Recurse -Force _locales,icons,src firefox-build/
bun --bun run web-ext lint --source-dir=firefox-build
```

`firefox-build/` と `web-ext-artifacts/` は Git 管理しない生成物。`*.test.*` は配布物に含めない。
