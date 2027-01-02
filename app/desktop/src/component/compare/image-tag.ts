import type { CSSProperties } from "react";

// 分割表示と並べる表示で画像の札の見た目がずれないように、ここだけで持つ。位置の左右は使う側が足す。
export const IMAGE_TAG_CLASS =
  "absolute top-2.5 px-[9px] py-[3px] font-extrabold text-[11px] leading-[normal] tracking-[0.02em]";

export const IMAGE_TAG_STYLE: CSSProperties = { borderRadius: 6, color: "#fff" };
