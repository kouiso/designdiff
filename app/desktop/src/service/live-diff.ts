import type { CompareDesignResult } from "@figdiff/shared";

import { compareImages } from "@/service/image-compare";
import { useSettingStore } from "@/store/setting-store";

export interface ComputeLiveDiffOptions {
  designImageBase64: string;
  screenshotBase64: string;
  measureScale?: boolean;
}

const withPngDataUrl = (base64: string): string => {
  if (base64.startsWith("data:image/")) return base64;
  return `data:image/png;base64,${base64}`;
};

export async function computeLiveDiff(
  options: ComputeLiveDiffOptions,
): Promise<CompareDesignResult & { diffImageBase64?: string }> {
  return compareImages({
    designImage: withPngDataUrl(options.designImageBase64),
    screenshotImage: withPngDataUrl(options.screenshotBase64),
    threshold: useSettingStore.getState().defaultThreshold,
    ...(options.measureScale === undefined ? {} : { measureScale: options.measureScale }),
  });
}
