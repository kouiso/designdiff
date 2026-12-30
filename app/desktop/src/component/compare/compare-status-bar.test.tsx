import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { useCompareStore } from "@/store/compare-store";
import { useSettingStore } from "@/store/setting-store";
import { buildInspectorFixture } from "@/test-fixture/compare-inspector-fixture";

import { CompareStatusBar } from "./compare-status-bar";

afterEach(() => {
  cleanup();
  useCompareStore.setState({ currentComparison: null });
  useSettingStore.setState({ defaultThreshold: 0.1 });
});

describe("CompareStatusBar", () => {
  it("寸法・しきい値・一致率を出し、判定が fail なら赤い点にする", () => {
    render(<CompareStatusBar compareResult={buildInspectorFixture()} />);

    expect(screen.getByTestId("status-dimensions")).toHaveTextContent("320 × 660");
    expect(screen.getByTestId("status-threshold")).toHaveTextContent("色差しきい値 0.1");
    expect(screen.getByTestId("status-match")).toHaveTextContent("78% 一致");
    expect(screen.getByTestId("status-match-dot").style.background).toBe("var(--diff)");
  });

  it("比較の後で設定を変えても、その結果を出した時のしきい値を出し続ける", () => {
    const result = buildInspectorFixture();
    useCompareStore.setState({
      currentComparison: {
        runId: 1,
        result,
        screenshotImage: "s",
        targetRegion: null,
        conditions: {
          designImage: "d",
          threshold: 0.35,
          cropRegion: null,
          ignoreRegionEntries: [],
          fileKey: null,
          nodeId: null,
          fixTarget: null,
        },
      },
    });
    useSettingStore.setState({ defaultThreshold: 0.6 });

    render(<CompareStatusBar compareResult={result} />);

    expect(screen.getByTestId("status-threshold")).toHaveTextContent("色差しきい値 0.35");
  });

  it("判定が付かない比較 (inconclusive) は琥珀色の点にし、fail と区別する", () => {
    const { diffReport: _omitted, ...withoutReport } = buildInspectorFixture();
    render(<CompareStatusBar compareResult={withoutReport} />);

    expect(screen.getByTestId("status-match-dot").style.background).toBe("var(--warn)");
  });

  it("判定が pass なら緑の点にする", () => {
    const result = buildInspectorFixture();
    if (!result.diffReport) throw new Error("fixture has no diffReport");
    render(
      <CompareStatusBar
        compareResult={{
          ...result,
          matchRate: 99.5,
          diffReport: { ...result.diffReport, aggregateVerdict: "pass" },
        }}
      />,
    );

    expect(screen.getByTestId("status-match")).toHaveTextContent("99.5% 一致");
    expect(screen.getByTestId("status-match-dot").style.background).toBe("var(--match)");
  });
});
