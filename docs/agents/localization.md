# 多言語（UI文言）

- 表示文言は `_locales/<locale>/messages.json` に置き、9言語（`en` `ja` `zh_CN` `zh_TW` `ko` `es` `fr` `de` `pt_BR`）すべてへ同じキーを追加する。`default_locale` は `en`。コードの `Localizer.t` には英語の既定文言を渡す。
- `src/shared/ui-localizer.js` は Kagayoi.Support が正本の逐語コピーで、この拡張では編集しない。配置・対象は `l10n.config.json` が定める。更新が必要なら正本側で直して配り直す。
- ストア掲載文・画像の言語は `webstore/store-assets.json` の `locales` と同じ9言語に揃える。
