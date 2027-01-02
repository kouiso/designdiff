import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCompareStore } from "@/store/compare-store";
import { buildInspectorFixture } from "@/test-fixture/compare-inspector-fixture";

import { CompareCanvas } from "./compare-canvas";

const resetZoomMock = vi.hoisted(() => vi.fn());
const scaleMock = vi.hoisted(() => ({ value: 1 }));

vi.mock("@/hook/use-canvas-zoom-pan", () => ({
  useCanvasZoomPan: () => ({
    scale: scaleMock.value,
    containerRef: { current: null },
    transformStyle: { transform: "translate(0px, 0px) scale(1)", transformOrigin: "0 0" },
    resetZoom: resetZoomMock,
  }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  scaleMock.value = 1;
});

beforeEach(() => {
  useCompareStore.setState({
    designImage: null,
    screenshotImage: null,
    compareResult: null,
    viewMode: "transparent_overlay",
    overlayOpacity: 0.5,
    error: null,
  });
});

describe("CompareCanvas", () => {
  it.each([
    ["design_only", ["DESIGN"]],
    ["split_screen", ["DESIGN", "BUILD"]],
    // 差分画像が無い間は実装の絵を代わりに描くので、札も実装にする。
    ["pixel_diff", ["BUILD"]],
    ["transparent_overlay", []],
  ] as const)("%s は画像の札 %j を出す", (viewMode, labels) => {
    useCompareStore.setState({ designImage: "d", screenshotImage: "s", viewMode });
    render(<CompareCanvas />);

    expect(screen.queryAllByTestId("canvas-tag").map((tag) => tag.textContent)).toEqual(labels);
    expect(screen.queryByTestId("split-handle") !== null).toBe(viewMode === "split_screen");
  });

  it("差分画像があるピクセル差分は DIFF の札を出す", () => {
    useCompareStore.setState({
      designImage: "d",
      screenshotImage: "s",
      viewMode: "pixel_diff",
      compareResult: buildInspectorFixture(),
    });
    useCompareStore.setState((state) => ({
      compareResult: state.compareResult && { ...state.compareResult, diffImageBase64: "abc" },
    }));
    render(<CompareCanvas />);

    expect(screen.getByTestId("canvas-tag")).toHaveTextContent("DIFF");
  });

  it.each([
    "split_screen",
    "design_only",
  ] as const)("%s は画像の外枠と操作の案内文を出さず、案内は title に残す", (viewMode) => {
    useCompareStore.setState({ designImage: "d", screenshotImage: "s", viewMode });
    render(<CompareCanvas />);
    const canvas = screen.getByRole("img");

    expect(canvas.className).not.toContain("border");
    expect(canvas.parentElement).toHaveAttribute("title", expect.stringContaining("Ctrl+ホイール"));
    expect(screen.queryByText(/Ctrl\+ホイール/)).not.toBeInTheDocument();
  });

  it("ほかの表示は、画像の外枠と操作の案内文を残す", () => {
    useCompareStore.setState({ designImage: "d", screenshotImage: "s" });
    render(<CompareCanvas />);

    expect(screen.getByRole("img").className).toContain("border");
    expect(screen.getByText(/Ctrl\+ホイール/)).toBeInTheDocument();
  });

  describe("分割表示の課題の枠", () => {
    // canvas の mock は本物の img しか描けないので、寸法と読み込みの完了だけを持たせた img を返す。
    beforeEach(() => {
      vi.stubGlobal("Image", function StubImage() {
        const element = document.createElement("img");
        Object.defineProperty(element, "width", { get: () => 320 });
        Object.defineProperty(element, "height", { get: () => 660 });
        Object.defineProperty(element, "src", {
          set: () => queueMicrotask(() => element.onload?.(new Event("load"))),
        });
        return element;
      });
      useCompareStore.setState({
        designImage: "d",
        screenshotImage: "s",
        viewMode: "split_screen",
        compareResult: buildInspectorFixture(),
      });
    });

    it("実装側に枠を出し、分割線の右だけを見せる", async () => {
      render(<CompareCanvas activeKey="issue-0" onSelect={vi.fn()} />);

      await waitFor(() => expect(screen.getAllByTestId("region-box")).toHaveLength(3));
      expect(screen.getByTestId("split-regions").style.clipPath).toBe("inset(0% 0% 0% 52%)");
      expect(screen.getByTestId("split-line").style.left).toBe("52%");
      expect(screen.getByTestId("split-line").style.background).toBe("var(--cobalt)");
    });

    it("範囲指定した比較の枠は、実装の画像の切り出した位置に重ねる", async () => {
      const result = buildInspectorFixture();
      useCompareStore.setState({
        compareResult: {
          ...result,
          comparisonGeometry: {
            ...result.comparisonGeometry,
            canvas_width: 160,
            canvas_height: 330,
            crop_region: { x: 32, y: 66, width: 160, height: 330 },
          },
        },
      });
      render(<CompareCanvas activeKey="issue-0" onSelect={vi.fn()} />);

      await waitFor(() => expect(screen.getAllByTestId("region-box")).toHaveLength(3));
      const layer = screen.getByTestId("split-regions").firstElementChild;
      expect(layer).toHaveStyle({ left: "10%", top: "10%", width: "50%", height: "50%" });
    });

    it("分割線の左や画像の外に隠れる枠は、キーボードの移動先に残さない", async () => {
      const result = buildInspectorFixture();
      const report = result.diffReport;
      if (!report) throw new Error("report is missing");
      const [first, second, third] = report.issues;
      if (!first || !second || !third) throw new Error("issues are missing");
      useCompareStore.setState({
        compareResult: {
          ...result,
          diffReport: {
            ...report,
            issues: [
              // 分割線 (x=160) をまたぐ枠だけが見える。
              { ...first, bbox: { x: 100, y: 100, w: 100, h: 20 } },
              { ...second, bbox: { x: 0, y: 200, w: 160, h: 20 } },
              { ...third, bbox: { x: 200, y: 660, w: 100, h: 20 } },
            ],
          },
        },
      });
      render(<CompareCanvas activeKey="issue-0" onSelect={vi.fn()} />);
      await waitFor(() => expect(screen.getAllByTestId("region-box")).toHaveLength(1));

      // 分割線を右端まで引くと、押せる枠は残らない。
      const canvas = screen.getByRole("img");
      Object.defineProperty(canvas, "getBoundingClientRect", {
        value: () => ({ left: 0, width: 100 }),
      });
      fireEvent.mouseDown(canvas, { button: 0, clientX: 50 });
      fireEvent.mouseMove(canvas, { clientX: 100 });
      fireEvent.mouseUp(canvas);

      await waitFor(() => expect(screen.queryAllByTestId("region-box")).toHaveLength(0));
    });

    it("枠は実装の画像の端で切り、画像の無い所には押せる範囲を残さない", async () => {
      vi.stubGlobal("Image", function SmallShotImage() {
        const element = document.createElement("img");
        let isShot = false;
        Object.defineProperty(element, "width", { get: () => (isShot ? 240 : 320) });
        Object.defineProperty(element, "height", { get: () => (isShot ? 495 : 660) });
        Object.defineProperty(element, "src", {
          set: (value: string) => {
            isShot = value === "s";
            queueMicrotask(() => element.onload?.(new Event("load")));
          },
        });
        return element;
      });
      render(<CompareCanvas activeKey="issue-0" onSelect={vi.fn()} />);

      await waitFor(() =>
        expect(screen.getByTestId("split-regions").style.clipPath).toBe("inset(0% 25% 25% 52%)"),
      );
    });

    it("選んだ枠の値の札は、切り取る層の外で、見えている部分の角に出す", async () => {
      render(<CompareCanvas activeKey="issue-0" onSelect={vi.fn()} />);

      const label = await screen.findByTestId("region-label");
      expect(label).toHaveTextContent("6.8");
      expect(screen.getByTestId("split-regions")).not.toContainElement(label);
      // 枠は x=16 から始まるが、分割線より左は見えない。
      expect(label.parentElement?.style.left).toBe("52%");
      expect(screen.getAllByTestId("region-box")[0]).toBeEmptyDOMElement();
    });

    it("枠を押すと選び、枠から分割線を引いた後の click では選ばない", async () => {
      const onSelect = vi.fn();
      render(<CompareCanvas activeKey="issue-0" onSelect={onSelect} />);
      await waitFor(() => expect(screen.getAllByTestId("region-box")).toHaveLength(3));
      const box = screen.getAllByTestId("region-box")[1];
      if (!box) throw new Error("box is missing");

      fireEvent.mouseDown(box, { button: 0 });
      fireEvent.mouseUp(box);
      fireEvent.click(box, { detail: 1 });
      expect(onSelect).toHaveBeenCalledWith("issue-1");

      onSelect.mockClear();
      fireEvent.mouseDown(box, { button: 0 });
      fireEvent.mouseMove(box, { clientX: 40 });
      fireEvent.mouseUp(box);
      fireEvent.click(box, { detail: 1 });
      expect(onSelect).not.toHaveBeenCalled();
    });

    it("押した時の手ぶれ (数px) は分割線を動かさず、選択にする", async () => {
      const onSelect = vi.fn();
      render(<CompareCanvas activeKey="issue-0" onSelect={onSelect} />);
      await waitFor(() => expect(screen.getAllByTestId("region-box")).toHaveLength(3));
      const box = screen.getAllByTestId("region-box")[1];
      if (!box) throw new Error("box is missing");
      Object.defineProperty(screen.getByRole("img"), "getBoundingClientRect", {
        value: () => ({ left: 0, width: 100 }),
      });

      fireEvent.mouseDown(box, { button: 0, clientX: 80, clientY: 10 });
      fireEvent.mouseMove(box, { clientX: 82, clientY: 11 });
      fireEvent.mouseUp(box);
      fireEvent.click(box, { detail: 1 });

      expect(onSelect).toHaveBeenCalledWith("issue-1");
      expect(screen.getByTestId("split-line").style.left).toBe("52%");
    });
  });

  it("差分表示はデザインの寸法が違っても比較キャンバスの寸法で実装の絵を置き、枠を重ねる", async () => {
    // crop が無い比較のキャンバスと差分画像は、実装の画像と同じ寸法になる。
    vi.stubGlobal("Image", function StubImage() {
      const element = document.createElement("img");
      let isDesign = false;
      Object.defineProperty(element, "width", { get: () => (isDesign ? 160 : 320) });
      Object.defineProperty(element, "height", { get: () => (isDesign ? 330 : 660) });
      Object.defineProperty(element, "src", {
        set: (value: string) => {
          isDesign = value === "d";
          queueMicrotask(() => element.onload?.(new Event("load")));
        },
      });
      return element;
    });
    const result = buildInspectorFixture();
    useCompareStore.setState({
      designImage: "d",
      screenshotImage: "s",
      viewMode: "pixel_diff",
      compareResult: {
        ...result,
        diffImageBase64: "diff",
        comparisonGeometry: {
          ...result.comparisonGeometry,
          design_original_width: 160,
          design_original_height: 330,
        },
      },
    });
    render(<CompareCanvas activeKey="issue-0" onSelect={vi.fn()} />);
    const canvas = screen.getByRole<HTMLCanvasElement>("img");
    const context = canvas.getContext("2d");
    const drawSpy = vi.spyOn(context ?? new CanvasRenderingContext2D(), "drawImage");
    drawSpy.mockImplementation(() => undefined);

    await waitFor(() =>
      expect(drawSpy).toHaveBeenCalledWith(expect.any(HTMLImageElement), 0, 0, 320, 660),
    );
    // 描画先がデザインの寸法のままだと、上の引数が正しくても絵は切り取られる。
    expect(canvas.width).toBe(320);
    expect(canvas.height).toBe(660);
    const boxes = screen.getAllByTestId("region-box");
    // 枠の上でも案内が読めるよう、title は枠の祖先にある。
    expect(boxes[0]?.closest("[title]")?.getAttribute("title")).toContain("Ctrl+ホイール");
    expect(boxes[0]?.style.opacity).toBe("1");
    expect(boxes[1]?.style.opacity).toBe("0.34");
  });

  it("差分表示は ctx.filter に頼らず、下地の画素を灰色にして暗くする", async () => {
    vi.stubGlobal("Image", function StubImage() {
      const element = document.createElement("img");
      Object.defineProperty(element, "width", { get: () => 100 });
      Object.defineProperty(element, "height", { get: () => 60 });
      Object.defineProperty(element, "src", {
        set: () => queueMicrotask(() => element.onload?.(new Event("load"))),
      });
      return element;
    });
    const result = buildInspectorFixture();
    useCompareStore.setState({
      designImage: "d",
      screenshotImage: "s",
      viewMode: "pixel_diff",
      compareResult: { ...result, diffImageBase64: "diff" },
    });
    render(<CompareCanvas />);
    const context = screen.getByRole<HTMLCanvasElement>("img").getContext("2d");
    if (!context) throw new Error("Canvas context missing");
    vi.spyOn(context, "drawImage").mockImplementation(() => undefined);
    const colored = new ImageData(new Uint8ClampedArray([200, 100, 50, 128]), 1, 1);
    const readSpy = vi.spyOn(context, "getImageData").mockReturnValue(colored);
    const writeSpy = vi.spyOn(context, "putImageData").mockImplementation(() => undefined);

    try {
      await waitFor(() => expect(writeSpy).toHaveBeenCalledWith(colored, 0, 0));
      expect(Array.from(colored.data)).toEqual([73, 73, 73, 128]);
    } finally {
      readSpy.mockRestore();
      writeSpy.mockRestore();
    }
  });

  it("差分の絵を描き終えるまでは、課題の枠を出さない", async () => {
    const pending: (() => void)[] = [];
    vi.stubGlobal("Image", function StubImage() {
      const element = document.createElement("img");
      Object.defineProperty(element, "width", { get: () => 160 });
      Object.defineProperty(element, "height", { get: () => 330 });
      Object.defineProperty(element, "src", {
        set: (value: string) => {
          const load = () => element.onload?.(new Event("load"));
          if (value.endsWith("diff")) pending.push(load);
          else queueMicrotask(load);
        },
      });
      return element;
    });
    useCompareStore.setState({
      designImage: "d",
      screenshotImage: "s",
      viewMode: "pixel_diff",
      compareResult: { ...buildInspectorFixture(), diffImageBase64: "diff" },
    });
    render(<CompareCanvas onSelect={vi.fn()} />);
    await waitFor(() => expect(pending).toHaveLength(1));

    expect(screen.queryAllByTestId("region-box")).toHaveLength(0);

    await act(async () => pending[0]?.());
    await waitFor(() => expect(screen.getAllByTestId("region-box")).toHaveLength(3));
  });

  it("差分の絵の読み込み中に別の表示へ切り替えたら、後から届いた絵で描き直さない", async () => {
    const pending: (() => void)[] = [];
    vi.stubGlobal("Image", function StubImage() {
      const element = document.createElement("img");
      Object.defineProperty(element, "width", { get: () => 160 });
      Object.defineProperty(element, "height", { get: () => 330 });
      Object.defineProperty(element, "src", {
        set: (value: string) => {
          const load = () => element.onload?.(new Event("load"));
          if (value.endsWith("diff")) pending.push(load);
          else queueMicrotask(load);
        },
      });
      return element;
    });
    useCompareStore.setState({
      designImage: "d",
      screenshotImage: "s",
      viewMode: "pixel_diff",
      compareResult: { ...buildInspectorFixture(), diffImageBase64: "diff" },
    });
    render(<CompareCanvas />);
    const canvas = screen.getByRole<HTMLCanvasElement>("img");
    await waitFor(() => expect(pending).toHaveLength(1));

    act(() => useCompareStore.setState({ viewMode: "design_only" }));
    await waitFor(() => expect(canvas.width).toBe(160));
    canvas.width = 11;
    await act(async () => pending[0]?.());

    expect(canvas.width).toBe(11);
  });

  it("大きい絵の読み込み中に別のページへ切り替えたら、古い描画が新しい表示を消さない", async () => {
    const pending: (() => void)[] = [];
    vi.stubGlobal("Image", function StubImage() {
      const element = document.createElement("img");
      let size = 160;
      Object.defineProperty(element, "width", { get: () => size });
      Object.defineProperty(element, "height", { get: () => 330 });
      Object.defineProperty(element, "src", {
        set: (value: string) => {
          if (value === "next") size = 200;
          const load = () => element.onload?.(new Event("load"));
          if (value === "large") pending.push(load);
          else queueMicrotask(load);
        },
      });
      return element;
    });
    useCompareStore.setState({ designImage: "large", viewMode: "design_only" });
    render(<CompareCanvas />);
    const canvas = screen.getByRole<HTMLCanvasElement>("img");
    await waitFor(() => expect(pending).toHaveLength(1));

    act(() => useCompareStore.setState({ designImage: "next" }));
    await waitFor(() => expect(canvas.width).toBe(200));
    await act(async () => {
      pending[0]?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(canvas.width).toBe(200);
  });

  it("古い画像の読み込みが後から失敗しても、今の表示にエラーを出さない", async () => {
    const pending: (() => void)[] = [];
    vi.stubGlobal("Image", function StubImage() {
      const element = document.createElement("img");
      Object.defineProperty(element, "width", { get: () => 160 });
      Object.defineProperty(element, "height", { get: () => 330 });
      Object.defineProperty(element, "src", {
        set: (value: string) => {
          if (value === "broken") pending.push(() => element.onerror?.(new Event("error")));
          else queueMicrotask(() => element.onload?.(new Event("load")));
        },
      });
      return element;
    });
    useCompareStore.setState({ designImage: "broken", viewMode: "design_only" });
    render(<CompareCanvas />);
    const canvas = screen.getByRole<HTMLCanvasElement>("img");
    await waitFor(() => expect(pending).toHaveLength(1));

    act(() => useCompareStore.setState({ designImage: "next" }));
    await waitFor(() => expect(canvas.width).toBe(160));
    await act(async () => {
      pending[0]?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(useCompareStore.getState().error).toBeNull();
  });

  it("canvas 要素がレンダリングされる", () => {
    render(<CompareCanvas />);
    expect(screen.getByRole("img")).toBeInTheDocument();
  });

  it("リセットボタンが表示される", () => {
    render(<CompareCanvas />);
    expect(screen.getByRole("button", { name: /リセット/ })).toBeInTheDocument();
  });

  it("スケール表示が 100% で表示される", () => {
    render(<CompareCanvas />);
    expect(screen.getByText("100%")).toBeInTheDocument();
  });

  it("ヒントテキストが表示される", () => {
    render(<CompareCanvas />);
    expect(screen.getByText(/Ctrl\+ホイール/)).toBeInTheDocument();
  });

  it("draggable_overlay モード → cursor-move クラス", () => {
    useCompareStore.setState({
      designImage: "d",
      screenshotImage: "s",
      viewMode: "draggable_overlay",
    });
    render(<CompareCanvas />);
    const canvas = screen.getByRole("img");
    expect(canvas.className).toContain("cursor-move");
  });

  it("split_screen モード → cursor-ew-resize クラス", () => {
    useCompareStore.setState({
      designImage: "d",
      screenshotImage: "s",
      viewMode: "split_screen",
    });
    render(<CompareCanvas />);
    const canvas = screen.getByRole("img");
    expect(canvas.className).toContain("cursor-ew-resize");
  });

  it("デフォルトモード → cursor-default クラス", () => {
    useCompareStore.setState({
      designImage: "d",
      screenshotImage: "s",
      viewMode: "transparent_overlay",
    });
    render(<CompareCanvas />);
    const canvas = screen.getByRole("img");
    expect(canvas.className).toContain("cursor-default");
  });

  it("container に data-testid がある", () => {
    render(<CompareCanvas />);
    expect(screen.getByTestId("compare-canvas-container")).toBeInTheDocument();
  });

  it("リセットボタンはzoom状態をリセットする", () => {
    render(<CompareCanvas />);

    fireEvent.click(screen.getByRole("button", { name: /リセット/ }));

    expect(resetZoomMock).toHaveBeenCalledOnce();
  });

  it("draggable overlayの移動イベントを処理する", async () => {
    class TestImage {
      width = 100;
      height = 60;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        this.onload?.();
      }
    }
    vi.stubGlobal("Image", TestImage);
    scaleMock.value = 2;
    useCompareStore.setState({ designImage: "d", screenshotImage: null });
    useCompareStore.setState({ viewMode: "draggable_overlay" });
    const { rerender } = render(<CompareCanvas />);
    const canvas = screen.getByRole("img");
    const context = canvas.getContext("2d");
    expect(context).not.toBeNull();

    await waitFor(() => expect(context?.drawImage).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    context?.drawImage.mockClear();

    fireEvent.mouseDown(canvas);
    rerender(<CompareCanvas />);
    const moveEvent = new MouseEvent("mousemove", { bubbles: true });
    Object.defineProperties(moveEvent, {
      movementX: { value: 12 },
      movementY: { value: -6 },
    });
    fireEvent(canvas, moveEvent);
    await waitFor(() => {
      expect(context?.drawImage.mock.calls).toEqual([[expect.any(TestImage), 6, -3]]);
    });

    fireEvent.mouseUp(canvas);
    const drawCallsAfterMouseUp = context?.drawImage.mock.calls.length;
    fireEvent.mouseMove(canvas, { movementX: 100, movementY: 100 });
    await new Promise((resolve) => queueMicrotask(resolve));
    expect(context?.drawImage.mock.calls.length).toBe(drawCallsAfterMouseUp);
  });

  it("split screenの移動イベントを処理する", async () => {
    class TestImage {
      width = 100;
      height = 60;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        this.onload?.();
      }
    }
    vi.stubGlobal("Image", TestImage);
    useCompareStore.setState({
      designImage: "d",
      screenshotImage: null,
      viewMode: "split_screen",
    });
    const { rerender } = render(<CompareCanvas />);
    const canvas = screen.getByRole("img");
    const context = canvas.getContext("2d");
    expect(context).not.toBeNull();
    context?.drawImage.mockImplementation(() => undefined);
    Object.defineProperty(canvas, "getBoundingClientRect", {
      value: () => ({ left: 10, width: 100 }),
    });

    await waitFor(() => expect(context?.drawImage).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    context?.rect.mockClear();
    context?.__clearEvents();

    fireEvent.mouseDown(canvas);
    rerender(<CompareCanvas />);
    const leftMoveEvent = new MouseEvent("mousemove", { bubbles: true });
    Object.defineProperties(leftMoveEvent, {
      clientX: { value: -90 },
      clientY: { value: 10 },
    });
    fireEvent(canvas, leftMoveEvent);
    await waitFor(() => {
      const events = context?.__getEvents() ?? [];
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "rect", props: { x: 0, y: 0, width: 0, height: 60 } }),
        ]),
      );
    });
    expect(screen.getByTestId("split-line").style.left).toBe("0%");

    context?.rect.mockClear();
    context?.__clearEvents();
    const rightMoveEvent = new MouseEvent("mousemove", { bubbles: true });
    Object.defineProperties(rightMoveEvent, {
      clientX: { value: 210 },
      clientY: { value: 10 },
    });
    fireEvent(canvas, rightMoveEvent);
    await waitFor(() => {
      const events = context?.__getEvents() ?? [];
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "rect", props: { x: 0, y: 0, width: 100, height: 60 } }),
        ]),
      );
    });
    expect(screen.getByTestId("split-line").style.left).toBe("100%");
    fireEvent.mouseUp(canvas);
  });

  it.each([
    { viewMode: "design_only", sources: ["design"], alphas: [1], operations: ["source-over"] },
    {
      viewMode: "implementation",
      sources: ["screenshot"],
      alphas: [1],
      operations: ["source-over"],
    },
    {
      viewMode: "transparent_overlay",
      sources: ["screenshot", "design"],
      alphas: [1, 0.5],
      operations: ["source-over", "source-over"],
    },
    {
      viewMode: "split_screen",
      sources: ["design", "screenshot"],
      alphas: [1, 1],
      operations: ["source-over", "source-over"],
    },
    {
      viewMode: "blended_diff",
      sources: ["design", "screenshot"],
      alphas: [0.5, 0.5],
      operations: ["source-over", "difference"],
    },
    {
      viewMode: "draggable_overlay",
      sources: ["screenshot", "design"],
      alphas: [1, 0.5],
      operations: ["source-over", "source-over"],
    },
    {
      viewMode: "pixel_diff",
      sources: ["screenshot", "diff-pixels"],
      alphas: [1, 1],
      operations: ["source-over", "source-over"],
    },
  ] as const)("$viewMode は指定された画像と合成方法で描画する", async ({
    viewMode,
    sources,
    alphas,
    operations,
  }) => {
    // 差分の画素を抜き出す層は本物の img しか描けないので、本物の img に読み込みの完了だけを持たせる。
    vi.stubGlobal("Image", function StubImage() {
      const element = document.createElement("img");
      let source = "";
      Object.defineProperty(element, "width", { get: () => 100 });
      Object.defineProperty(element, "height", { get: () => 60 });
      Object.defineProperty(element, "src", {
        get: () => source,
        set: (value: string) => {
          source = value;
          queueMicrotask(() => element.onload?.(new Event("load")));
        },
      });
      return element;
    });
    useCompareStore.setState({
      designImage: "design",
      screenshotImage: "screenshot",
      viewMode,
      compareResult: {
        comparisonId: "cmp-canvas-mode",
        matchRate: 50,
        diffPixelCount: 3000,
        totalPixelCount: 6000,
        diffRegions: [],
        suggestion: "fixture",
        diffImageBase64: "diff",
        comparisonGeometry: {
          canvas_width: 100,
          canvas_height: 60,
          design_original_width: 100,
          design_original_height: 60,
          screenshot_original_width: 100,
          screenshot_original_height: 60,
        },
      },
    });
    render(<CompareCanvas />);
    const canvas = screen.getByRole("img");
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error("Canvas element missing");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas context missing");
    const draws: { source: string; x: number; y: number; alpha: number; operation: string }[] = [];
    const drawSpy = vi.spyOn(context, "drawImage").mockImplementation((image, x, y) => {
      // 差分の画素だけを抜き出した層は canvas で重ねる。
      const isLayer = image instanceof HTMLCanvasElement;
      if (!isLayer && !(image instanceof HTMLImageElement)) {
        throw new Error("Unexpected image source");
      }
      draws.push({
        source: isLayer ? "diff-pixels" : image.src,
        x,
        y,
        alpha: context.globalAlpha,
        operation: context.globalCompositeOperation,
      });
    });
    const rectSpy = vi.spyOn(context, "rect");

    try {
      await waitFor(() => expect(draws.map((draw) => draw.source)).toEqual(sources));
      expect(draws.map((draw) => draw.alpha)).toEqual(alphas);
      expect(draws.map((draw) => draw.operation)).toEqual(operations);
      expect(draws.every((draw) => draw.x === 0 && draw.y === 0)).toBe(true);
      expect(canvas.width).toBe(100);
      expect(canvas.height).toBe(60);
      if (viewMode === "split_screen") {
        expect(rectSpy).toHaveBeenNthCalledWith(1, 0, 0, 52, 60);
        expect(rectSpy).toHaveBeenNthCalledWith(2, 52, 0, 48, 60);
      }
    } finally {
      drawSpy.mockRestore();
      rectSpy.mockRestore();
    }
  });
});
