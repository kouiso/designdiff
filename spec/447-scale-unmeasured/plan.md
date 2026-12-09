# 倍率検出を疎な画面で unmeasured にする計画

1. issue の 4 件を再現する落ちる試験を先に足す。
2. 粗い探索の後で整数移動へ当たりを付け、その周りを 0.25px 刻みで探し直す。
3. 輪郭の位置が 36 個未満の軸は推定せず `unmeasured` にする。
4. 密な画面の既存試験と issue の 4 件が通ることを確かめる。
5. `SCALE_SPARSE_SCENE_TOLERANCE` の契約と type/README/CHANGELOG を 0.01 へ揃える。
6. 実装後の resolveAlignment で、外れていた種と密な検体を再計測し、検出した軸で 0.01 を超える物が無いことを確かめる。
7. lint・typecheck・test を通して PR へ出す。
