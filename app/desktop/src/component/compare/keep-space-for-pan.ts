import type { MouseEvent } from "react";

/**
 * キャンバスの外にある選択用のボタンに付ける。マウスで押しても焦点を持たせず、
 * 次の Space をパンに残す。キーボードで焦点を移した時の Space はボタンに届く。
 */
export const spaceActivatedButtonProps = {
  "data-space-activates": true,
  onMouseDown: (event: MouseEvent) => {
    event.preventDefault();
    const focused = document.activeElement;
    if (focused instanceof HTMLElement) focused.blur();
  },
};
