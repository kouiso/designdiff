# 位置の残差を合否の判定に入れる

## 目的

`computeVerdict` が `alignment.regionResiduals` を読み、位置合わせ後にも残る位置差分が閾値を超えた領域を fail にする。これまでは残差を計測しても合否へ入れず、重い位置ずれが weighted structure / color の条件をすり抜ける余地があった。

## 背景と測定

`regionResiduals[].residual` は、全体位置合わせを適用した後の画素で、RGB 距離二乗が `DIFF_THRESHOLD_SQ = 625` を超えた画素の割合。0 から 1 の値で、1 に近いほど位置合わせで説明できない差分が大きい。

実測:

- `verification/fixture/pair-02-multi-section-lp` の correct: section residuals はすべて 0、verdict は pass。
- 同 fixture の multi-section-drift: section residuals は 0.547〜0.924、whole-frame residual は 0.712。
- Figma 正本と Gate1 実装画像を同寸で直接比べた pass 期待の correct 9件では whole-frame residual の最大 0.11938。
- 一様な 1px/2px drift は全体位置合わせで説明され residual は 0。2px drift は `GLOBAL_SHIFT_CRITICAL_THRESHOLD_PX = 2` の critical position issue で fail になる。

## 判定

閾値は `POSITION_RESIDUAL_FAIL_THRESHOLD = 0.15` とする。根拠は、pass 期待の実測正解画像で最大 0.11938 に対し、局所的な位置ずれでは 0.547 以上だったため。0.15 を超えた場合だけ fail にし、0.15 ちょうどは fail にしない。

判定に使う行:

1. `figmaNodeId` を持つ行。Figma ノードへ対応づいた広い採点単位で、残差は位置ずれの証拠になる。
2. そうした行が無いときだけ `scope: "root"` の行。ノード木が無い比較でも、画面全体で説明できない大きな残差を拾う。root の残差は whole-frame の採点と同じく contain-resize の比較対象外の余白を外して測る。
3. `diff-cluster-` 行は使わない。クラスタ bbox は差分画素から作られるため、残差が高いのは構造的で、位置ずれとラスタライズ差を区別できない。
4. `localAlignment` で救済済みの行、`rasterization_tolerance` が有効な比較で same-token / text-reflow / texture-resampling / edge-straddle / token-match 済み local displacement / 完全な cluster coverage を持つ行は除く。これらの残差は位置ずれではなく、既存の証明で説明済みのラスタライズ差または利用者が許容した局所ずれとして扱う。strict 比較では証明を合否へ効かせないので、残差ゲートにも残す。
5. residual の行を持たない node は、全面マスクや画面外で測っていない行として未説明に数えない。測っていない行を未説明に数えると、救済済みの差だけの比較でも root の残差を二重に復活させる。

残差ゲートは局所探索の許容を広げるものではない。既存の証明で説明できないまま、全体位置合わせ後に大きく残る差分を fail にする。critical issue は従来どおり先に fail へする。したがって pair-02 の大きな局所 drift のように critical な色差を伴う検体では、残差ゲートも verdict に効くが rationale は critical issue が先に出る。残差ゲート単体の rationale は shared の unit test で固定する。

## 1px/2px drift の期待

`verification/script/generate-fixtures.mjs` が作る `impl-drift-1px` / `impl-drift-2px` を `impl-correct` と同寸で比べると、どちらも一様な平行移動は全体位置合わせで説明され residual は 0。

- `impl-drift-1px`: pass。shift magnitude 1 は critical 未満で、残差も 0。
- `impl-drift-2px`: fail。residual は 0 でも shift magnitude 2 が critical position issue になる。

## 失敗の予想（プレモーテム）

1. 実写の AA/フォント差で 15% を超える領域が出る → クラスタ行を除外し、広いノード行だけを見る。pass 期待の Gate1 fixture 9件で最大 0.11938 であることを根拠にする。
2. ノード木が無い比較で差分クラスタ残差が fail を大量発生させる → クラスタ行を除外し、root fallback だけにする。
3. 小さい位置ずれを残差ゲートが拾えない → これは fallback。小さいずれは既存の structure/color/issue と localAlignment の責務に残し、残差ゲートは大きな未説明差分だけを担う。

## 非目標

- 残差計算そのものの変更（#437/#446 で実装済み）。
- ラスタライズ差の救済条件の変更。
- 既存の position critical threshold の緩和。
