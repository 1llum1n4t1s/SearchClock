# SearchClock 設計

## 目的と範囲

SearchClock は、Google Web 検索の `tbs` クエリパラメータへ期間条件 `qdr:VALUE` を設定する Manifest V3 の Chrome / Firefox 拡張機能である。検索結果ページ上の設定パネルから一回限りの絞り込み、または後続検索にも適用する維持モードを選べる。

検索への介入は対応する Google ドメインの `/search` に限定する。設定は `chrome.storage.sync` に保存し、Chrome の設定同期の対象になる。表示言語は Chrome の UI 言語に従う9言語（英語を既定とし、日本語・簡体字中国語・繁体字中国語・韓国語・スペイン語・フランス語・ドイツ語・ブラジルポルトガル語）で、言語の切替 UI は持たない。独自の外部送信処理・バックエンド・ポップアップは持たず、拡張機能アイコンのクリックでは Google トップページを新しいタブで開く。

## 主要コンポーネント

`manifest.json`（Chrome）と `manifest.firefox.json`（Firefox 142 以降）、共有スクリプト `src/shared/`（`ui-localizer.js`・`presets.js`）、サービスワーカー `src/background/background.js`（保存設定・DNR・バッジ）、コンテンツスクリプト `src/content/content.js`（パネル）、開発・公開用の `scripts/`・`webstore/`・workflow で構成する。`src/` は Chrome と Firefox で共有する。責務と境界の一覧は [docs/design/components.md](docs/design/components.md)。

## データフロー

維持モードは DNR が検索前に `tbs` へ qdr を付け、一回限りモードはパネルの遷移URLだけに付ける。Google 検索ツールで期間が変わると維持設定を解除する（後勝ち）。表示言語は共通ローカライザで解決する。詳細は [docs/design/data-flow.md](docs/design/data-flow.md)。

## 重要な不変条件

表示状態は現在URLの期間（qdr / cdr）を正本とし、維持中だけDNRルールを持ち、保存とDNR更新は直列化して有効なqdrだけを受理する。パネルは検索結果を動かさないサイド配置にする。全項目は [docs/design/invariants.md](docs/design/invariants.md)。

## 採用済み設計判断

DNRによる検索前変更、一回限りの既定化、URLとストレージの役割分離、ビルドなしの共有プリセット、closed Shadow DOM、サイド配置、共通ローカライザ、生成物とランタイムの分離を採用している。理由とトレードオフは [docs/design/design-decisions.md](docs/design/design-decisions.md)。
