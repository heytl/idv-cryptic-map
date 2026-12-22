export type ChangelogBlock =
  | { type: "paragraph" | "heading"; text: string }
  | { type: "list"; items: string[] };

export interface ChangelogEntry {
  id: string;
  date: string;
  version: string;
  status: string;
  title: string;
  blocks: ChangelogBlock[];
}

export const CHANGELOG_TAGS = ["release", "map", "fix", "notice"] as const;
export type ChangelogTag = (typeof CHANGELOG_TAGS)[number];

export const CHANGELOG_TAG_LABELS: Record<ChangelogTag, string> = {
  release: "正式更新",
  map: "地图更新",
  fix: "问题修复",
  notice: "重要公告",
};

export const CHANGELOG_STATUSES = ["draft", "published"] as const;
export type ChangelogStatus = (typeof CHANGELOG_STATUSES)[number];

export const CHANGELOG_VERSION_MAX = 40;
export const CHANGELOG_TITLE_MAX = 80;
export const CHANGELOG_SUMMARY_MAX = 200;
export const CHANGELOG_CONTENT_MAX = 8000;

export interface PublicChangelogEntry {
  id: number;
  version: string;
  tag: ChangelogTag;
  title: string;
  summary: string;
  content: string;
  blocks: ChangelogBlock[];
  notifyPopup: boolean;
  publishedAt: string;
}

export interface PublicChangelogResponse {
  schemaVersion: 1;
  revision: number;
  latestPopupId: number;
  total: number;
  entries: PublicChangelogEntry[];
}

export interface AdminChangelogItem {
  id: number;
  version: string;
  tag: ChangelogTag;
  title: string;
  summary: string;
  content: string;
  blocks: ChangelogBlock[];
  status: ChangelogStatus;
  notifyPopup: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminChangelogListResponse {
  total: number;
  page: number;
  pageSize: number;
  items: AdminChangelogItem[];
}

export interface ChangelogMutationInput {
  version: string;
  tag?: ChangelogTag;
  title: string;
  summary?: string;
  content: string;
  status?: ChangelogStatus;
  notifyPopup?: boolean;
  publishedAt?: string | null;
}

export function isChangelogTag(value: unknown): value is ChangelogTag {
  return typeof value === "string" && (CHANGELOG_TAGS as readonly string[]).includes(value);
}

export function isChangelogStatus(value: unknown): value is ChangelogStatus {
  return typeof value === "string" && (CHANGELOG_STATUSES as readonly string[]).includes(value);
}

/** Parse restricted plain-text changelog content into safe text blocks; never renders raw HTML. */
export function parseChangelogBlocks(content: string): ChangelogBlock[] {
  const blocks: ChangelogBlock[] = [];
  let separated = true;
  const lines = content
    .replace(/\r\n?/g, "\n")
    .split("\n");
  for (const line of lines) {
    const text = line.trim();
    if (!text) {
      separated = true;
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (/^####\s+/.test(text)) {
      const heading = text.replace(/^####\s+/, "").trim();
      if (heading) blocks.push({ type: "heading", text: heading });
    } else if (/^[-*]\s+/.test(text)) {
      const item = text.replace(/^[-*]\s+/, "").trim();
      if (item) {
        if (last?.type === "list" && !separated) last.items.push(item);
        else blocks.push({ type: "list", items: [item] });
      }
    } else {
      if (last?.type === "paragraph" && !separated) last.text += ` ${text}`;
      else blocks.push({ type: "paragraph", text });
    }
    separated = false;
  }
  return blocks;
}

/** Serialize parsed blocks back into restricted plain-text content for legacy seeding. */
export function serializeChangelogBlocks(blocks: ChangelogBlock[]): string {
  return blocks
    .map((block) => {
      if (block.type === "heading") return `#### ${block.text}`;
      if (block.type === "list") return block.items.map((item) => `- ${item}`).join("\n");
      return block.text;
    })
    .join("\n\n");
}

/** Convert legacy docs/CHANGELOG.md entries into silent published seed records (notifyPopup = false). */
export function legacyEntriesToSeedInputs(markdown: string): ChangelogMutationInput[] {
  const parsed = parseChangelog(markdown);
  // 按时间从早到晚导入，保证自增 ID 与历史时间顺序一致。
  return [...parsed].reverse().map((entry) => ({
    version: entry.version,
    tag: entry.title.includes("修复") ? "fix" : entry.title.includes("地图") ? "map" : "release",
    title: entry.title,
    summary: "",
    content: serializeChangelogBlocks(entry.blocks),
    status: "published",
    notifyPopup: false,
    publishedAt: `${entry.date}T00:00:00.000Z`,
  }));
}

export function isPublicChangelogResponse(value: unknown): value is PublicChangelogResponse {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (
    v.schemaVersion !== 1 ||
    typeof v.revision !== "number" ||
    typeof v.latestPopupId !== "number" ||
    typeof v.total !== "number" ||
    !Array.isArray(v.entries)
  ) {
    return false;
  }
  return v.entries.every((item) => {
    if (!item || typeof item !== "object") return false;
    const e = item as Record<string, unknown>;
    return (
      typeof e.id === "number" &&
      typeof e.version === "string" &&
      isChangelogTag(e.tag) &&
      typeof e.title === "string" &&
      typeof e.summary === "string" &&
      typeof e.content === "string" &&
      Array.isArray(e.blocks) &&
      typeof e.notifyPopup === "boolean" &&
      typeof e.publishedAt === "string"
    );
  });
}

/** Parse the documented changelog format into text blocks; never render raw HTML. */
export function parseChangelog(markdown: string): ChangelogEntry[] {
  const entries: ChangelogEntry[] = [];
  let current: ChangelogEntry | undefined;
  let separated = true;
  const lines = markdown
    .replace(/\r\n?/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ""))
    .split("\n");
  for (const [index, line] of lines.entries()) {
    const text = line.trim();
    const fail = (reason: string): never => {
      throw new Error(`CHANGELOG.md 第 ${index + 1} 行：${reason}`);
    };
    if (!text) {
      separated = true;
      continue;
    }
    if (/^#\s/.test(text) && !current) continue;
    if (/^##\s/.test(text)) {
      const fields = text
        .slice(3)
        .split("|")
        .map((value) => value.trim());
      const [date, version, status] = fields;
      if (
        fields.length !== 3 ||
        !date ||
        !version ||
        !status ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date
      ) {
        fail(
          "记录标题应为「## YYYY-MM-DD | 版本号 | 发布状态」，日期必须有效。",
        );
      }
      current = {
        id: `${date}-${version}`,
        date: date!,
        version: version!,
        status: status!,
        title: "",
        blocks: [],
      };
      entries.push(current);
      separated = true;
      continue;
    }
    if (!current) fail("内容需放在一条更新记录中。");
    const entry = current!;
    if (/^###\s/.test(text)) {
      if (entry.title || entry.blocks.length)
        fail("每条记录仅使用一个 ### 更新标题。");
      entry.title = text.slice(4).trim();
      separated = true;
      continue;
    }
    if (!entry.title) fail("请先填写 ### 更新标题。");
    const last = entry.blocks[entry.blocks.length - 1];
    if (/^####\s/.test(text)) {
      entry.blocks.push({ type: "heading", text: text.slice(5).trim() });
    } else if (/^[-*]\s/.test(text)) {
      const item = text.slice(2).trim();
      if (last?.type === "list" && !separated) last.items.push(item);
      else entry.blocks.push({ type: "list", items: [item] });
    } else {
      if (/^#/.test(text)) fail("正文小标题使用 ####。");
      if (last?.type === "paragraph" && !separated) last.text += ` ${text}`;
      else entry.blocks.push({ type: "paragraph", text });
    }
    separated = false;
  }
  const ids = new Set<string>();
  for (const entry of entries) {
    if (
      !entry.title ||
      !entry.blocks.some((block) => block.type !== "heading")
    ) {
      throw new Error(`CHANGELOG.md：${entry.id} 缺少更新标题或正文。`);
    }
    if (ids.has(entry.id))
      throw new Error(`CHANGELOG.md：日期与版本重复 ${entry.id}。`);
    ids.add(entry.id);
  }
  return entries.sort((a, b) => b.date.localeCompare(a.date));
}
