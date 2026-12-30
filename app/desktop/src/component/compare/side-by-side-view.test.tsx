import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCompareStore } from "@/store/compare-store";
import { buildInspectorFixture } from "@/test-fixture/compare-inspector-fixture";

import { SideBySideView } from "./side-by-side-view";

afterEach(cleanup);

beforeEach(() => {
  useCompareStore.setState({
    designImage: "data:image/png;base64,design",
    screenshotImage: "data:image/png;base64,build",
    compareResult: buildInspectorFixture(),
  });
});

describe("SideBySideView", () => {
  it("デザインと実装を並べ、課題の枠を実装側に出す", () => {
    render(<SideBySideView activeKey="issue-0" onSelect={vi.fn()} />);

    expect(screen.getByRole("img", { name: "DESIGN" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "BUILD" })).toBeInTheDocument();
    const boxes = screen.getAllByTestId("region-box");
    expect(boxes.map((box) => box.dataset.tone)).toEqual(["diff", "warn", "warn"]);
    expect(boxes[0]).toHaveAttribute("aria-pressed", "true");
    expect(boxes[0]).toHaveTextContent("6.8");
    expect(boxes[0]?.style.top).toBe(`${(560 / 660) * 100}%`);
  });

  it("一致した領域の枠は、選んだときだけ出す", () => {
    render(<SideBySideView activeKey="match-balance-card" onSelect={vi.fn()} />);

    const matched = screen
      .getAllByTestId("region-box")
      .filter((box) => box.dataset.tone === "match");
    expect(matched).toHaveLength(1);
    expect(matched[0]).toHaveTextContent("OK");
  });

  it("枠を押すと、その課題の鍵を返す", () => {
    const onSelect = vi.fn();
    render(<SideBySideView activeKey="issue-0" onSelect={onSelect} />);

    fireEvent.click(screen.getAllByTestId("region-box")[1]);

    expect(onSelect).toHaveBeenCalledWith("issue-1");
  });

  it("枠に焦点があるときの Space はボタンに渡し、外の Space はパンに使う", () => {
    render(<SideBySideView activeKey="issue-0" onSelect={vi.fn()} />);
    const [box] = screen.getAllByTestId("region-box");

    // fireEvent は preventDefault されると false を返す。
    expect(box && fireEvent.keyDown(box, { code: "Space" })).toBe(true);
    expect(fireEvent.keyDown(document.body, { code: "Space" })).toBe(false);
    fireEvent.keyUp(document.body, { code: "Space" });
  });

  it("Space を押したままマウスで枠から始めた操作はパンなので、課題を選ばない", () => {
    const onSelect = vi.fn();
    render(<SideBySideView activeKey="issue-0" onSelect={onSelect} />);
    const box = screen.getAllByTestId("region-box")[1];
    if (!box) throw new Error("box is missing");

    fireEvent.keyDown(document.body, { code: "Space" });
    fireEvent.mouseDown(box, { button: 0 });
    fireEvent.mouseMove(window, { clientX: 40, clientY: 20 });
    fireEvent.mouseUp(window);
    fireEvent.click(box, { detail: 1 });
    fireEvent.keyUp(document.body, { code: "Space" });

    expect(onSelect).not.toHaveBeenCalled();

    // パンの後の普通のクリックは、これまでどおり選ぶ。
    fireEvent.mouseDown(box, { button: 0 });
    fireEvent.mouseUp(window);
    fireEvent.click(box, { detail: 1 });
    expect(onSelect).toHaveBeenCalledWith("issue-1");
  });

  it("マウスで押した枠には焦点を移さず、次の Space をパンに残す", () => {
    render(<SideBySideView activeKey="issue-0" onSelect={vi.fn()} />);
    const [first, second] = screen.getAllByTestId("region-box");
    if (!first || !second) throw new Error("boxes are missing");
    first.focus();

    // false は preventDefault されたこと。焦点の移動はブラウザがここで止める。
    expect(fireEvent.mouseDown(second, { button: 0 })).toBe(false);
    expect(document.activeElement).not.toBe(first);
    expect(fireEvent.keyDown(document.activeElement ?? document.body, { code: "Space" })).toBe(
      false,
    );
    fireEvent.keyUp(document.body, { code: "Space" });
  });

  describe("重なる枠", () => {
    // 色の課題 (issue-0) と同じ場所に位置の課題を、全面に位置ずれの課題を足す。
    const overlapping = () => {
      const result = buildInspectorFixture();
      const report = result.diffReport;
      const [color] = report?.issues ?? [];
      if (!report || !color) throw new Error("fixture has no issues");
      report.issues = [
        color,
        { ...color, kind: "position" },
        { ...color, kind: "position", bbox: { x: 0, y: 0, w: 320, h: 660 } },
      ];
      return result;
    };

    beforeEach(() => {
      useCompareStore.setState({ compareResult: overlapping() });
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 320, 660),
      );
    });

    afterEach(() => vi.restoreAllMocks());

    it.each([
      [null, "issue-0"],
      ["issue-0", "issue-1"],
      ["issue-1", "issue-2"],
      ["issue-2", "issue-0"],
    ])("重なった点を %s が選ばれた状態で押すと %s へ進む", (activeKey, expected) => {
      const onSelect = vi.fn();
      render(<SideBySideView activeKey={activeKey} onSelect={onSelect} />);
      const boxes = screen.getAllByTestId("region-box");
      const front = boxes[2];

      if (front) fireEvent.click(front, { detail: 1, clientX: 100, clientY: 580 });

      expect(onSelect).toHaveBeenCalledWith(expected);
    });

    it("大きい枠ほど後ろに置く", () => {
      render(<SideBySideView activeKey={null} onSelect={vi.fn()} />);

      const order = screen.getAllByTestId("region-box").map((box) => Number(box.style.zIndex));

      expect(order[2]).toBeLessThan(Math.min(order[0] ?? 0, order[1] ?? 0));
    });

    it("キーボードで押した枠は、座標に関係なくその課題を選ぶ", () => {
      const onSelect = vi.fn();
      render(<SideBySideView activeKey="issue-0" onSelect={onSelect} />);
      const wide = screen.getAllByTestId("region-box")[2];

      if (wide) fireEvent.click(wide, { detail: 0 });

      expect(onSelect).toHaveBeenCalledWith("issue-2");
    });
  });

  it("比較前は画像だけを並べ、枠は出さない", () => {
    useCompareStore.setState({ compareResult: null });

    render(<SideBySideView activeKey={null} onSelect={vi.fn()} />);

    expect(screen.getByRole("img", { name: "DESIGN" })).toBeInTheDocument();
    expect(screen.queryByTestId("region-box")).not.toBeInTheDocument();
  });
});
