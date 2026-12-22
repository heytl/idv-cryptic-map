import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseChangelog } from "../packages/shared/src/index";
import { LEGACY_CHANGELOG_MARKDOWN } from "../packages/server/src/legacy-changelog-data";
import worker from "./index";
import type { Env } from "./types";

function createTestD1(db: DatabaseSync) {
  function prepare(sql: string) {
    let values: unknown[] = [];
    return {
      bind(...args: unknown[]) {
        values = args;
        return this;
      },
      async all() {
        return { results: db.prepare(sql).all(...(values as any[])) };
      },
      async run() {
        const res = db.prepare(sql).run(...(values as any[]));
        return {
          results: [],
          meta: {
            changes: Number(res.changes ?? 0),
            last_row_id: Number(res.lastInsertRowid ?? 0),
          },
        };
      },
      execute() {
        return /^\s*SELECT/i.test(sql) || /\bRETURNING\b/i.test(sql)
          ? { results: db.prepare(sql).all(...(values as any[])) }
          : { results: [], ...db.prepare(sql).run(...(values as any[])) };
      },
    };
  }
  return {
    prepare,
    batch: async (stmts: ReturnType<typeof prepare>[]) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = stmts.map((s) => s.execute());
        db.exec("COMMIT");
        return result;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  } as unknown as D1Database;
}

let db: DatabaseSync;
let env: Env;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const file of [
    "0001_statistics.sql",
    "0002_visit_client.sql",
    "0003_changelog_and_feedback.sql",
  ]) {
    db.exec(readFileSync(new URL(`./migrations/${file}`, import.meta.url), "utf8"));
  }
  env = {
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) } as unknown as Fetcher,
    STATS: createTestD1(db),
    DEV_DISABLE_AUTH: "1",
    TELEMETRY_ORIGIN: "https://maps.example",
  };
});

afterEach(() => db.close());

async function req(path: string, init?: RequestInit, overrideEnv?: Partial<Env>) {
  return worker.fetch(new Request(`https://maps.example${path}`, init), {
    ...env,
    ...overrideEnv,
  });
}

describe("changelog public & admin API", () => {
  it("serves /changelog.json with strong ETag, 304 support and full admin lifecycle", async () => {
    const initial = await req("/changelog.json");
    expect(initial.status).toBe(200);
    expect(initial.headers.get("Cache-Control")).toBe("no-cache, must-revalidate");
    expect(initial.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const initialEtag = initial.headers.get("ETag");
    expect(initialEtag).toBe('"changelog-v1-0"');
    const initialJson = (await initial.json()) as any;
    expect(initialJson).toMatchObject({
      schemaVersion: 1,
      revision: 0,
      latestPopupId: 0,
      total: 0,
      entries: [],
    });

    const notModified = await req("/changelog.json", {
      headers: { "If-None-Match": initialEtag! },
    });
    expect(notModified.status).toBe(304);

    // 鉴权门禁校验（关闭 DEV_DISABLE_AUTH 且无 Access 凭据应返回 401）
    const unauth = await req("/api/admin/v4/changelogs", undefined, {
      DEV_DISABLE_AUTH: "",
    });
    expect(unauth.status).toBe(401);

    // 创建草稿：不进入公开接口且不递增 revision
    const createdDraft = await req("/api/admin/v4/changelogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        version: "V6.2.0",
        tag: "release",
        title: "更新日志重构与反馈系统上线",
        summary: "支持后台动态发布更新日志。",
        content: "- 支持动态更新日志\n- 新增全站反馈入口",
        status: "draft",
        notifyPopup: true,
      }),
    });
    expect(createdDraft.status).toBe(201);
    const draft = (await createdDraft.json()) as any;
    expect(draft.status).toBe("draft");

    const stillEmpty = await req("/changelog.json");
    expect(stillEmpty.headers.get("ETag")).toBe('"changelog-v1-0"');
    expect(((await stillEmpty.json()) as any).entries).toHaveLength(0);

    // 发布草稿：公开可见、revision 递增、ETag 变化、latestPopupId 更新
    const publishedRes = await req(`/api/admin/v4/changelogs/${draft.id}/publish`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notifyPopup: true }),
    });
    expect(publishedRes.status).toBe(200);
    const pubJson = await (await req("/changelog.json")).json() as any;
    expect(pubJson.revision).toBe(1);
    expect(pubJson.latestPopupId).toBe(draft.id);
    expect(pubJson.entries).toHaveLength(1);
    expect(pubJson.entries[0].blocks).toEqual([
      { type: "list", items: ["支持动态更新日志", "新增全站反馈入口"] },
    ]);

    // 撤回为草稿：公开接口立即消失，revision 继续递增
    const unpubRes = await req(`/api/admin/v4/changelogs/${draft.id}/unpublish`, {
      method: "POST",
    });
    expect(unpubRes.status).toBe(200);
    const afterUnpub = await (await req("/changelog.json")).json() as any;
    expect(afterUnpub.revision).toBe(2);
    expect(afterUnpub.latestPopupId).toBe(0);
    expect(afterUnpub.entries).toHaveLength(0);

    // 删除记录
    const delRes = await req(`/api/admin/v4/changelogs/${draft.id}`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
  });

  it("seeds 6 legacy changelog entries silently with notifyPopup=false once", async () => {
    const docMarkdown = readFileSync(
      new URL("../docs/CHANGELOG.md", import.meta.url),
      "utf8",
    );
    expect(parseChangelog(LEGACY_CHANGELOG_MARKDOWN)).toEqual(parseChangelog(docMarkdown));

    const seedRes = await req("/api/admin/v4/changelogs/seed-legacy", {
      method: "POST",
    });
    expect(seedRes.status).toBe(201);
    expect(await seedRes.json()).toEqual({ imported: 6 });

    const pub = (await (await req("/changelog.json")).json()) as any;
    expect(pub.total).toBe(6);
    expect(pub.latestPopupId).toBe(0);
    expect(pub.entries.every((e: any) => e.notifyPopup === false)).toBe(true);

    // 非空时禁止重复导入
    const secondSeed = await req("/api/admin/v4/changelogs/seed-legacy", {
      method: "POST",
    });
    expect(secondSeed.status).toBe(409);
  });
});
