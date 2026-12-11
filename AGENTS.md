# AGENTS.md

SearchClock — Google検索の期間指定を固定化する Chrome / Firefox 拡張機能（Manifest V3）。利用者向けの説明は [README.md](README.md)。

## 作業の参照先

- コマンド一覧・ストア画像・テスト用ブラウザ指定は [docs/agents/build-commands.md](docs/agents/build-commands.md) を読む。
- 配布ZIPを作る前に [docs/agents/packaging.md](docs/agents/packaging.md) を読む。
- リリース・CWS 公開 workflow を変える前に [docs/agents/cws-publishing.md](docs/agents/cws-publishing.md) を読む（リリースは `/vava`）。
- manifest・AMO・Firefox 掲載情報を扱う前に [docs/agents/firefox-amo.md](docs/agents/firefox-amo.md) を読む。
- UI文言を変える前に [docs/agents/localization.md](docs/agents/localization.md) を読む。
- 依存を更新する前に [docs/agents/dependency-audit.md](docs/agents/dependency-audit.md) を読む。

## 必須検証

コード、依存、生成設定を変更した後は、次をすべて実行する。

```bash
bun run deps                # lock固定の依存復元。bun install を直接使わない
bun --bun run test
bun --bun run build         # check-domains → generate-icons → generate-screenshots
git diff --check
```

- **Chrome を起動するスクリプトはシード必須**: 起動前に user-data-dir の `Local State` へ空パスワード確認を無効にする値を書く（Windows アカウントのロックを防ぐため）。`scripts/chrome-profile-seed.mjs` の `createSeededProfile()` / `seedChromeProfile()` を使い、userDataDir 未指定の起動を作らない。

## 設計と共有定義

- 責務・データフロー・不変条件の正本は [DESIGN.md](DESIGN.md)。責務や境界を変えたら同じ変更で更新する。
- プリセット・qdr値・既定設定・ラベルキーは `src/shared/presets.js` だけで定義し、読み込み順 `ui-localizer.js` → `presets.js` → 本体を保つ。`src/` は Chrome / Firefox 共有。
- version とドメイン定義は `manifest.json`・`manifest.firefox.json`・`package.json` で一致させる。

## 制約事項

- `declarativeNetRequest` のリダイレクトには `host_permissions` が必要。
- 対応 Google ドメインの追加・削除は `manifest.json` の `content_scripts.matches` / `host_permissions`、`manifest.firefox.json`、`src/background/background.js` の `GOOGLE_DOMAINS` を同時に更新し、`bun --bun run check-domains` で検証する。
- フォントは system font のみ。外部フォントや `web_accessible_resources` でのフォント公開を足さない。
