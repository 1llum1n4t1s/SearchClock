# パッケージング

```powershell
pwsh -NoProfile -File zip.ps1                      # Windows
./zip.sh                                            # macOS/Linux
```
`manifest.json`, `_locales/`, `src/`, `icons/` を `search-clock.zip` に含める。`src/**/*.test.*`, `node_modules`, `webstore/`, `docs/`, `scripts/` は含まない。
両スクリプトは依存関係の固定インストールとアイコン生成を行い、失敗時は終了する。テスト・ドメイン同期検査・ストア画像生成は行わないため、配布前に上記の必須検証を済ませる。
