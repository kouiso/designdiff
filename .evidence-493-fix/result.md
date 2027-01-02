確かめた head: ff802c977291a80489f7a7cb3b2e8f30236bb215（claude/designdiff-493-fix）

# PR 493 直しの確認

- 受け取った 00b0fec の上に、試験の時間切れの直しを 1 commit 足した（ff802c9）。
- Node v26.12.1 / pnpm 9.15.0、TURBO_FORCE=true。
- PR の枝への push、本文・コメントの投稿はしていない。
- git hook はこの環境に未導入。hook を止める指定は使っていない。commit-msg の guard は手動で実行し通過。

## 足した直し（合否の判定は変えていない）

00b0fec のままだと `ci.mjs coverage` が終了コード 1。threshold-real-pixels の「複数の設計」4件が、網羅率の計測つきで 6〜7 秒かかり、既定の 5 秒で時間切れになった。この 4件の上限を 30 秒にした。

## 検査（ff802c9）

| コマンド | 終了コード |
|---|---|
| pnpm install --frozen-lockfile | 0 |
| pnpm build | 0 |
| pnpm lint | 0 |
| pnpm check | 0 |
| pnpm lint:oxlint | 0 |
| node script/ci.mjs typecheck | 0 |
| node script/ci.mjs test | 0 |
| node script/ci.mjs coverage | 0 |
| node script/ci.mjs oracle | 0 |
| node script/ci.mjs electron | 0 |
| node script/ci.mjs naming | 0 |
| pnpm check:ai-rules | 0 |
| Playwright e2e（同梱 Chromium を指す一時 config） | 0（65 passed / 2 skipped） |

流していない: ci.mjs の browser（Chromium の取得先が通信許可外）、plugin、extension、指定どおりの `ci.mjs e2e`。

## 変えた .ts の警告数（d7c718263 と ff802c9）

対象 11件（d7c718263 に無い新規の試験は head のみ）。

| ファイル | d7c718263 | ff802c9 |
|---|---|---|
| compare-design-runner.ts（複雑度） | 2 | 2 |
| image-compare-service.ts（複雑度） | 2 | 2 |
| その他 | 0 | 0 |
| 合計 biome / oxlint | 4 / 0 | 4 / 0 |

## 直しを外した時

製品コード 6ファイル（shared の animation-comparison.ts、desktop の animation-comparison.ts・image-compare.ts、mcp の compare-animation.ts・compare-design-runner.ts・image-compare-service.ts）だけを d7c718263 の版にした。overlay-store.ts は d7c718263 と同じ内容。shared の index.ts の export は残したので、shared の build は型エラー 1件で終了コード 2（JS は出力される）。終了後に戻し、git status が空なのを確認した。

落ちたのは 5件。

| 落ちた試験 | 期待 | 実際 |
|---|---|---|
| desktop 複数の設計: 100ms・しきい値 0.5 | ズレ 100ms | ズレ 0ms |
| desktop 複数の設計: 200ms・しきい値 0.5 | ズレ 200ms / FAIL | ズレ 100ms / PASS |
| mcp 実画素: 100ms・0.5 | ズレ 100ms / PASS | ズレ 0ms / PASS |
| mcp 実画素: 200ms・0.5 | ズレ 200ms / FAIL | ズレ 100ms / PASS |
| mcp compare-animation: passes compare options … | 引数 2つ | 引数 1つ |

### 200ms の遅れ・しきい値 0.5 は temporal.status PASS になるか

**なる。desktop も MCP も PASS**（ズレは 100ms と誤って測られ、許容 120ms 以内）。フレームは全部 PASS。直しがあれば ズレ 200ms / FAIL。

下は直しを外した状態の実測（一時の試験。遅れms / しきい値 / 結果）。

desktop
```
PROBE 100 0.1 {"temporal":"PASS","drift":100,"frames":["PASS","PASS","PASS","PASS"]}
PROBE 100 0.5 {"temporal":"PASS","drift":0,"frames":["PASS","PASS","PASS","PASS"]}
PROBE 200 0.1 {"temporal":"FAIL","drift":200,"frames":["PASS","PASS","PASS","PASS"]}
PROBE 200 0.5 {"temporal":"PASS","drift":100,"frames":["PASS","PASS","PASS","PASS"]}
```
MCP
```
PROBE 100 0.1 {"temporal":"PASS","drift":100,"frames":["PASS","PASS","PASS","PASS"]}
PROBE 100 0.5 {"temporal":"PASS","drift":0,"frames":["PASS","PASS","PASS","PASS"]}
PROBE 200 0.1 {"temporal":"FAIL","drift":200,"frames":["PASS","PASS","PASS","PASS"]}
PROBE 200 0.5 {"temporal":"PASS","drift":100,"frames":["PASS","PASS","PASS","PASS"]}
```

## 画面（ff802c9）

web 版 + 偽の electronAPI。画素比較と store は本物、同梱 Chromium。

| 画像 | しきい値 | 一致率 | 合否 | 時刻のズレ |
|---|---|---|---|---|
| live-2.png | 2% | ライブ差分 47.5% / 差分表示 47.5% | FAIL | 対象外 |
| live-50.png | 50% | 100% / 100% | FAIL | 対象外 |
| anim-2.png | 2% | 47.50% | 全体 FAIL / 0ms FAIL | 未計測（設計が1枚） |
| anim-50.png | 50% | 100.00% | 全体 FAIL / 0ms FAIL | 未計測（設計が1枚） |
| delay-50.png | 50% | 各フレーム 100% PASS | 全体 FAIL | 最大 200ms（許容 120ms） |

delay-50 の絵は白地 360x270 に 12x12 の箱、濃さ 100/140/180。

live と anim の4枚は ff802c9 で撮り直した。前回とバイト単位で同じため、commit の差分には出ない。

![live-2](live-2.png)
![live-50](live-50.png)
![anim-2](anim-2.png)
![anim-50](anim-50.png)
![delay-50](delay-50.png)

## ログ末尾

### build
```
 Tasks:    7 successful, 7 total
Cached:    0 cached, 7 total
```

### lint / check / oxlint
```
> pnpm run lint:arrow && turbo run lint
> figdiff@ lint:arrow /home/user/designdiff
lint:arrow: PASS (origin/develop...HEAD)
@figdiff/shared:lint: Found 32 warnings.
@figdiff/mcp-server:lint: Found 13 warnings.
@figdiff/desktop:lint: Found 12 warnings.
@figdiff/desktop:lint: Found 1 info.
 Tasks:    9 successful, 9 total
Checked 808 files in 986ms. No fixes applied.
Found 66 warnings.
Found 1 info.
> oxlint
app/mcp-server/src/service/diff-report-builder.ts:709:7: warning typescript(prefer-optional-chain): Prefer using an optional chain expression instead, as it's more concise and easier to read.
app/mcp-server/src/tool/compare-design.ts:190:5: warning typescript(prefer-optional-chain): Prefer using an optional chain expression instead, as it's more concise and easier to read.
```

### typecheck
```
 Tasks:    10 successful, 10 total
Cached:    0 cached, 10 total
```

### test
```
@figdiff/credential-store:test: stdout | src/figma-credentials.test.ts > figma-credentials (file backend) > PAT round-trip
@figdiff/credential-store:test:  Test Files  7 passed (7)
@figdiff/credential-store:test:       Tests  46 passed (46)
@figdiff/figma-plugin:test:  Test Files  2 passed (2)
@figdiff/figma-plugin:test:       Tests  170 passed (170)
@figdiff/chrome-extension:test:  Test Files  9 passed (9)
@figdiff/chrome-extension:test:       Tests  192 passed (192)
@figdiff/mobile-capture:test:  Test Files  11 passed (11)
@figdiff/mobile-capture:test:       Tests  137 passed (137)
@figdiff/shared:test:  Test Files  55 passed (55)
@figdiff/shared:test:       Tests  778 passed (778)
@figdiff/desktop:test:  Test Files  71 passed (71)
@figdiff/desktop:test:       Tests  898 passed (898)
@figdiff/desktop:test:  Test Files  22 passed (22)
@figdiff/desktop:test:       Tests  254 passed (254)
@figdiff/mcp-server:test:  Test Files  87 passed (87)
@figdiff/mcp-server:test:       Tests  995 passed (995)
ℹ tests 221
ℹ pass 220
ℹ fail 0
ℹ skipped 1
ℹ tests 14
ℹ pass 14
ℹ fail 0
ℹ skipped 0
MCP stdio round-trip OK in 547ms: initialize (figdiff 0.1.0) -> tools/list (18 tools, identical to in-process) -> list_projects (isError: false, projectCount: 0).
```

### coverage
```
package/credential-store test:coverage:  Test Files  7 passed (7)
package/credential-store test:coverage:       Tests  46 passed (46)
package/credential-store test:coverage: All files          |   96.85 |    98.27 |   97.14 |   97.27 |                   
package/mobile-capture test:coverage:  Test Files  11 passed (11)
package/mobile-capture test:coverage:       Tests  137 passed (137)
package/mobile-capture test:coverage: All files          |   97.84 |    96.37 |   97.29 |   97.92 |                   
package/shared test:coverage:  Test Files  55 passed (55)
package/shared test:coverage:       Tests  778 passed (778)
package/shared test:coverage: All files          |   88.13 |    80.43 |   90.15 |   90.29 |                   
app/figma-plugin test:coverage:  Test Files  2 passed (2)
app/figma-plugin test:coverage:       Tests  170 passed (170)
app/figma-plugin test:coverage: All files |   96.91 |    90.66 |   94.36 |     100 |                            
app/chrome-extension test:coverage:  Test Files  9 passed (9)
app/chrome-extension test:coverage:       Tests  192 passed (192)
app/chrome-extension test:coverage: All files          |   91.46 |    84.75 |   88.96 |   92.45 |                   
app/desktop test:coverage:  Test Files  71 passed (71)
app/desktop test:coverage:       Tests  898 passed (898)
app/desktop test:coverage: All files          |   90.34 |    84.23 |   92.25 |   92.14 |                   
app/desktop test:coverage:  Test Files  22 passed (22)
app/desktop test:coverage:       Tests  254 passed (254)
app/desktop test:coverage: All files          |   94.32 |    87.21 |   94.71 |   95.54 |                   
app/mcp-server test:coverage:  Test Files  80 passed (80)
app/mcp-server test:coverage:       Tests  952 passed (952)
app/mcp-server test:coverage: All files          |   89.38 |    82.45 |    92.6 |   90.41 |                   
```

### oracle
```
 RUN  v4.1.12 /home/user/designdiff/app/mcp-server
 Test Files  1 passed (1)
      Tests  9 passed (9)
   Start at  01:57:00
   Duration  155ms (transform 36ms, setup 30ms, import 24ms, tests 4ms, environment 0ms)
```

### electron
```
{"ok":true,"evidence":"/tmp/claude-0/s/550649986803/scratchpad/ci-evidence/electron-ipc-evidence","checks":["window","preload","project","token","image","compareIdentical","compareDefect"]}
```

### e2e
```
  ✓  67 [chromium] › e2e/project-tree.spec.ts:340:3 › ライブオーバーレイは幅 1440px の全幅を使い、左の欄を出さない (684ms)
  2 skipped
  65 passed (1.1m)
```

### 直しを外した時（desktop）
```
 × src/service/threshold-real-pixels.test.ts > しきい値の設定と実際の画素比較 > 複数の設計: 100 ms の遅れはしきい値 0.5 でも 'PASS' 579ms
   → expected +0 to be 100 // Object.is equality
 × src/service/threshold-real-pixels.test.ts > しきい値の設定と実際の画素比較 > 複数の設計: 200 ms の遅れはしきい値 0.5 でも 'FAIL' 579ms
   → expected 100 to be 200 // Object.is equality
 Test Files  1 failed (1)
      Tests  2 failed | 8 passed (10)
```

### 直しを外した時（mcp）
```
 × src/tool/compare-animation.test.ts > compare_animation MCP handler > passes compare options and falls back to UNCERTAIN when status is absent 9ms
   → expected "vi.fn()" to be called with arguments: [ { …(8) }, Anything ]
 × src/tool/compare-animation.real-pixels.test.ts > compare_animation の時刻の対応づけ (実画素) > 100 ms の遅れはしきい値 0.5 でも 'PASS' 961ms
   → expected { frames: [ …(4) ], …(5) } to match object { temporal: { status: 'PASS', …(1) } }
 × src/tool/compare-animation.real-pixels.test.ts > compare_animation の時刻の対応づけ (実画素) > 200 ms の遅れはしきい値 0.5 でも 'FAIL' 940ms
   → expected { frames: [ …(4) ], …(5) } to match object { temporal: { status: 'FAIL', …(1) } }
 Test Files  2 failed (2)
      Tests  3 failed | 12 passed (15)
```
