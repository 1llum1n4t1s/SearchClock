# 主要コンポーネント

| コンポーネント | 責務と境界 |
| --- | --- |
| `manifest.json` | サービスワーカーとコンテンツスクリプトの登録、対応 Google ドメイン、`declarativeNetRequest`・`storage` 権限を定義する。名前・説明は `__MSG_*__` で `_locales` を参照し、`default_locale` は `en`。ローカライザと共有プリセットをコンテンツ本体より先に読み込む。 |
| `_locales/<locale>/messages.json` | 9言語の UI 文言（パネル、バッジのツールチップ、プリセット名、拡張の名前と説明）。全言語で同じキーを持つ。 |
| `src/shared/ui-localizer.js` | 表示言語を解決する `Localizer`（`t` / `ready` / `onChange` / `ensureFresh`）。Kagayoi.Support が正本で、全拡張へ同一バイトで逐語コピーする。`l10n.config.json` が配置先・対象 manifest・言語切替 UI なし（`languageSwitcher: false`）を宣言する。 |
| `src/shared/presets.js` | プリセット、既定設定、有効な qdr 値、表示ラベルの `_locales` キー（`labelKey` / `shortKey`）、`tbs` 解析を一元管理する。ブラウザでは共有グローバル、Bun テストでは条件付き `module.exports` として使う。 |
| `src/background/background.js` | `chrome.storage.sync` を正規化して読み、維持モード用 DNR 動的ルール、アイコンのバッジ・ツールチップ（多言語）とクリック動作、コンテンツスクリプトからの更新メッセージを管理する。 |
| `src/content/content.js` | Google 検索結果へ closed Shadow DOM の設定パネルを注入する。URLから表示状態を導出し、プリセット選択、維持モード切替、Google検索ツールとの後勝ち連携を処理する。 |
| `src/**/*.test.*` | 共有プリセットと `tbs` 解析、サービスワーカーの状態競合、コンテンツUIの再注入を回帰テストで検証する。 |
| `scripts/` | Google ドメイン定義の同期検査、SVGからの配布用アイコン生成、Chrome 起動用プロファイルのシード（`chrome-profile-seed.mjs`）、CWS 公開（`Publish-Cws.ps1` / `CwsPublisher.cs`）とその HTTP fixture テスト（`Test-PublishCws.ps1`）を持つ。 |
| `webstore/` | Chrome Web Store 掲載文と掲載画像の設定（`store-assets.json`・固定ページ `fixtures/`）、画像生成キット（`vitrina/`、正本は Kagayoi.Support の逐語コピー）を保持し、実拡張を撮影して9言語の掲載画像を生成する。製品ランタイムには含めない。 |
| `manifest.firefox.json` | Firefox 142 以降用定義。background を `scripts` 配列で起動し、Gecko ID と `data_collection_permissions: none` を持つ。`scripts/build-firefox.js` が `firefox-build/` を生成し、AMO 提出（`Publish-Amo.*`・`New-FirefoxArchive.ps1`）は [docs/agents/firefox-amo.md](../agents/firefox-amo.md) を正本とする。 |
| `zip.ps1` / `zip.sh` | `manifest.json`、`_locales/`、ランタイム用の `src/`、`icons/` だけを配布ZIPへ格納し、テストは除外する。 |
| `.github/workflows/publish.yml` | 版タグ `v<x.y.z>` の push を契機に検証・パッケージングし、Chrome Web Storeへ下書きとしてアップロードする（審査へは申請しない）。別 job の `publish-firefox` は Chrome 側の job が失敗しても走るため、独自にテストとドメイン同期検査を通してから AMO へ提出する。Actionsはcommit SHAで固定する。 |
| `.github/workflows/cws-submit.yml` | 手動実行。Dashboardで掲載画像を整えた後、同じcommitのアップロード成功を確認して審査へ申請する。 |

作業コマンド、パッケージングと検証手順は [AGENTS.md](../../AGENTS.md) を正本とする。アップロードworkflowではテスト・ドメイン同期検査・アイコン生成を通してからZIPを作り、ストア画像は生成しない。タグ `v<manifest.json の version>` とタグ名が一致しない場合は停止する。アップロードと申請を分ける条件は [docs/agents/cws-publishing.md](../agents/cws-publishing.md) を正本とする。
