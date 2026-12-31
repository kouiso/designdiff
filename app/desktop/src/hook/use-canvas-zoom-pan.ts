import { useCallback, useEffect, useMemo, useRef, useState } from "react";

interface CanvasTransform {
  scale: number;
  x: number;
  y: number;
}

interface UseCanvasZoomPanOptions {
  minScale?: number;
  maxScale?: number;
  initialScale?: number;
}

// 焦点の枠を動かして見せる時に、窓の端から空ける幅。上下は浮いた操作の列を避ける。
const FOCUS_MARGIN = { x: 30, y: 52 };

/** 範囲が窓の外にある時に、見える位置まで動かす量。窓より大きい範囲は、始まりを窓の端に合わせる。 */
function panDelta(start: number, end: number, viewStart: number, viewEnd: number): number {
  if (start >= viewStart && end <= viewEnd) return 0;
  if (end - start > viewEnd - viewStart || start < viewStart) return viewStart - start;
  return viewEnd - end;
}

/**
 * 焦点の枠を窓の中へ入れる移動量。分割表示のように左側を切り取って見せる要素は、
 * data-visible-from (切り取る位置の割合) を持つので、見えている部分を基準にする。
 */
function panIntoView(container: HTMLElement, target: HTMLElement): { x: number; y: number } {
  const view = container.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  if (view.width === 0 || view.height === 0) return { x: 0, y: 0 };

  let left = rect.left;
  const clip = target.closest<HTMLElement>("[data-visible-from]");
  if (clip) {
    const bounds = clip.getBoundingClientRect();
    left = Math.max(left, bounds.left + bounds.width * Number(clip.dataset.visibleFrom));
  }
  return {
    x: panDelta(left, rect.right, view.left + FOCUS_MARGIN.x, view.right - FOCUS_MARGIN.x),
    y: panDelta(rect.top, rect.bottom, view.top + FOCUS_MARGIN.y, view.bottom - FOCUS_MARGIN.y),
  };
}

/**
 * Figma風のキャンバス操作を提供するカスタムフック
 *
 * すべてのイベントはネイティブリスナーで処理し、React合成イベントは使わない。
 * これにより passive wheel の問題やステート閉包の問題を完全に回避する。
 *
 * 操作方法:
 * - Ctrl/Cmd + ホイール: ズーム（カーソル位置中心）
 * - 通常のホイール: パン（Figma同様）
 * - Shift + ホイール: 水平パン
 * - スペースキー + ドラッグ: パン
 * - 中クリック + ドラッグ: パン
 * - Ctrl/Cmd + 0: 100%表示にリセット
 *
 * data-pan-into-view を持つ要素に焦点が移ると、見える位置までパンする。
 * コンテナは overflow: clip にする。hidden だと焦点の移動でブラウザが中を送り、
 * transform のリセットでは戻せなくなる。
 */
export function useCanvasZoomPan({
  minScale = 0.1,
  maxScale = 5,
  initialScale = 1,
}: UseCanvasZoomPanOptions = {}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [transform, setTransform] = useState<CanvasTransform>({
    scale: initialScale,
    x: 0,
    y: 0,
  });

  // パン操作の追跡用（レンダリング不要なのでrefで管理）
  const panRef = useRef({
    isPanning: false,
    isSpacePressed: false,
    lastX: 0,
    lastY: 0,
    // パンとして始めたマウス操作の click は、下のボタンへ渡さない。
    swallowClick: false,
  });

  // rAFベースのスムーズ更新用
  const rafRef = useRef<number | null>(null);
  const pendingTransform = useRef<CanvasTransform | null>(null);

  const flushTransform = useCallback(() => {
    if (pendingTransform.current) {
      setTransform(pendingTransform.current);
      pendingTransform.current = null;
    }
    rafRef.current = null;
  }, []);

  const scheduleTransform = useCallback(
    (updater: (prev: CanvasTransform) => CanvasTransform) => {
      setTransform((prev) => {
        const next = updater(prev);
        pendingTransform.current = next;
        return next;
      });
      // 連続更新時にrAF内でまとめてレンダリングさせる
      if (!rafRef.current) {
        rafRef.current = requestAnimationFrame(flushTransform);
      }
    },
    [flushTransform],
  );

  // rAFクリーンアップ
  useEffect(() => {
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  // ホイール＋マウスイベント（ネイティブリスナー）
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onWheel = (e: WheelEvent) => {
      // キャンバス上のすべてのホイールイベントを捕捉（ページスクロール防止）
      e.preventDefault();
      e.stopPropagation();

      if (e.ctrlKey || e.metaKey) {
        // ズーム（カーソル位置中心）
        const rect = container.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;

        setTransform((prev) => {
          const worldX = (mouseX - prev.x) / prev.scale;
          const worldY = (mouseY - prev.y) / prev.scale;

          const zoomFactor = 0.999 ** e.deltaY;
          const newScale = Math.max(minScale, Math.min(maxScale, prev.scale * zoomFactor));

          return {
            scale: newScale,
            x: mouseX - worldX * newScale,
            y: mouseY - worldY * newScale,
          };
        });
      } else {
        // パン（Figma同様：ホイール = 垂直パン、Shift+ホイール = 水平パン）
        const dx = e.shiftKey ? -e.deltaY : -e.deltaX;
        const dy = e.shiftKey ? 0 : -e.deltaY;

        scheduleTransform((prev) => ({
          ...prev,
          x: prev.x + dx,
          y: prev.y + dy,
        }));
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      const state = panRef.current;
      if (e.target instanceof Element && e.target.closest("button")) {
        // マウスで押しただけのボタンに焦点を残すと、次の Space がパンでなくボタンの操作になる。
        e.preventDefault();
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && container.contains(focused)) focused.blur();
      }
      state.swallowClick = e.button === 0 && state.isSpacePressed;
      // 中クリック(button=1) または スペース+左クリック(button=0) でパン開始
      if (e.button === 1 || (e.button === 0 && state.isSpacePressed)) {
        e.preventDefault();
        state.isPanning = true;
        state.lastX = e.clientX;
        state.lastY = e.clientY;
        container.style.cursor = "grabbing";
      }
    };

    const onMouseMove = (e: MouseEvent) => {
      const state = panRef.current;
      if (!state.isPanning) return;

      const dx = e.clientX - state.lastX;
      const dy = e.clientY - state.lastY;
      state.lastX = e.clientX;
      state.lastY = e.clientY;

      setTransform((prev) => ({
        ...prev,
        x: prev.x + dx,
        y: prev.y + dy,
      }));
    };

    const onMouseUp = () => {
      const state = panRef.current;
      if (state.isPanning) {
        state.isPanning = false;
        container.style.cursor = state.isSpacePressed ? "grab" : "";
      }
    };

    // 画像と一緒にボタンも動くので、ドラッグの後にも同じボタンの click が出る。
    const onClickCapture = (e: MouseEvent) => {
      const state = panRef.current;
      // detail が 0 の click はキーボード操作なので通す。
      if (state.swallowClick && e.detail > 0) {
        e.preventDefault();
        e.stopPropagation();
      }
      state.swallowClick = false;
    };

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (!(target instanceof HTMLElement) || !target.hasAttribute("data-pan-into-view")) return;
      const delta = panIntoView(container, target);
      if (delta.x === 0 && delta.y === 0) return;
      setTransform((prev) => ({ ...prev, x: prev.x + delta.x, y: prev.y + delta.y }));
    };

    // passive: false でホイールのpreventDefaultを有効化
    container.addEventListener("wheel", onWheel, { passive: false });
    container.addEventListener("mousedown", onMouseDown);
    container.addEventListener("click", onClickCapture, true);
    container.addEventListener("focusin", onFocusIn);
    // mousemove/mouseup は window で捕捉（コンテナ外にドラッグしても追従）
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);

    return () => {
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("mousedown", onMouseDown);
      container.removeEventListener("click", onClickCapture, true);
      container.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [minScale, maxScale, scheduleTransform]);

  // キーボードショートカット
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // WHY: 上に開いた窓の中のキー操作（Space でのスイッチの切り替えなど）を奪わない。
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      // WHY: キャンバス内のボタン（課題の枠・リセット）と一覧のカードは Space で押せる必要がある。
      // どれもマウスで押しても焦点を持たんので、焦点があるのはキーボードで移った時だけ。
      const onSpaceButton =
        e.target instanceof Element &&
        (e.target.closest("[data-space-activates]") !== null ||
          (!!containerRef.current?.contains(e.target) && !!e.target.closest("button")));
      if (e.code === "Space" && !e.repeat && !onSpaceButton) {
        e.preventDefault();
        panRef.current.isSpacePressed = true;
        if (containerRef.current) {
          containerRef.current.style.cursor = "grab";
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "0") {
        e.preventDefault();
        setTransform({ scale: 1, x: 0, y: 0 });
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        panRef.current.isSpacePressed = false;
        panRef.current.isPanning = false;
        if (containerRef.current) {
          containerRef.current.style.cursor = "";
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  const transformStyle = useMemo(
    (): React.CSSProperties => ({
      transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`,
      transformOrigin: "0 0",
      willChange: "transform",
    }),
    [transform],
  );

  const resetZoom = useCallback(() => {
    setTransform({ scale: 1, x: 0, y: 0 });
  }, []);

  return {
    scale: transform.scale,
    offset: { x: transform.x, y: transform.y },
    containerRef,
    transformStyle,
    resetZoom,
  };
}
