import { readFileSync } from "node:fs";
import { defineConfig, loadEnv, type ProxyOptions } from "vite";
import vue from "@vitejs/plugin-vue";

// 后台构建到 apps/web/dist/admin，随同一个 Worker 的静态资源一起部署（挂 /admin 路径）。
// 根 build 脚本保证顺序：先 web（会清空 dist）后 admin。
export default defineConfig(({ mode }) => {
  const target = loadEnv(mode, process.cwd(), "").ADMIN_PROXY_TARGET || "http://127.0.0.1:8787";
  const proxy: ProxyOptions = {
    target,
    changeOrigin: true,
    configure(server) {
      server.on("proxyReq", (proxyReq, req) => {
        // 仅转发同源浏览器请求，保留后端的跨站请求防护。
        if (req.headers.origin === `http://${req.headers.host}`) proxyReq.setHeader("Origin", new URL(target).origin);
      });
    },
  };
  const loginProxy: ProxyOptions = {
    ...proxy,
    selfHandleResponse: true,
    configure(server, options) {
      proxy.configure?.(server, options);
      server.on("proxyRes", (upstream, req, res) => {
        const status = upstream.statusCode ?? 502;
        const headers = { ...upstream.headers };
        const policy = headers["content-security-policy"];
        const nonce = typeof policy === "string" ? policy.match(/'nonce-([A-Za-z0-9+/=]+)'/)?.[1] : undefined;
        // 由目标后端判断登录状态，本地仅替换正常的登录页模板。
        if (req.method === "GET" && status === 200 && nonce && headers["content-type"]?.startsWith("text/html")) {
          let template: string | undefined;
          try {
            template = readFileSync(new URL("../../deploy/login.html", import.meta.url), "utf8");
          } catch {
            // 本地模板暂不可读时，继续使用目标后端的登录页。
          }
          if (template) {
            const html = template.replaceAll("__NONCE__", nonce).replace("__ERROR__", "").replace("__REMEMBER__", "");
            delete headers["content-encoding"];
            delete headers["transfer-encoding"];
            delete headers.etag;
            headers["content-length"] = String(Buffer.byteLength(html));
            upstream.resume();
            res.writeHead(status, headers).end(html);
            return;
          }
        }
        res.writeHead(status, headers);
        upstream.pipe(res);
      });
    },
  };
  return {
  base: "/admin/",
  plugins: [vue()],
  build: {
    outDir: "../web/dist/admin",
    emptyOutDir: true,
  },
  server: {
    proxy: {
      "/api": proxy,
      "/r2": proxy,
      "/auth": proxy,
      "^/admin/login(?:\\?.*)?$": loginProxy,
    },
  },
  };
});
