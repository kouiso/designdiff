# 検証キャンペーン 再実行の手順（windows / macos / android / ios）

対象: [PBI #156](https://github.com/kouiso/designdiff/issues/156)。未実行の記録は無い（390/390 PASS、2026-12-23 確認）。結果と残る判断は `campaign-final-report.md` にある。この文書は記録を取り直す時に使う。

## 凍結状態

- 凍結製品SHA: `4e9145e5e051d4efe78a922723f7b3245005a05e`（製品修正3件＋M12分離修正込み）
- 証跡ブランチ: `codex/campaign-recovery-20260913-004811`

## 各マシンでの手順

前提: リポジトリを同期し、凍結SHAでdetached checkoutする。証跡の dirtyState 判定で disqualify されないよう、実行中はコードを一切編集しない（docs/evidence 配下の変化のみ許容）。

```bash
git fetch origin
git checkout --detach 4e9145e5e051d4efe78a922723f7b3245005a05e
pnpm install --frozen-lockfile && pnpm build
```

### Windows機（platform: windows）

```bash
rm -rf docs/evidence/round1-windows docs/evidence/round2-windows   # append-only log残留を除去
node script/run-campaign-round.mjs --manifest docs/evidence/runs-windows-r1.json
node script/run-campaign-round.mjs --manifest docs/evidence/runs-windows-r2.json
```

### macmini（platform: macos）

D07（実保存ダイアログ）は AX 権限が必要。システム設定で実行端末（Terminal/iTerm）へアクセシビリティ許可を付与してから実行。

```bash
rm -rf docs/evidence/round1-macos docs/evidence/round2-macos
node script/run-campaign-round.mjs --manifest docs/evidence/runs-macos-r1.json
node script/run-campaign-round.mjs --manifest docs/evidence/runs-macos-r2.json
```

X06 ios-simulator は同じ plan に含まれる。X06 ios-device の driver は実 iPhone の接続が前提。台帳の記録は iOS Simulator での代替（2026-10-12 に受理）。

### Android（X05/X07 を含む各platform run）

`adb devices` で端末が見える状態で実行する。台帳の記録はエミュレータで取ったもの（2026-10-10 に許可）。CI で取る時も製品は凍結SHAを checkout する。

## 実行後の台帳取り込み（どのマシンでも可）

```bash
# 例: windows round-1
node script/assemble-campaign-ledger.mjs \
  --sha 4e9145e5e051d4efe78a922723f7b3245005a05e \
  --round 1 --platform windows \
  --runs docs/evidence/runs-windows-r1.manifest.json \
  --known-defects docs/evidence/known-defects.json \
  --out docs/evidence

# 統合の前に docs/evidence/campaign-rounds.json の該当 round の finishedAt を、
# 最後の executedAt 以降へ延ばす（窓の外の記録は verify で落ちる）。executedAt は変えない。

# 全platform揃ったら統合（--out はファイル名のみ。--merge のdir直下に置かれる）
node script/assemble-campaign-ledger.mjs \
  --merge docs/evidence --sha 4e9145e5e051d4efe78a922723f7b3245005a05e \
  --rounds docs/evidence/campaign-rounds.json \
  --out campaign-ledger.json

node script/verify-campaign-evidence.mjs docs/evidence/campaign-ledger.json
```

注意:
- assemble は `records.json` を丸ごと書き直す。manifest に無い記録（X06 ios-device、macOS の X07 android など）は消えるので、取り直した記録以外が残っているか統合前に確かめる。
- X07 android は PASS でも結合の高さと差分画像を見て、検証ページが下端まで写っているか確かめる（理由は `campaign-final-report.md` §2）。
- `--known-defects` は必須。既知不具合3件を観測した記録を uncatalogued で捨てないため。
- driver が build digest を書かない経路は surface の dist/identity から決定論的に再計算される（凍結buildと同一なら一致）。
- roundExecutionId は plan 内で round1/round2 固定済み。verifier は case 単位で round2 > round1 の実行順序を検査する。

## ハーネス側で判明した既知の注意点

- 一部native driverの ipc/http ログは append-only で、再実行前に証跡dirを消さないと記録が肥大する。
- `real-iframe-host` の waitForRequest に既知の race あり（約5割で flake。再試行で通る）。
- native 系 driver の evidenceFile は `manifest.json`、native-unmeasured-score は `after-native.json` を指すこと。
