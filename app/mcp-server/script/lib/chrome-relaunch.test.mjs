import { describe, expect, it } from "vitest";

import { waitForPackageFocus, waitForProcessExit } from "./chrome-relaunch.mjs";

const fakeTimer = () => {
  let current = 0;
  return {
    now: () => current,
    sleep: (ms) => {
      current += ms;
      return Promise.resolve();
    },
  };
};

describe("waitForProcessExit", () => {
  it("pid が消えるまで待つ", async () => {
    const pids = ["5305", ""];
    const timer = fakeTimer();
    const result = await waitForProcessExit({
      readPid: () => Promise.resolve(pids.shift() ?? ""),
      deadlineMs: 1_000,
      intervalMs: 100,
      ...timer,
    });
    expect(result.stopped).toBe(true);
    expect(result.attempts).toBe(2);
  });

  it("pid が残り続けるなら stopped:false と最後の pid を返す", async () => {
    const timer = fakeTimer();
    const result = await waitForProcessExit({
      readPid: () => Promise.resolve("5305\n"),
      deadlineMs: 300,
      intervalMs: 100,
      ...timer,
    });
    expect(result.stopped).toBe(false);
    expect(result.attempts).toBe(3);
    expect(result.lastPid).toBe("5305");
  });
});

describe("waitForPackageFocus", () => {
  it("launcher から対象 package へ移るまで待つ", async () => {
    const focuses = [
      "mCurrentFocus=Window{1 u0 com.google.android.apps.nexuslauncher/.NexusLauncherActivity}",
      "mCurrentFocus=Window{2 u0 com.android.chrome/org.chromium.chrome.browser.ChromeTabbedActivity}",
    ];
    const timer = fakeTimer();
    const result = await waitForPackageFocus({
      readFocus: () => Promise.resolve(focuses.shift() ?? focuses[0]),
      packageName: "com.android.chrome",
      deadlineMs: 1_000,
      intervalMs: 100,
      ...timer,
    });
    expect(result.focused).toBe(true);
    expect(result.attempts).toBe(2);
  });

  it("対象 package が前へ出ないなら focused:false を返す", async () => {
    const timer = fakeTimer();
    const result = await waitForPackageFocus({
      readFocus: () =>
        Promise.resolve(
          "mCurrentFocus=Window{1 u0 com.google.android.apps.nexuslauncher/.NexusLauncherActivity}",
        ),
      packageName: "com.android.chrome",
      deadlineMs: 300,
      intervalMs: 100,
      ...timer,
    });
    expect(result.focused).toBe(false);
    expect(result.attempts).toBe(3);
    expect(result.lastFocus).toContain("nexuslauncher");
  });
});
