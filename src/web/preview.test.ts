import { describe, expect, it } from "vitest";
import { previewInfo } from "./preview.ts";

describe("previewInfo", () => {
  it("returns trimmed PR number and title when both are set", () => {
    expect(
      previewInfo({
        VITE_PREVIEW_PR_NUMBER: " 16 ",
        VITE_PREVIEW_PR_TITLE: " Fetch linked page content ",
      }),
    ).toEqual({
      number: "16",
      title: "Fetch linked page content",
    });
  });

  it("returns null when number or title is missing or blank", () => {
    expect(previewInfo({})).toBeNull();
    expect(previewInfo({ VITE_PREVIEW_PR_NUMBER: "16" })).toBeNull();
    expect(previewInfo({ VITE_PREVIEW_PR_TITLE: "Some PR" })).toBeNull();
    expect(
      previewInfo({ VITE_PREVIEW_PR_NUMBER: "  ", VITE_PREVIEW_PR_TITLE: "Some PR" }),
    ).toBeNull();
    expect(previewInfo({ VITE_PREVIEW_PR_NUMBER: "16", VITE_PREVIEW_PR_TITLE: "" })).toBeNull();
  });
});
