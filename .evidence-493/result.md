# PR 493 証跡（撮り直し）

- 対象 head: d7c718263603498abb44b821a085470298d94b4a（detached で checkout し rev-parse 一致）
- 比較元 origin/develop: a84d55eeb4b0cbf2ed269f5fb0b9291ad614a724
- Node v26.12.1 / pnpm 9.15.0（.mise.toml: node 26.12.1, pnpm 9。mise が無いため npm の node@26.12.1 を PATH に置いた）
- TURBO_FORCE=true（turbo の出力は Cached: 0）
- コードの修正・PR への push・コメント・マージはしていない

## 1. 検査

| 順 | コマンド | 終了コード | 件数・備考 |
|---|---|---|---|
| 1 | node script/ci.mjs install | 0 | |
| 2 | node script/ci.mjs naming | 0 | naming 1457 files / action pin 11 / pixelmatch 685 files |
| 3 | node script/ci.mjs build | 0 | turbo 7/7, cached 0 |
| 4 | pnpm lint | 0 | turbo 9/9, cached 0、警告 57 |
| 5 | node script/ci.mjs lint | 0 | pnpm check 警告 66 + oxlint 警告 2 |
| 6 | node script/ci.mjs typecheck | 0 | turbo 10/10, cached 0 |
| 7 | node script/ci.mjs test | 0 | 下記 |
| 8 | node script/ci.mjs coverage | 0 | 下記 |
| 9 | node script/ci.mjs oracle | 0 | p5-oracle-gate 9 passed |
| 10 | node script/ci.mjs browser | 1 | 環境: cdn.playwright.dev が通信許可外 (403) で Chromium を取得できない |
| 11 | node script/ci.mjs e2e | 1 | 環境: 10 の結果ブラウザが無く 67/67 が Executable doesn't exist |
| 12 | node script/ci.mjs plugin | 1 | 環境: 同じくブラウザが無い |
| 13 | node script/ci.mjs electron | 0 | compareIdentical / compareDefect を含む 7 項目 ok |
| 14 | node script/ci.mjs extension | 1 | 環境: 同じくブラウザが無い。1段目で停止し、後続3段は未実行 |

補足（指定外の追加実行）: e2e を、同梱の Chromium (/opt/pw-browsers/chromium) を指す一時 config で流すと **65 passed / 2 skipped、終了コード 0**。指定のコマンドの結果は上の 1 のまま。
hook: `--no-verify` は不使用。ただしこの環境には git hook が未導入で（.git/hooks は sample のみ、task と lefthook が無い）、commit-msg と pre-push は自動では動いていない。commit-msg の guard は手動で実行して通過。pre-push の ci:fast に当たる分は、install / naming / build / lint / test は上の表のとおり個別に実行し、pnpm check:ai-rules は別に実行して終了コード 0。

テストが書き換えた追跡ファイル（すべて git checkout で戻した）: docs/evidence/mcp-*.json 3件（test 以降）、docs/evidence/e2e-desktop-*.png・oauth-ui-setting-screen.png・performance-report.txt（追加の e2e）。

## 2. lint の警告数

### pnpm lint（lint:arrow + turbo run lint）

| パッケージ | 警告 | info |
|---|---|---|
| package/shared | 32 | 0 |
| app/mcp-server | 13 | 0 |
| app/desktop | 12 | 1 |
| package/mobile-capture, app/figma-plugin, app/chrome-extension | 0 | 0 |
| 合計 | 57 | 1 |

lint:arrow は PASS。

### node script/ci.mjs lint

| パッケージ | pnpm check (biome) | pnpm lint:oxlint |
|---|---|---|
| package/shared | 32 | 0 |
| app/mcp-server | 14 | 2 |
| app/desktop | 13（info 1） | 0 |
| パッケージ外 | 7 | 0 |
| 合計 | 66（info 1） | 2 |

パッケージ別は biome / oxlint の JSON 出力をパスで集計し、合計が本体の出力と一致。

## 3. threshold-real-pixels.test.ts

実行: app/desktop で pnpm exec vitest run src/service/threshold-real-pixels.test.ts --reporter=verbose

| 件 | head | develop の実装 |
|---|---|---|
| ライブ差分 0.02 | pass | **fail**（expected 100 to be 0） |
| ライブ差分 0.5 | pass | pass |
| 画面の差分表示 0.02 | pass | **fail**（expected 100 to be 0） |
| 画面の差分表示 0.5 | pass | pass |
| アニメーション比較 0.02 | pass | **fail**（expected 1 to be 0） |
| アニメーション比較 0.5 | pass | pass |
| 終了コード | 0（6 passed） | 1（3 failed, 3 passed） |

develop の実装: 別の作業ツリーで app/desktop/src の animation-comparison.ts・live-diff.ts・overlay-store.ts だけを origin/develop の版にした（テストは head のまま）。作業ツリーは片付け済み。

## 4. 画面

撮り方: vite.web.config.ts の web 版を一時の Playwright テスト（commit していない）で開き、window.electronAPI を偽物にした。画素比較と store は本物。ブラウザは同梱の Chromium、1440x1100・2倍。
絵: 640x400 の白地に灰色の四角（設計 128 / 実装 150）。2% と 50% で同じ2枚。しきい値は設定画面のスライダーで変更し、保存値も確認。
偽物の境界に由来する点: ライブオーバーレイのネイティブ表示は web に無いので、アプリが overlay.setMode に渡した差分画像を右下に出している。デザイン画像は overlay store の setOverlayImage で入れた。アニメーション比較の画面は tab store で開いた。

| 画像 | しきい値 | ライブ差分の一致率 | 画面の差分表示の一致率 | 判定 |
|---|---|---|---|---|
| live-2.png | 2% | 47.5% | 47.5% | Typed Diff Report: FAIL |
| live-50.png | 50% | 100% | 100% | Typed Diff Report: FAIL |

| 画像 | しきい値 | フレームの一致率 | 判定 |
|---|---|---|---|
| anim-2.png | 2% | 47.50% | 全体 FAIL / 0ms FAIL |
| anim-50.png | 50% | 100.00% | 全体 FAIL / 0ms FAIL |

注意: しきい値で変わるのは一致率と差分画像。**PASS/FAIL は 50% でも FAIL のまま**。画面の判定理由は「critical severity issue detected … color ΔE 7.710, critical threshold 2」で、色差の基準から出ている。

![live-2](live-2.png)
![live-50](live-50.png)
![anim-2](anim-2.png)
![anim-50](anim-50.png)

## ログ末尾

### install
```
+ eslint-plugin-import 2.32.0
+ oxlint 1.91.0
+ oxlint-plugin-eslint 1.91.0
+ oxlint-tsgolint 7.0.2005
+ turbo 2.9.14
+ typescript 5.9.3
 WARN  Failed to create bin at /home/user/designdiff/app/mcp-server/node_modules/.bin/figdiff-flutter-golden. ENOENT: no such file or directory, open '/home/user/designdiff/app/mcp-server/node_modules/@figdiff/mobile-capture/dist/bin/figdiff-flutter-golden.js'
Done in 3.1s
```

### naming
```
Naming check passed: 1457 tracked files.
Action pin check passed: 11 actions, 11 pins, no version conflicts.
pixelmatch usage check passed: 685 files scanned.
```

### build
```
@figdiff/desktop:build: dist/renderer/assets/main-DwPSwKlu.css                                       177.97 kB
@figdiff/desktop:build: dist/renderer/assets/electron-adapter-Csq5Zc4X.js                              6.97 kB
@figdiff/desktop:build: dist/renderer/assets/web-adapter-BUaynEpm.js                                  23.65 kB
@figdiff/desktop:build: dist/renderer/assets/main-BIXqZD5V.js                                      1,576.65 kB
@figdiff/desktop:build: ✓ built in 2.36s
 Tasks:    7 successful, 7 total
Cached:    0 cached, 7 total
  Time:    8.751s 
```

### pnpm lint
```
> pnpm run lint:arrow && turbo run lint
> figdiff@ lint:arrow /home/user/designdiff
lint:arrow: PASS (origin/develop...HEAD)
@figdiff/mobile-capture:lint: Checked 21 files in 92ms. No fixes applied.
@figdiff/shared:lint: Checked 107 files in 382ms. No fixes applied.
@figdiff/shared:lint: Found 32 warnings.
@figdiff/figma-plugin:lint: Checked 5 files in 65ms. No fixes applied.
@figdiff/chrome-extension:lint: Checked 20 files in 138ms. No fixes applied.
@figdiff/mcp-server:lint: Checked 133 files in 417ms. No fixes applied.
@figdiff/mcp-server:lint: Found 13 warnings.
@figdiff/desktop:lint: Checked 175 files in 449ms. No fixes applied.
@figdiff/desktop:lint: Found 12 warnings.
@figdiff/desktop:lint: Found 1 info.
 Tasks:    9 successful, 9 total
Cached:    0 cached, 9 total
```

### ci lint
```
Diagnostics not shown: 47.
Checked 807 files in 1003ms. No fixes applied.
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
Cached:    0 cached, 10 total
  Time:    8.428s 
> @figdiff/shared@0.1.0 typecheck:test /home/user/designdiff/package/shared
> tsc -p tsconfig.css-suggestion-test.json --noEmit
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
@figdiff/desktop:test:       Tests  894 passed (894)
@figdiff/desktop:test:  Test Files  22 passed (22)
@figdiff/desktop:test:       Tests  254 passed (254)
@figdiff/mcp-server:test:  Test Files  86 passed (86)
@figdiff/mcp-server:test:       Tests  991 passed (991)
ℹ tests 221
ℹ pass 220
ℹ fail 0
ℹ skipped 1
ℹ todo 0
ℹ tests 14
ℹ pass 14
ℹ fail 0
ℹ skipped 0
ℹ todo 0
MCP stdio round-trip OK in 493ms: initialize (figdiff 0.1.0) -> tools/list (18 tools, identical to in-process) -> list_projects (isError: false, projectCount: 0).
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
package/shared test:coverage: All files          |   88.13 |    80.42 |   90.15 |   90.28 |                   
app/figma-plugin test:coverage:  Test Files  2 passed (2)
app/figma-plugin test:coverage:       Tests  170 passed (170)
app/figma-plugin test:coverage: All files |   96.91 |    90.66 |   94.36 |     100 |                            
app/chrome-extension test:coverage:  Test Files  9 passed (9)
app/chrome-extension test:coverage:       Tests  192 passed (192)
app/chrome-extension test:coverage: All files          |   91.46 |    84.75 |   88.96 |   92.45 |                   
app/desktop test:coverage:  Test Files  71 passed (71)
app/desktop test:coverage:       Tests  894 passed (894)
app/desktop test:coverage: All files          |   90.38 |    84.22 |   92.24 |   92.18 |                   
app/desktop test:coverage:  Test Files  22 passed (22)
app/desktop test:coverage:       Tests  254 passed (254)
app/desktop test:coverage: All files          |   94.32 |    87.21 |   94.71 |   95.54 |                   
app/mcp-server test:coverage:  Test Files  79 passed (79)
app/mcp-server test:coverage:       Tests  948 passed (948)
app/mcp-server test:coverage: All files          |   89.39 |    82.49 |   92.58 |   90.42 |                   
```

### oracle
```
}
 RUN  v4.1.12 /home/user/designdiff/app/mcp-server
 Test Files  1 passed (1)
      Tests  9 passed (9)
   Start at  00:46:26
   Duration  147ms (transform 38ms, setup 28ms, import 25ms, tests 3ms, environment 0ms)
```

### browser
原因の行:
```
Error: Download failed: server returned code 403 body 'request blocked: no rule or allowlist entry allows host "cdn.playwright.dev"'. URL: https://cdn.playwright.dev/builds/cft/148.0.7778.96/linux64/chrome-linux64.zip
Error: Download failure, code=1
```

```
    at IncomingMessage.emit (node:events:526:24)
    at endReadableNT (node:internal/streams/readable:2147:12)
    at process.processTicksAndRejections (node:internal/process/task_queues:90:21)
Failed to install browsers
Error: Failed to download Chrome for Testing 148.0.7778.96 (playwright chromium v1223), caused by
Error: Download failure, code=1
    at ChildProcess.<anonymous> (/home/user/designdiff/node_modules/.pnpm/playwright-core@1.60.0/node_modules/playwright-core/lib/coreBundle.js:27967:32)
    at ChildProcess.emit (node:events:514:20)
    at ChildProcess._handle.onexit (node:internal/child_process:323:12)
undefined
/home/user/designdiff/app/desktop:
 ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL  Command failed with exit code 1: playwright install --with-deps chromium
```

### e2e
原因の行:
```
    Error: browserType.launch: Executable doesn't exist at /opt/pw-browsers/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell
  67 failed
```

```
    [chromium] › e2e/project-tree.spec.ts:287:1 › 一覧のカードはキーボードの Space で選べて、マウスで押した後はパンになる ──────────
    [chromium] › e2e/project-tree.spec.ts:311:1 › 長いタブが並んでも、＋のメニューは 800px の窓に収まる ───────────────────
    [chromium] › e2e/project-tree.spec.ts:340:3 › ライブオーバーレイは幅 800px の全幅を使い、左の欄を出さない ────────────────
    [chromium] › e2e/project-tree.spec.ts:340:3 › ライブオーバーレイは幅 1440px の全幅を使い、左の欄を出さない ───────────────
    [chromium] › e2e/setting-dialog.spec.ts:35:1 › 設定の窓はデザインと同じ幅で開き、閉じると元の画面に戻る ────────────────────
    [chromium] › e2e/setting-dialog.spec.ts:48:1 › 最小の窓 800x600 でも設定の全項目に届く ────────────────────────
    [chromium] › e2e/setting-dialog.spec.ts:60:1 › 自動再比較は切なら比較せず、入れると画像の変更だけで結果が出る ─────────────────
    [chromium] › e2e/setting-dialog.spec.ts:86:1 › 比較の画面の上で開いた設定でも、Space でスイッチを切り替えられる ─────────────
    [chromium] › e2e/setting-dialog.spec.ts:98:1 › 最後のタブを閉じると専用の案内が出て、ホームから開き直せる ───────────────────
/home/user/designdiff/app/desktop:
 ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL  @figdiff/desktop@1.0.0 e2e: `playwright test`
Exit status 1
```

### plugin
原因の行:
```
browserType.launch: Executable doesn't exist at /opt/pw-browsers/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell
```

```
╔════════════════════════════════════════════════════════════╗
║ Looks like Playwright was just installed or updated.       ║
║ Please run the following command to download new browsers: ║
║                                                            ║
║     npx playwright install                                 ║
║                                                            ║
║ <3 Playwright Team                                         ║
╚════════════════════════════════════════════════════════════╝
    at /home/user/designdiff/app/figma-plugin/e2e/real-iframe-host.mjs:116:28 {
  name: 'Error'
}
Node.js v26.12.1
```

### electron
```
Downloading Electron binary...
{"ok":true,"evidence":"/tmp/claude-0/s/550649986803/scratchpad/ci-evidence/electron-ipc-evidence","checks":["window","preload","project","token","image","compareIdentical","compareDefect"]}
```

### extension
原因の行:
```
browserType.launchPersistentContext: Executable doesn't exist at /opt/pw-browsers/chromium-1223/chrome-linux64/chrome
```

```
╔════════════════════════════════════════════════════════════╗
║ Looks like Playwright was just installed or updated.       ║
║ Please run the following command to download new browsers: ║
║                                                            ║
║     npx playwright install                                 ║
║                                                            ║
║ <3 Playwright Team                                         ║
╚════════════════════════════════════════════════════════════╝
    at async file:///home/user/designdiff/app/chrome-extension/script/real-chrome-e2e.mjs:110:17 {
  name: 'Error'
}
Node.js v26.12.1
```

### e2e（追加・同梱 Chromium）
```
  ✓  67 [chromium] › e2e/project-tree.spec.ts:340:3 › ライブオーバーレイは幅 1440px の全幅を使い、左の欄を出さない (729ms)
  2 skipped
  65 passed (1.0m)
```
