# 検証キャンペーン 最終報告

- 対象: [PBI #156](https://github.com/kouiso/designdiff/issues/156)（2026-10-12 クローズ）
- 更新日: 2026-12-23（それまでの本文は 2026-09-24 時点の 368/390）
- 凍結製品SHA: `4e9145e5e051d4efe78a922723f7b3245005a05e`
- 証跡ブランチ: `codex/campaign-recovery-20260913-004811`（証跡は `develop` に入れていない）
- 統合台帳: `docs/evidence/campaign-ledger.json`

台帳は 390/390 記録が PASS で、検証スクリプトのエラーは0件。ただし macOS の X07 android 2記録は凍結SHAではないコミットで実行しており、「全記録が同一の凍結SHA」は満たしていない。また X07 android は6記録とも結合画像がページの全長に足りず、うち windows の2記録には検証ページが写っていない（§2）。受け入れるか取り直すかは持ち主の判断待ち（§5）。

## 1. 完了条件との照合

| 条件 | 状態 | 実測 |
| --- | --- | --- |
| 195記録 × 2巡 = 390記録すべて PASS | 台帳上は達成（代替経路を含む） | PASS 390 / NOT RUN 0 / FAIL 0。代替は §2。X07 android の6記録は、PASS でも長いページを正しく結合できた証拠にならない（§2） |
| 新規不具合 0 | 台帳上は達成 | 390記録すべて `newBugs: 0`。凍結後に、凍結SHAにもある不具合 #384 が見つかった（§2） |
| 全記録が同一凍結SHA | **未達（2記録）** | 台帳の `productSha` は390件とも `4e9145e…`。macOS の X07 android 2記録の実行コミットは `b063194…`（§2） |
| 独立 oracle | 達成 | source-pixels 172 / schema-contract 84 / dom-geometry 72 / host-observation 60 / dependency-graph 2（製品の自己評価は0） |
| 既知不具合3件の disposition 凍結前確定 | 達成 | §3 |

`node script/verify-campaign-evidence.mjs docs/evidence/campaign-ledger.json` の結果は `requiredRuns: 390, errors: 0`。この検査は台帳と証跡ファイルの整合だけを見る。実行コミットは証跡に `revision` がある時だけ照合され、`revision` があるのは72記録。残る318記録の `productSha` は取込時の宣言値になる。

| platform | round-1 | round-2 | 最後の記録（UTC） |
| --- | --- | --- | --- |
| linux-wsl | 64 PASS | 64 PASS | 2026-09-24 |
| macos | 66 PASS | 66 PASS | 2026-10-12 |
| windows | 64 PASS | 64 PASS | 2026-10-09 |
| repository | 1 PASS | 1 PASS | 2026-09-19 |

## 2. 2026-09-24 以降に埋めた22記録と注意点

| 記録（2巡分） | 取り方 | 取込 |
| --- | --- | --- |
| windows X05・X07 android（4件） | Android エミュレータ | PR #223 |
| macos X05 android（2件） | macOS VM 上の Android エミュレータ | PR #228 |
| windows C07・D05 desktop、X03・X04 figma-plugin（8件）、X08 round-2（4件） | GitHub Actions の windows-latest。driver への実行時の修正を含む | PR #372・#373 |
| macos X06 ios-device（2件） | iOS Simulator で代替 | コミット `9ce4408` |
| macos X07 android（2件） | GitHub Actions の macos-15-intel 上の Android エミュレータ | PR #380 |

### 代替経路と持ち主の判断

- 2026-09-24: シミュレータ・エミュレータの記録での代替を受入基準として認める、という判断が旧版の報告（`cf7e8d0`）の X06 ios-device の項に「ユーザー判断」として記載されている。元の発言へのリンクは無く、発言そのものは未確認。
- X06 ios-device は実機の iPhone では撮っていない。iOS Simulator の証跡のまま受理することが 2026-10-12 に確定した（[#156 のコメント](https://github.com/kouiso/designdiff/issues/156#issuecomment-6118347717)）。
- Android の記録は linux-wsl・windows・macos ともエミュレータで、物理端末の記録は無い。macOS の X07 android では、エミュレータの許可が 2026-10-10 付けで台帳の `environment` に書かれている（PR #380 も許可に触れている）。linux-wsl は 2026-09-19 に取った記録で、上の 2026-09-24 の判断より前になる。

### X07 android の6記録

X07 は長いページをスクロールしながら撮り、1枚に結合する検証。検証ページは 800px × 8区画 = 6400 CSS px。driver の合否条件は「2枚以上撮れた」「結合の高さが画面より大きい」だけなので、次の6記録はどれも PASS になっている。

| 記録 | 撮影枚数 | 結合の高さ / 画面の高さ | ページ全長（端末px） | rendered | reachedBottom | 近似でつないだ箇所 | 長いページの証拠になるか |
| --- | --- | --- | --- | --- | --- | --- | --- |
| linux-wsl round-1 | 10 | 12131 / 2400px | 約16800 | true | true | 3 | 下端までのスクロールは示す。結合は全長の約72%で正しくない |
| linux-wsl round-2 | 10 | 12106 / 2400px | 約16800 | true | true | 3 | 同上 |
| windows round-1 | 2 | 3121 / 3120px | 倍率が不明 | false | true | 1 | **ならない**。1px しか伸びていない |
| windows round-2 | 4 | 9524 / 3120px | 倍率が不明 | true | true | 1 | **ならない**。検証ページが写っていない |
| macos round-1 | 19 | 1907 / 640px | 6400 | false | true | 18 | **ならない**。全長の約30% |
| macos round-2 | 20（上限） | 733 / 640px | 6400 | false | false | 19 | **ならない**。全長の約11%で打ち切り |

値は `docs/evidence/ledger/<platform>/round-<1|2>/X07/android/stdio-android-verification-evidence.json` による。

- **全長の求め方。** 縞の間隔は最後の区画で 136 CSS px。round-2 の直撮り画像では linux-wsl が 357px（2.625倍）、macOS が 136px（等倍）だった。linux-wsl round-1 は画面の寸法が同じなので同じ倍率とみなした。
- **windows の2記録。** `docs/evidence/round<1|2>-windows/stdio-android-verification/figdiff-home/results/` の差分画像を見ると、round-1 は「Process system isn't responding」のダイアログが出た画面。round-2 は Chrome の起動画面、空の新しいタブ、「Chrome isn't responding」のダイアログの3画面をつないだもので、9524px はページの長さではない。
- **`reachedBottom` と `rendered` は成功の印にならない。** `reachedBottom` は直前の撮影とほぼ同じ画面が返ると true になり、応答なしの画面でも true になる。`rendered` は彩色画素の標本が200個を超えると true になり、windows round-2 のようにページ以外の色でも成り立つ。逆に macOS の 320×640 の画面は標本が全部で206個しかなく、縞の黒い部分を除くと200個に届かない（round-2 の直撮り画像で147個）。macOS の false は、ページが描画されなかったことを意味しない。
- **macOS の2記録は実行コミットも凍結SHAと違う。** 証跡元の [run 38203317778](https://github.com/kouiso/designdiff/actions/runs/38203317778) は `b063194257376c1fd6c68d189979ea1fa6ff87a1` を checkout していた。撮影と結合の `package/mobile-capture/src` は凍結SHAと同じ内容だが、`app/mcp-server/src` と `package/shared/src` には差がある。台帳の `productSha` と `buildDigest` は凍結SHAの値になっている。

### 凍結後に見つかった不具合 #384

スクロール結合で区画が縮む・欠ける不具合が、2026-10-17 に CI の独立した画素検査で見つかった。原因の `package/mobile-capture/src/stitch.ts` は、検出時のコードと凍結SHAで同じ内容なので、凍結SHAにもこの不具合がある。修正は `develop` の PR #414・#422、回帰試験は PR #425 で入った。凍結SHAの X07 の PASS は、結合画像の正しさまでは示さない。

## 3. 既知不具合3件の disposition

3件とも凍結SHA `4e9145e`（2026-09-19 04:42Z）以前に製品側で修正済み（`git log 4e9145e` で確認）:

| id | 修正コミット | 回帰テスト |
| --- | --- | --- |
| token-dialog-cancel-stuck | `bd6bbf4` fix(desktop): reset submitting and login state when token dialog closes | `0590376` |
| compare-store-shared-across-projects | `98bbc17` fix(desktop): clear project-scoped stores when the active project tab changes | `2b7b96e` |
| narrow-viewport-overflow | `271216d` fix(desktop): let header nav shrink and scroll at narrow widths | `5cda2a3` |

**凍結SHAでの実測**: windows / macos の D08/D09/D10 記録は 3件とも非再現（`cancelDisabled:false` / `compareAfterProjectSwitch.designPill:false` / `overflowPx:0`）。

**linux-wsl の異常は解消済み（2026-09-24 再取得）**: 旧 linux-wsl 記録は D08/D09/D10 が修正前挙動のまま再現しており、desktop buildDigest `5c738970…` が凍結SHA相当の決定論的ビルド `6d76943b…` と不一致 → 修正コミット前の stale dist で実行されていたと判断し、desktop 系 25記録×2巡を全て再取得した。

- 再取得手順: `git checkout --detach 4e9145e`（driver が記録する `revision` を凍結SHAに一致させるため必須。証跡ブランチ HEAD 上で走らせると `revision != sha` でアセンブラが取込拒否する）、`app/desktop/dist` は digest `6d76943b…` の凍結相当ビルドを維持したまま `script/run-campaign-round.mjs` で desktop 系 13 driver × 2巡を再実行（`docs/evidence/runs-linux-wsl-r{1,2}.desktop-rerun.json`）。13/13 driver 両巡成功。
- 結果: 新 linux-wsl 記録は D08 `cancelDisabled:false`、D09 `designPill:false`、D10 `overflowPx:0` で 3件とも非再現。desktop digest は `6d76943b…` に一致、証跡 `revision` は `4e9145e…`、`dirtyState` は docs/evidence 内のみ。旧記録の ephemeral artifact（timestamped project dir / uuid compare result）は新実行の同名相当物に置換された。

## 4. 統合時に行った台帳側の補正（証跡本体は無改変）

2026-09-24 までの記録。その後 `finishedAt` は、取り込み用に一時 `2026-12-31T23:59:59.000Z` へ延ばし（PR #371）、#161 の修正で統合台帳と同じ `2026-10-12T23:59:59.000Z` に戻した。

- `docs/evidence/campaign-rounds.json`: 両 round の `finishedAt` を統合時刻へ延長（子セッション実行が元の窓の外だったため）。2026-09-24 の linux-wsl 再取得に合わせ `2026-09-24T13:30:00.000Z` へ再延長。記録本体の `executedAt` は実測時刻のまま改変していない。
- windows / macos の round partial（`docs/evidence/ledger/{windows,macos}/round-{1,2}/records.json`）を現行ブランチの `assemble-campaign-ledger.mjs` で再生成。子セッションは凍結SHA時点の旧アセンブラを使っており、(a) driver が digest を書かない route の `buildDigest` が空、(b) macos round-2 の `roundExecutionId` が旧 plan の `round2-macos` になっていた。再生成で (a) は surface dist からの決定論的再計算（`script/build-digest.mjs`）で補完、(b) は `runs-macos-r2.manifest.json` の値を現行 plan と同じ `round2` に揃えた。artifact の sha256 は全件不変。
  - 補完 digest はこのマシン（linux）で再ビルドした凍結ツリーから算出。mcp `da4a551f…` / desktop `6d76943b…` / chrome-extension `dc70b5a8…` / figma-plugin `c8029310…` は macos・linux-wsl の実測値と一致。windows で driver が実測した digest（mcp `4ea11b2a…`, desktop `9505e974…`）は改行等の差で異なるため、windows 記録は実測値と補完値が混在する。

## 5. 凍結後のコミットと製品SHAの関係

凍結SHA `4e9145e` からこのブランチの `3fc8ed8` までの差分は次のとおり。

| 場所 | 変更 |
| --- | --- |
| `package/`、`app/*/src`、`package.json`・`app/*/package.json`、`pnpm-lock.yaml` | なし |
| `app/*/e2e`、`app/*/script` | 検証 driver の修正 |
| `script/`、`.github/`、`biome.json` | 台帳の組み立て・検査と CI |
| `docs/`、`handoff/`、`dogfood-gap-ledger.md` | 証跡と文書 |

このブランチに製品コードの変更は無いので、製品SHAは `4e9145e` のまま変わらない。`develop` には PR #202 で凍結時の製品コードが入り、その後も変更が続いている。この報告は `develop` の現在のコードを保証しない。

### 残る判断

X07 android の次の記録を、取り直すか、このまま受理するか。

| 記録 | 問題 |
| --- | --- |
| windows round-1・round-2 | 検証ページのスクロールと結合を示していない |
| macos round-1・round-2 | 結合が全長の約30%と約11%。実行コミットが凍結SHAと違う |
| linux-wsl round-1・round-2 | 下端まで届いたが、結合が全長の約72% |

1. 取り直す。凍結SHAを checkout し、`windows-legs.yml` と同じ形で driver だけを後のコミットから使う。ただし凍結SHAには結合の不具合 #384 があるので、取り直しても結合の高さが全長に届くとは限らない。結合の正しさまで求めるなら、修正の入った製品SHAで凍結し直すことになる。どちらの場合も、driver の合否条件に結合の高さとページ全長の比較を足さないと、同じ中身の無い PASS がまた出る。
2. 上の問題を認めて受理し、その判断を #164 に残す。

### issue #69 の結末

- 2026-09-21 にクローズ。名指しされた6コミットは `develop` の祖先ではないため、`develop` の履歴書き換えはしていない（[調査結果](https://github.com/kouiso/designdiff/issues/69#issuecomment-5755074186)）。
- 本文・コメント・タイトルの伏せ字化は 2026-09-26 に済んだ（#164 の 2026-09-27 のコメント）。伏せ字化の承認文は #69 と #164 では見つけられていない。
- `refs/pull/66/head` からの参照は残る。消すには持ち主が GitHub Support へ依頼する。依頼文の案は上の調査結果にある。

## 6. 証跡へのリンク

- platform・巡ごとの記録: `docs/evidence/ledger/<platform>/round-<1|2>/records.json`（統合し直すと台帳と同じ390記録になる）
- 実行の一覧: `docs/evidence/runs-*.manifest.json`、`docs/evidence/runs-*.attempts.json`。X06 ios-device と macOS の X07 android は manifest が無く、記録の `evidence` と `environment` から辿る
- 巡の期間: `docs/evidence/campaign-rounds.json`
- 既知不具合: `docs/evidence/known-defects.json`（結末は §3）
- レビュー記録: `docs/handoff/self-review-20260924.md`（2026-09-24 時点）
- 再実行の手順: `docs/handoff/campaign-remaining-platforms.md`

## 7. ローカル done-gate（2026-09-24 時点）

`pnpm install --frozen-lockfile && pnpm check:naming && pnpm lint && pnpm build && pnpm test` を当時のブランチ HEAD で実行し全て成功（node 25.9.0 / pnpm 9.15）。
