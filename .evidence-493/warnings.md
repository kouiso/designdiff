# PR 493 変更ファイルの警告比較

- head: d7c718263 / develop: a84d55ee
- 対象: git diff --name-only a84d55ee d7c718263 の .ts（7件）。develop には threshold-real-pixels.test.ts が無いので develop は6件。
- 各 sha の作業ツリーで pnpm install と package/* の build の後、`biome check --max-diagnostics=500` と `oxlint` を対象ファイルに実行（どちらも終了コード 0、表示漏れ 0）。作業ツリーは片付け済み。

## ファイルごと・ルールごと

| ファイル（app/desktop/src/） | ツール / ルール | develop | head |
|---|---|---|---|
| service/animation-comparison.test.ts | — | 0 | 0 |
| service/animation-comparison.ts | — | 0 | 0 |
| service/live-diff.test.ts | — | 0 | 0 |
| service/live-diff.ts | — | 0 | 0 |
| service/threshold-real-pixels.test.ts | — | （ファイル無し） | 0 |
| store/overlay-store.test.ts | — | 0 | 0 |
| store/overlay-store.ts | biome lint/complexity/noExcessiveCognitiveComplexity | 1（値 30） | 1（値 30） |

| 合計 | develop | head |
|---|---|---|
| biome | 1 | 1 |
| oxlint | 0 | 0 |
