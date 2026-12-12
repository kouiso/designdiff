/* global module -- electron-builder が require する CommonJS 境界のため */
// Squirrel.Windows は現在の配布対象ではない。誤って target を足した時に
// 脆弱な未対応依存へ静かに戻るのではなく、ここで明示的に失敗させる。
function disabledSquirrelWindowsTarget() {
  throw new Error(
    "Squirrel.Windows target is disabled in this repository. Use the nsis target or restore electron-builder-squirrel-windows deliberately.",
  );
}

module.exports = disabledSquirrelWindowsTarget;
