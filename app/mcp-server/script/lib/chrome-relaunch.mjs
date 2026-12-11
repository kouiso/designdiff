// Chrome の再起動は force-stop の完了を待たないと、端末が package の停止中に
// start を落として launcher のまま残ることがある。画面だけでなく process と
// focus を別々に待つための小さい判定に分ける。

export const waitForProcessExit = async ({
  readPid,
  deadlineMs = 5_000,
  intervalMs = 200,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) => {
  const deadline = now() + deadlineMs;
  let attempts = 0;
  let lastPid = null;
  while (now() < deadline) {
    attempts += 1;
    const rawPid = await readPid();
    lastPid = rawPid.trim() || null;
    if (lastPid === null) return { stopped: true, attempts, lastPid };
    await sleep(intervalMs);
  }
  return { stopped: false, attempts, lastPid };
};

export const waitForPackageFocus = async ({
  readFocus,
  packageName,
  deadlineMs = 10_000,
  intervalMs = 500,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) => {
  const deadline = now() + deadlineMs;
  let attempts = 0;
  let lastFocus = null;
  while (now() < deadline) {
    attempts += 1;
    lastFocus = await readFocus();
    if (lastFocus?.includes(packageName)) return { focused: true, attempts, lastFocus };
    await sleep(intervalMs);
  }
  return { focused: false, attempts, lastFocus };
};
