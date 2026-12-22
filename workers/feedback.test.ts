import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worker from "./index";
import { D1Feedback } from "./cloudflare";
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

async function postFeedback(
  payload: Record<string, unknown>,
  headers: Record<string, string> = {},
  overrideEnv?: Partial<Env>,
) {
  return worker.fetch(
    new Request("https://maps.example/feedback", {
      method: "POST",
      headers: {
        Origin: "https://maps.example",
        "Content-Type": "application/json",
        "CF-Connecting-IP": "203.0.113.42",
        "User-Agent": "TestBrowser/1.0",
        ...headers,
      },
      body: JSON.stringify(payload),
    }),
    { ...env, ...overrideEnv },
  );
}

describe("feedback submission, anti-abuse & admin workflow", () => {
  it("enforces strict same-origin, honeypot, open duration, dedupe, token rate limit and hashed IP", async () => {
    const validBody = {
      category: "map_error",
      content: "厄运之女噩梦模式2楼右上角路线标注偏向左侧一格，请核实修正。",
      contact: "tester@example.com",
      openedDurationMs: 4200,
      clientToken: "abcdef1234567890abcdef1234567890",
      context: {
        pageType: "strategy",
        gameMapId: "lady-of-doom",
        gameMapName: "厄运之女",
        mode: "nightmare",
        modeLabel: "噩梦",
        layoutId: 12,
        layoutName: "左-Y门",
        shortPath: "/S1/1/12",
        floor: "f2",
        floorLabel: "2楼",
        routeName: "路线A",
      },
      clientMeta: {
        viewportWidth: 1440,
        viewportHeight: 940,
        dpr: 2,
        orientation: "landscape",
        isStandalonePwa: false,
        mapsDataVersion: 42,
      },
    };

    // 跨站与无 Origin 拒绝
    expect((await postFeedback(validBody, { Origin: "https://evil.example" })).status).toBe(403);
    const noOrigin = await worker.fetch(
      new Request("https://maps.example/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validBody),
      }),
      env,
    );
    expect(noOrigin.status).toBe(403);

    // 蜜罐与过快提交拒绝
    expect((await postFeedback({ ...validBody, website: "https://spam.invalid" })).status).toBe(400);
    expect((await postFeedback({ ...validBody, openedDurationMs: 300 })).status).toBe(400);

    // 过短内容拒绝
    expect((await postFeedback({ ...validBody, content: "太短了" })).status).toBe(400);

    // 正常提交 201
    const ok = await postFeedback(validBody);
    expect(ok.status).toBe(201);
    expect(ok.headers.get("Cache-Control")).toBe("no-store");
    expect(ok.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const receipt = (await ok.json()) as any;
    expect(receipt).toMatchObject({ id: 1, status: "open" });

    // 验证数据库绝不存明文 IP
    const row = db.prepare("SELECT ip_hash, content_hash FROM feedback_items WHERE id = 1").get() as any;
    expect(row.ip_hash).toMatch(/^[a-f0-9]{16}$/);
    expect(row.ip_hash).not.toContain("203.0.113.42");

    // 10 分钟内相同内容去重 429
    const dup = await postFeedback(validBody);
    expect(dup.status).toBe(429);
    expect(((await dup.json()) as any).error).toBe("duplicate_feedback");

    // 单 clientToken 10 分钟最多 3 条
    expect((await postFeedback({ ...validBody, content: "第二条不同内容的有效反馈说明信息。" })).status).toBe(201);
    expect((await postFeedback({ ...validBody, content: "第三条不同内容的有效反馈说明信息。" })).status).toBe(201);
    const fourth = await postFeedback({ ...validBody, content: "第四条不同内容的有效反馈说明信息。" });
    expect(fourth.status).toBe(429);

    // 独立突发限流器 FEEDBACK_LIMITER 生效
    const burstBlocked = await postFeedback(
      { ...validBody, clientToken: "zzzzzzzzzzzzzzzz1111111111111111", content: "另一客户端提交的有效测试建议内容。" },
      {},
      { FEEDBACK_LIMITER: { limit: async () => ({ success: false }) } },
    );
    expect(burstBlocked.status).toBe(429);
  });

  it("supports admin summary, filtering, status transitions, deletion and 180-day pruning", async () => {
    const create = await postFeedback({
      category: "suggestion",
      content: "希望首页能够增加快捷键支持并优化整体导航体验。",
      openedDurationMs: 2500,
      context: { pageType: "catalog", pageUrl: "/" },
    });
    expect(create.status).toBe(201);
    const { id } = (await create.json()) as { id: number };

    const summaryRes = await worker.fetch(
      new Request("https://maps.example/api/admin/v4/feedback/summary"),
      env,
    );
    expect(await summaryRes.json()).toEqual({ openCount: 1, inProgressCount: 0, total: 1 });

    // 状态流转到 resolved 写入 handledAt
    const patchRes = await worker.fetch(
      new Request(`https://maps.example/api/admin/v4/feedback/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "resolved", adminNote: "已纳入优化计划" }),
      }),
      env,
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as any;
    expect(patched.status).toBe("resolved");
    expect(patched.adminNote).toBe("已纳入优化计划");
    expect(patched.handledAt).toBeTruthy();

    // 插入一条 200 天前已解决工单和一条 200 天前仍为 open 的工单，验证 prune 仅清闭环过期工单
    const oldDate = "2026-01-01T00:00:00.000Z";
    db.prepare(
      `INSERT INTO feedback_items (category, content, status, created_at, updated_at, handled_at)
       VALUES ('bug', '很久以前的已解决工单测试内容', 'resolved', ?, ?, ?),
              ('bug', '很久以前的未处理工单测试内容', 'open', ?, ?, NULL)`,
    ).run(oldDate, oldDate, oldDate, oldDate, oldDate);

    await new D1Feedback(env.STATS!).prune("2026-06-01T00:00:00.000Z", "2026-11-01");
    const listRes = await worker.fetch(
      new Request("https://maps.example/api/admin/v4/feedback"),
      env,
    );
    const list = (await listRes.json()) as any;
    expect(list.total).toBe(2);
    expect(list.items.some((x: any) => x.content.includes("未处理工单"))).toBe(true);
    expect(list.items.some((x: any) => x.content.includes("已解决工单"))).toBe(false);

    // 删除工单
    const delRes = await worker.fetch(
      new Request(`https://maps.example/api/admin/v4/feedback/${id}`, { method: "DELETE" }),
      env,
    );
    expect(delRes.status).toBe(200);
  });

  it("strips external, protocol-relative and malformed URLs from context.shortPath and context.pageUrl", async () => {
    const res = await postFeedback({
      category: "bug",
      content: "测试提交携带恶意外部链接和协议相对链接的反馈上下文过滤。",
      openedDurationMs: 2500,
      context: {
        pageType: "strategy",
        shortPath: "//evil.example/fake-short",
        pageUrl: "https://phishing.example/login",
      },
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: number };

    const listRes = await worker.fetch(
      new Request("https://maps.example/api/admin/v4/feedback"),
      env,
    );
    const list = (await listRes.json()) as any;
    const item = list.items.find((x: any) => x.id === id);
    expect(item).toBeTruthy();
    expect(item.context.shortPath).toBeUndefined();
    expect(item.context.pageUrl).toBeUndefined();

    // 反斜杠与控制字符也应被拒绝，仅合法单斜杠站内路径被保留
    const res2 = await postFeedback({
      category: "bug",
      content: "测试提交反斜杠绕过短链与合法站内相对路径的差异处理结果。",
      openedDurationMs: 2500,
      context: {
        pageType: "strategy",
        shortPath: "/\\evil.example",
        pageUrl: "/S1/1/12",
      },
    });
    expect(res2.status).toBe(201);
    const { id: id2 } = (await res2.json()) as { id: number };
    const list2 = (await (
      await worker.fetch(new Request("https://maps.example/api/admin/v4/feedback"), env)
    ).json()) as any;
    const item2 = list2.items.find((x: any) => x.id === id2);
    expect(item2.context.shortPath).toBeUndefined();
    expect(item2.context.pageUrl).toBe("/S1/1/12");
  });
});
