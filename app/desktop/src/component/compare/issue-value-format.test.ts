import { describe, expect, it } from "vitest";

import type { DiffIssue } from "@figdiff/shared";

import { formatIssueDelta, formatIssueValue } from "./issue-value-format";

describe("formatIssueValue", () => {
  it("文字列はそのまま返す", () => {
    expect(formatIssueValue("#3B5BDB")).toBe("#3B5BDB");
  });

  it("有限の数値は小数3桁までにして末尾の0を落とす", () => {
    expect(formatIssueValue(700)).toBe("700");
    expect(formatIssueValue(6.8)).toBe("6.8");
    expect(formatIssueValue(1.23456)).toBe("1.235");
    expect(formatIssueValue(2.5)).toBe("2.5");
    expect(formatIssueValue(-0)).toBe("0");
  });

  it("有限でない数値は丸めずに文字列化する", () => {
    expect(formatIssueValue(Number.POSITIVE_INFINITY)).toBe("Infinity");
    expect(formatIssueValue(Number.NaN)).toBe("NaN");
  });

  it("{x,y} は 'x, y' に整える", () => {
    expect(formatIssueValue({ x: 0, y: 8 })).toBe("0, 8");
    expect(formatIssueValue({ x: 1.5, y: 2.12345 })).toBe("1.5, 2.123");
  });

  it("null と undefined は — にする", () => {
    expect(formatIssueValue(null)).toBe("—");
    expect(formatIssueValue(undefined)).toBe("—");
  });

  it("その他のオブジェクトは JSON にする", () => {
    expect(formatIssueValue({ w: 1, h: 2 })).toBe('{"w":1,"h":2}');
    expect(formatIssueValue([1, 2])).toBe("[1,2]");
    expect(formatIssueValue({ x: "a", y: 1 })).toBe('{"x":"a","y":1}');
  });

  it("JSON にできないオブジェクトでも落ちずに文字列を返す", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(formatIssueValue(circular)).toBe("[object Object]");
  });

  it("真偽値は文字列にする", () => {
    expect(formatIssueValue(true)).toBe("true");
  });
});

describe("formatIssueDelta", () => {
  const issue = (kind: DiffIssue["kind"], signal: string, value: number): DiffIssue => ({
    regionId: "r",
    bbox: { x: 0, y: 0, w: 1, h: 1 },
    kind,
    severity: "major",
    evidence: { signal, value, threshold: 0, expected: null, actual: null },
  });

  it.each([
    ["color", "delta_e_2000", 6.8, "ΔE 6.8"],
    ["position", "translation_offset", 8, "8px"],
    ["missing", "presence", 1, "missing"],
    // SSIM のように単位の無い指標は、値だけを出す。
    ["position", "ssim", 0.81234, "0.812"],
    ["typography", "fontWeight", -100, "−100"],
  ] as const)("%s の %s は %d を %s と出す", (kind, signal, value, expected) => {
    expect(formatIssueDelta(issue(kind, signal, value))).toBe(expected);
  });
});
