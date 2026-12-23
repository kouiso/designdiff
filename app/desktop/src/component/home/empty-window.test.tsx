import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EmptyWindow } from "./empty-window";

afterEach(cleanup);

describe("EmptyWindow", () => {
  it("開いているプロジェクトが無いことと、開き方を案内する", () => {
    render(<EmptyWindow onOpenProject={vi.fn()} />);

    expect(
      screen.getByRole("heading", { name: "開いているプロジェクトがありません" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("empty-window")).toHaveTextContent(
      "上部の ＋ から、または下のボタンでプロジェクトを開きます。",
    );
  });

  it("ボタンを押すとプロジェクトを開く操作を呼ぶ", () => {
    const onOpenProject = vi.fn();
    render(<EmptyWindow onOpenProject={onOpenProject} />);

    fireEvent.click(screen.getByRole("button", { name: "プロジェクトを開く" }));

    expect(onOpenProject).toHaveBeenCalledOnce();
  });
});
