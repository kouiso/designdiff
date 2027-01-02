確かめた head: 8f50a8bc152cde37fb44e7cd2ecd0992f6cd7f0f（claude/designdiff-493-fix）

# PR 493 直しの確認

- 受け取った 150474c19 の上に、整形と lint の直しを 1 commit 足した（8f50a8b）。
- Node v26.12.1 / pnpm 9.15.0、TURBO_FORCE=true。
- PR の枝への push、本文・コメントの投稿はしていない。
- この環境には git hook が未導入（.git/hooks は sample のみ）。hook を止める指定は使っていない。commit-msg の guard は手動で実行し通過。

## 足した直し（8f50a8b、合否の判定は変えていない）

| 指摘 | 直し |
|---|---|
| biome format 3件（error） | 整形 |
| lint:arrow: 足した MCP の関数は const の矢印関数 | compare-animation.real-pixels.test.ts の frame |
| oxlint no-void | overlay-store.ts の `void runPixelDiff()` を `.catch(() => undefined)` に |
| oxlint no-empty-function | overlay-store.test.ts の初期値を `() => undefined` に |
| desktop の試験 2件が失敗（引数に onAlignmentMatchRate が増えた） | animation-comparison.test.ts の期待値に `expect.any(Function)` を足した |
| as unknown as | overlay-store.test.ts から外し、DesktopCompareResult の全項目を書いた |

直す前（150474c19）の終了コード: pnpm lint 1 / pnpm check 1 / oxlint 1 / test 1 / coverage 1。

## 検査（8f50a8b と同じ内容で実行）

| コマンド | 終了コード |
|---|---|
| pnpm install --frozen-lockfile | 0 |
| pnpm build | 0 |
| pnpm lint | 0 |
| pnpm check | 0 |
| pnpm lint:oxlint | 0 |
| node script/ci.mjs typecheck | 0 |
| node script/ci.mjs test | 0 |
| node script/ci.mjs coverage（pnpm -r run test:coverage。root に test:coverage は無い） | 0 |
| node script/ci.mjs oracle | 0 |
| node script/ci.mjs electron | 0 |
| node script/ci.mjs naming | 0 |
| pnpm check:ai-rules | 0 |
| Playwright e2e（同梱 Chromium を指す一時 config） | 0（65 passed / 2 skipped） |

流していない: ci.mjs の browser（前回と同じく Chromium の取得先が通信許可外）、plugin、extension（拡張機能と plugin はこの変更の対象外）。指定どおりの `ci.mjs e2e` も流していない。
テストが書き換えた docs/evidence は git checkout で戻した。

## 変えた .ts の警告数（d7c718263 と 8f50a8b）

対象は git diff --name-only d7c718263 8f50a8b の .ts（13件。d7c718263 に無い新規の試験は head のみ）。

| ファイル | ルール | d7c718263 | 8f50a8b |
|---|---|---|---|
| app/desktop/src/store/overlay-store.ts | biome noExcessiveCognitiveComplexity | 1 | 1 |
| app/mcp-server/src/service/compare-design-runner.ts | biome noExcessiveCognitiveComplexity | 2 | 2 |
| app/mcp-server/src/service/image-compare-service.ts | biome noExcessiveCognitiveComplexity | 2 | 2 |
| その他 | — | 0 | 0 |
| 合計 biome / oxlint | | 5 / 0 | 5 / 0 |

## 直しを外した時

製品コード 7ファイルだけを d7c718263 の版にし（試験と shared の index.ts は 8f50a8b のまま）、4つの試験ファイルを実行。終了後に戻し、git status が空なのを確認した。

- index.ts の export が残るので shared の build は型エラー 1件で終了コード 2（JS は出力される）。desktop の試験は shared の dist、mcp の試験は src を読む。

| 落ちた試験 | 期待 | 実際 |
|---|---|---|
| threshold-real-pixels: 複数の設計 100ms 遅れ・しきい値 0.5 | ズレ 100ms / PASS | ズレ 0ms / FAIL |
| threshold-real-pixels: 複数の設計 200ms 遅れ・しきい値 0.5 | ズレ 200ms / FAIL | ズレ 100ms / FAIL |
| overlay-store: 新しいしきい値で一致率を計り直す | 90 | 10 |
| overlay-store: 計算中に変わった分は最後の値で計り直す | 呼び出し 1回 | 0回 |
| overlay-store: changes the match rate when the threshold setting changes（既存） | — | 5000ms で時間切れ。**直前の失敗の巻き添え**（未消費の mockImplementationOnce が漏れた見込み）で、単独で流すと通る。直しの証拠には数えない |
| compare-animation.real-pixels: 100ms 遅れ・0.5 | ズレ 100ms / PASS | ズレ 0ms / FAIL |
| compare-animation.real-pixels: 200ms 遅れ・0.5 | ズレ 200ms / FAIL | ズレ 100ms / FAIL |
| compare-animation: passes compare options … | 引数 2つ | 引数 1つ |

直しが無いと落ちると言えるのは、表の時間切れを除いた **7件**。

**「200ms の遅れがしきい値 0.5 で PASS」は、この試験の絵では desktop でも MCP でも再現しなかった**（別の絵で起きないことまでは確かめていない）。200ms の遅れは 100ms と測られ（許容 120ms 以内）、全体は FAIL。FAIL の理由は MCP の rationale で「見た目が設計と違うフレームがある。」、フレームは desktop・MCP とも PASS,PASS,FAIL,FAIL。時刻の判定だけなら通ってしまう値。100ms の遅れは 0ms と測られる。両方の値は一時の試験（commit していない）で出した。

## 画面

前回と同じ手順（web 版 + 偽の electronAPI、画素比較と store は本物、同梱 Chromium）。

| 画像 | しきい値 | 一致率 | 合否 | 時刻のズレ |
|---|---|---|---|---|
| live-2.png | 2% | ライブ差分 47.5% / 差分表示 47.5% | FAIL | 対象外 |
| live-50.png | 50% | 100% / 100% | FAIL | 対象外 |
| anim-2.png | 2% | 47.50% | 全体 FAIL / 0ms FAIL | 未計測（設計が1枚） |
| anim-50.png | 50% | 100.00% | 全体 FAIL / 0ms FAIL | 未計測（設計が1枚） |
| delay-50.png（追加） | 50% | 各フレーム 100% PASS | 全体 FAIL | 最大 200ms（許容 120ms） |

### 差分表示を開いたまま 2% → 50%: **撮れない**

画面の操作では到達できない。「設定」を押すと app.tsx がライブオーバーレイを閉じる（closeSite）。実行後の状態は isOpen=false、一致率 null。しきい値を変える入口は設定画面だけ。
つまり「差分表示中のしきい値変更で計り直す」直しは store の試験では効くが、今の画面からは起きない場面への備え。この閉じる動きは d7c718263 にもある。

![change-before](change-before.png)
![change-after](change-after.png)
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
@figdiff/desktop:lint: Found 12 warnings.
@figdiff/desktop:lint: Found 1 info.
@figdiff/mcp-server:lint: Found 13 warnings.
 Tasks:    9 successful, 9 total
Checked 808 files in 1007ms. No fixes applied.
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
@figdiff/desktop:test:       Tests  900 passed (900)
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
MCP stdio round-trip OK in 528ms: initialize (figdiff 0.1.0) -> tools/list (18 tools, identical to in-process) -> list_projects (isError: false, projectCount: 0).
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
app/desktop test:coverage:       Tests  900 passed (900)
app/desktop test:coverage: All files          |   90.34 |    84.29 |   92.17 |   92.15 |                   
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
   Start at  01:27:25
   Duration  143ms (transform 37ms, setup 29ms, import 21ms, tests 4ms, environment 0ms)
```

### electron
```
{"ok":true,"evidence":"/tmp/claude-0/s/550649986803/scratchpad/ci-evidence/electron-ipc-evidence","checks":["window","preload","project","token","image","compareIdentical","compareDefect"]}
```

### e2e
```
  ✓  67 [chromium] › e2e/project-tree.spec.ts:340:3 › ライブオーバーレイは幅 1440px の全幅を使い、左の欄を出さない (698ms)
  2 skipped
  65 passed (1.0m)
```

### 直しを外した時（desktop）
```
 × src/service/threshold-real-pixels.test.ts > しきい値の設定と実際の画素比較 > 複数の設計: 100 ms の遅れはしきい値 0.5 でも 'PASS' 16ms
   → expected +0 to be 100 // Object.is equality
 × src/service/threshold-real-pixels.test.ts > しきい値の設定と実際の画素比較 > 複数の設計: 200 ms の遅れはしきい値 0.5 でも 'FAIL' 9ms
   → expected 100 to be 200 // Object.is equality
 × src/store/overlay-store.test.ts > useOverlayStore > 差分表示中のしきい値変更 > 新しいしきい値で一致率を計り直す 1005ms
   → expected 10 to be 90 // Object.is equality
 × src/store/overlay-store.test.ts > useOverlayStore > 差分表示中のしきい値変更 > 計算中に変わった分は最後の値で計り直す 1001ms
   → expected "vi.fn()" to be called 1 times, but got 0 times
 × src/store/overlay-store.test.ts > useOverlayStore > runPixelDiff > changes the match rate when the threshold setting changes 5004ms
   → Test timed out in 5000ms.
 Test Files  2 failed (2)
      Tests  5 failed | 59 passed (64)
PROBE 100 0.1 PASS 100 PASS,PASS,PASS,PASS
PROBE 100 0.5 FAIL 0 PASS,PASS,FAIL,FAIL
PROBE 200 0.1 FAIL 200 PASS,PASS,PASS,PASS
PROBE 200 0.5 FAIL 100 PASS,PASS,FAIL,FAIL
```

### 直しを外した時（mcp）
```
 × src/tool/compare-animation.test.ts > compare_animation MCP handler > passes compare options and falls back to UNCERTAIN when status is absent 8ms
   → expected "vi.fn()" to be called with arguments: [ { …(8) }, Anything ]
 × src/tool/compare-animation.real-pixels.test.ts > compare_animation の時刻の対応づけ (実画素) > 100 ms の遅れはしきい値 0.5 でも 'PASS' 240ms
   → expected { frames: [ …(4) ], …(5) } to match object { temporal: { status: 'PASS', …(1) } }
 × src/tool/compare-animation.real-pixels.test.ts > compare_animation の時刻の対応づけ (実画素) > 200 ms の遅れはしきい値 0.5 でも 'FAIL' 226ms
   → expected { frames: [ …(4) ], …(5) } to match object { temporal: { status: 'FAIL', …(1) } }
-     "maxAbsDriftMs": 100,
-     "status": "PASS",
+     "maxAbsDriftMs": 0,
+     "status": "FAIL",
     96|         temporal: { status, maxAbsDriftMs: delayMs },
-     "maxAbsDriftMs": 200,
+     "maxAbsDriftMs": 100,
      "status": "FAIL",
     96|         temporal: { status, maxAbsDriftMs: delayMs },
 Test Files  2 failed (2)
      Tests  3 failed | 12 passed (15)
```

### 直しを外した時の全体判定（MCP、一時の試験。遅れms / しきい値 / 結果）
```
PROBE 100 0.1 {"status":"PASS","drift":100,"rationale":"全フレームの見た目が一致し、時刻のズレも最大 100ms に収まっとる。","frames":["PASS","PASS","PASS","PASS"]}
PROBE 100 0.5 {"status":"FAIL","drift":0,"rationale":"見た目が設計と違うフレームがある。","frames":["PASS","PASS","FAIL","FAIL"]}
PROBE 200 0.1 {"status":"FAIL","drift":200,"rationale":"時刻のズレが最大 200ms で、許容 120ms を超えとる。","frames":["PASS","PASS","PASS","PASS"]}
PROBE 200 0.5 {"status":"FAIL","drift":100,"rationale":"見た目が設計と違うフレームがある。","frames":["PASS","PASS","FAIL","FAIL"]}
```
