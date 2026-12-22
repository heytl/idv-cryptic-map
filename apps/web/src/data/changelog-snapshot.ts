import type { PublicChangelogEntry } from "@idv-map/shared";
import { changelog } from "./changelog";

/** 构建期内置兜底日志快照（小红书小工具构建时会被替换为正式站最新公开快照）。 */
export const fallbackChangelogEntries: PublicChangelogEntry[] = changelog.map(
  (entry, index, all) => ({
    id: all.length - index,
    version: entry.version,
    tag: entry.title.includes("修复")
      ? "fix"
      : entry.title.includes("地图")
        ? "map"
        : "release",
    title: entry.title,
    summary: "",
    content: entry.blocks
      .map((block) =>
        block.type === "heading"
          ? `#### ${block.text}`
          : block.type === "list"
            ? block.items.map((item) => `- ${item}`).join("\n")
            : block.text,
      )
      .join("\n\n"),
    blocks: entry.blocks,
    notifyPopup: false,
    publishedAt: `${entry.date}T00:00:00.000Z`,
  }),
);
