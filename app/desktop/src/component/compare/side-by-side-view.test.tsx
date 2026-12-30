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

    fireEvent.click(screen.getAllByTestId("region-box")[1] as HTMLElement);

    expect(onSelect).toHaveBeenCalledWith("issue-1");
  });

  it("比較前は画像だけを並べ、枠は出さない", () => {
    useCompareStore.setState({ compareResult: null });

    render(<SideBySideView activeKey={null} onSelect={vi.fn()} />);

    expect(screen.getByRole("img", { name: "DESIGN" })).toBeInTheDocument();
    expect(screen.queryByTestId("region-box")).not.toBeInTheDocument();
  });
});
