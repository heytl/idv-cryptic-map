import { describe, expect, it } from "vitest";
import {
  CHANGELOG_TAGS,
  FEEDBACK_CATEGORIES,
  FEEDBACK_STATUSES,
  isPublicChangelogResponse,
  legacyEntriesToSeedInputs,
  parseChangelogBlocks,
  sanitizeSameOriginPath,
} from "./index";

describe("shared changelog & feedback protocol", () => {
  it("parses restricted plain-text changelog blocks without HTML interpretation", () => {
    const blocks = parseChangelogBlocks(
      "第一段说明\n补充一行\n\n#### 细节更新\n- 第一条改进\n- 第二条改进\n\n<b>纯文本</b>",
    );
    expect(blocks).toEqual([
      { type: "paragraph", text: "第一段说明 补充一行" },
      { type: "heading", text: "细节更新" },
      { type: "list", items: ["第一条改进", "第二条改进"] },
      { type: "paragraph", text: "<b>纯文本</b>" },
    ]);
  });

  it("converts legacy markdown changelog entries into silent published seed inputs in ascending order", () => {
    const sample = `# 更新日志

## 2026-11-03 | V3.1.0 | 待发布

### 地图难度与入口配置

- 新功能 A

## 2026-08-23 | V2.1.0 | 历史正式版

### 多模式与地下室攻略

- 旧功能 B
`;
    const seedInputs = legacyEntriesToSeedInputs(sample);
    expect(seedInputs).toHaveLength(2);
    expect(seedInputs.every((item) => item.notifyPopup === false && item.status === "published")).toBe(true);
    expect(seedInputs[0]?.version).toBe("V2.1.0");
    expect(seedInputs[1]?.version).toBe("V3.1.0");
  });

  it("validates PublicChangelogResponse and exposes expected enums", () => {
    expect(CHANGELOG_TAGS).toEqual(["release", "map", "fix", "notice"]);
    expect(FEEDBACK_CATEGORIES).toEqual([
      "map_error",
      "entrance_error",
      "bug",
      "suggestion",
      "other",
    ]);
    expect(FEEDBACK_STATUSES).toEqual(["open", "in_progress", "resolved", "ignored"]);
    expect(
      isPublicChangelogResponse({
        schemaVersion: 1,
        revision: 2,
        latestPopupId: 5,
        total: 1,
        entries: [
          {
            id: 5,
            version: "V6.2.0",
            tag: "release",
            title: "更新日志重构",
            summary: "支持后台动态发布",
            content: "- 新增更新日志后台管理",
            blocks: [{ type: "list", items: ["新增更新日志后台管理"] }],
            notifyPopup: true,
            publishedAt: "2026-12-22T06:00:00.000Z",
          },
        ],
      }),
    ).toBe(true);
    expect(isPublicChangelogResponse({ schemaVersion: 2 })).toBe(false);
  });

  it("only allows single-leading-slash same-origin paths in sanitizeSameOriginPath", () => {
    expect(sanitizeSameOriginPath("/")).toBe("/");
    expect(sanitizeSameOriginPath("/S1/1/12")).toBe("/S1/1/12");
    expect(sanitizeSameOriginPath("/about")).toBe("/about");
    expect(sanitizeSameOriginPath("/changelog?tab=all")).toBe("/changelog?tab=all");

    // 严格拒绝外域、协议相对、反斜杠绕过、协议头、空白与控制字符
    for (const bad of [
      "",
      "   ",
      "about",
      "https://evil.example/phish",
      "http://evil.example/phish",
      "//evil.example/phish",
      "///evil.example/phish",
      "/\\evil.example/phish",
      "javascript:alert(1)",
      "/javascript:alert(1)",
      "/ok\nhttps://evil.example",
      "/has space",
      "/foo://bar",
      `/${"a".repeat(300)}`,
    ]) {
      expect(sanitizeSameOriginPath(bad), `should reject ${JSON.stringify(bad)}`).toBeUndefined();
    }
  });
});
