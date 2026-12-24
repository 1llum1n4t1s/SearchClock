# ビルドコマンド

```bash
bun run deps                # lock固定の依存復元（sharp, puppeteer。bun install 直接実行は使わない）
bun --bun run test                    # 共有関数、SW競合、コンテンツ再注入の回帰テスト
bun --bun run check-domains       # 両 manifest と background.js のドメインリスト同期検証（ズレで exit 1）
bun --bun run generate-icons      # icons/icon.svg → icons/icon-{16,48,128}.png（1つでも失敗で exit 1）
bun --bun run generate-screenshots # webstore/store-assets.json → webstore/images/<locale>/screenshot-NN.png + tile-*.png（vitrina。Windows は release=実拡張で 9 言語、それ以外は smoke。失敗時 exit 1）
bun --bun run lint:firefox        # firefox-build/ を作り web-ext lint（エラー0が条件）
bun --bun run build               # check-domains → generate-icons → generate-screenshots を順次実行
```

単一テスト実行: `bun test --test-name-pattern '<pattern>' src/shared/presets.test.js`

ストア画像（`generate-screenshots`。`build` に含む）は、vitrina が puppeteer 既定の Chrome for Testing を使い、キャッシュに無ければインストール済みの Chrome へ自動で切り替える（ブラウザ本体はダウンロードしない）。拡張自身のテスト（`src/content/content.test.mjs`）はインストール済みの Chrome（`channel: 'chrome'`）だけを探すため、それが無い環境では `PUPPETEER_EXECUTABLE_PATH` に使うブラウザ（Chrome for Testing や Edge の `msedge.exe`）の絶対パスを設定して `bun --bun run test` を実行する。この指定は vitrina でも最優先になる。

Linter は未導入。Chrome で `chrome://extensions` → 「パッケージ化されていない拡張機能を読み込む」で動作確認する。
