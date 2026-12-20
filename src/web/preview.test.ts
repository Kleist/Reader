import { describe, expect, it } from "vitest";
import { commitInfo, previewInfo } from "./preview.ts";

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

describe("commitInfo", () => {
  it("returns short SHA and GitHub commit link for a valid SHA", () => {
    const sha = "A2559408D4E13E0D382C9E73D04217CAB929E72D";
    expect(commitInfo({ VITE_COMMIT_SHA: ` ${sha} ` })).toEqual({
      sha: sha.toLowerCase(),
      shortSha: "a255940",
      url: `https://github.com/Kleist/Reader/commit/${sha.toLowerCase()}`,
    });
  });

  it("returns null when SHA is missing or not a valid hex commit SHA", () => {
    expect(commitInfo({})).toBeNull();
    expect(commitInfo({ VITE_COMMIT_SHA: "" })).toBeNull();
    expect(commitInfo({ VITE_COMMIT_SHA: "abc123" })).toBeNull();
    expect(commitInfo({ VITE_COMMIT_SHA: "not-a-sha" })).toBeNull();
  });
});
