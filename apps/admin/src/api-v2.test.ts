import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./http";
import { request, uploadImageV2 } from "./api-v2";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api-v2 error handling", () => {
  it.each([
    ["invalid_svg", "文件不是有效的地图矢量图，请重新从工具导出后上传"],
    ["unsafe_svg", "文件包含不受支持的内容（如脚本或外部链接），已被安全拦截，请使用地图工具重新导出"],
    ["svg_too_large", "地图文件体积过大，请精简后重试"],
    ["svg_too_complex", "地图元素过于复杂，请重新导出后再试"],
    ["unsupported_media_type", "不支持的文件格式，请上传 SVG 或常见图片格式"],
    ["noncanonical_svg", "地图矢量图内容未通过规范校验，请重新上传"],
    ["asset_key_checksum_mismatch", "地图文件校验信息不一致，请重新上传"],
  ])("uses readable copy for %s even with a server detail", async (code, message) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: code, detail: "internal detail" }, { status: 400 })));
    await expect(request("/api/admin/v4/images")).rejects.toMatchObject({ code, message });
  });
  it("translates real worker machine error codes while preserving the original error code", async () => {
    for (const [rawCode, status, expectedText] of [
      ["invalid_webp", 400, "WebP"],
      ["backup_not_found", 404, "历史存档"],
      ["internal_error", 500, "服务端暂时异常"],
    ] as const) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ error: rawCode }), { status })),
      );
      await expect(request("/api/admin/v4/test")).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(ApiError);
        const apiErr = err as ApiError;
        expect(apiErr.code).toBe(rawCode);
        expect(apiErr.message).toContain(expectedText);
        return true;
      });
    }
  });

  it("prefers actionable server detail while retaining machine error code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: "invalid_publication",
              detail: "布局 1：缺少全图",
            }),
            { status: 400 },
          ),
      ),
    );
    await expect(request("/api/admin/v4/maps")).rejects.toSatisfy((err: unknown) => {
      const apiErr = err as ApiError;
      expect(apiErr.code).toBe("invalid_publication");
      expect(apiErr.message).toBe("布局 1：缺少全图");
      return true;
    });
  });

  it("falls back to HTTP status text for unknown machine codes without hiding fixture codes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "some_unknown_machine_code" }), {
            status: 502,
          }),
      ),
    );
    await expect(request("/api/admin/v4/maps")).rejects.toSatisfy((err: unknown) => {
      const apiErr = err as ApiError;
      expect(apiErr.code).toBe("some_unknown_machine_code");
      expect(apiErr.message).toBe("网关暂时无法响应，请稍后重试");
      return true;
    });

    for (const fixtureCode of ["fixture_save_failure", "fixture_upload_failure"]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(JSON.stringify({ error: fixtureCode }), { status: 500 }),
        ),
      );
      await expect(request("/api/admin/v4/maps")).rejects.toSatisfy((err: unknown) => {
        const apiErr = err as ApiError;
        expect(apiErr.code).toBe(fixtureCode);
        expect(apiErr.message).toBe(fixtureCode);
        return true;
      });
    }
  });

  it("turns network errors into friendly Chinese messages with network_error code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(request("/api/admin/v4/maps")).rejects.toSatisfy((err: unknown) => {
      const apiErr = err as ApiError;
      expect(apiErr.status).toBe(0);
      expect(apiErr.code).toBe("network_error");
      expect(apiErr.message).toContain("网络连接失败");
      return true;
    });
  });

  it("masks technical auth configuration details and ignores prototype keys", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: "access_not_configured",
              detail: "请先完成 Phase 2.0：配置 ACCESS_TEAM_DOMAIN 与 ACCESS_AUD",
            }),
            { status: 503 },
          ),
      ),
    );
    await expect(request("/api/admin/v4/maps")).rejects.toSatisfy((err: unknown) => {
      const apiErr = err as ApiError;
      expect(apiErr.code).toBe("access_not_configured");
      expect(apiErr.message).toBe("登录认证尚未配置完成，请检查服务端配置");
      return true;
    });

    for (const protoKey of ["constructor", "toString", "valueOf"]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(JSON.stringify({ error: protoKey }), { status: 500 }),
        ),
      );
      await expect(request("/api/admin/v4/maps")).rejects.toSatisfy((err: unknown) => {
        const apiErr = err as ApiError;
        expect(apiErr.code).toBe(protoKey);
        expect(apiErr.message).toBe("服务端暂时异常，请稍后重试");
        return true;
      });
    }
  });

  it("returns friendly ApiError when HTTP 200 response returns HTML or malformed JSON", async () => {
    const events: string[] = [];
    vi.stubGlobal("window", {
      dispatchEvent: (e: Event) => {
        events.push(e.type);
        return true;
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<!doctype html><html><body>Login</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
      ),
    );
    await expect(request("/api/admin/v4/maps")).rejects.toSatisfy((err: unknown) => {
      const apiErr = err as ApiError;
      expect(apiErr.code).toBe("invalid_response");
      expect(apiErr.message).toContain("登录状态");
      return true;
    });
    expect(events).toContain("admin-session-expired");

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("{not valid json", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    await expect(request("/api/admin/v4/maps")).rejects.toSatisfy((err: unknown) => {
      const apiErr = err as ApiError;
      expect(apiErr.code).toBe("invalid_response");
      expect(apiErr.message).toBe("服务返回的数据格式异常，请刷新页面后重试");
      return true;
    });
  });
});

describe("uploadImageV2", () => {
  it.each([
    ["route", new Blob(["<svg/>"], { type: "image/svg+xml" }), "route.svg"],
    ["fullVertical", new File(["<svg/>"], "all_vertical.SVG"), "fullVertical.svg"],
    ["entranceThumb", new Blob(["image"], { type: "image/webp" }), "entranceThumb.webp"],
  ] as const)("sends %s with the correct filename", async (kind, file, name) => {
    const result = { asset: { key: name }, url: "/r2/" + name };
    const fetchSpy = vi.fn(async (_: string, options?: RequestInit) => {
      const form = options?.body as FormData;
      expect(options?.method).toBe("POST");
      expect(form.get("kind")).toBe(kind);
      expect(form.get("file")).toMatchObject({ name, size: file.size, type: file.type });
      return Response.json(result);
    });
    vi.stubGlobal("fetch", fetchSpy);
    await expect(uploadImageV2(kind, file)).resolves.toEqual(result);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });
});
