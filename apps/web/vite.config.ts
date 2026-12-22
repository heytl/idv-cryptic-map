import { readFileSync } from "node:fs";
import { CONTENT_IMAGE_URL_PATTERN } from '../../packages/shared/src/media-paths.mjs';
import { appendixPath, retiredPath, shortLayoutPath } from "../../deploy/static-assets.mjs";
import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import { VitePWA } from "vite-plugin-pwa";

function navigationAssets(): Plugin {
  return {
    name: "navigation-assets",
    apply: "build",
    generateBundle() {
      const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
      this.emitFile({ type: "asset", fileName: "assets/font-shards/OFL.txt", source: read("src/assets/font-shards/OFL.txt") });
      this.emitFile({ type: "asset", fileName: "sw-update.js", source: read("sw-update.js").replace(
        "// document-paths", `const retiredPath = ${retiredPath};\nconst appendixPath = ${appendixPath};\nconst shortLayoutPath = ${shortLayoutPath};`,
      ) });
      this.emitFile({ type: "asset", fileName: "404.html", source: read("404.html").replace(
        "<!-- retired-document-fallback -->", `<script>if (${retiredPath}.test(location.pathname)) location.replace("/");</script>`,
      ) });
    },
  };
}

export default defineConfig({
  plugins: [
    vue(),
    navigationAssets(),
    VitePWA({
      // Register immediately, and migrate already-controlled legacy tabs too.
      registerType: "autoUpdate",
      injectRegister: false,
      devOptions: {
        enabled: true, // 允许在 pnpm dev 开发模式下调试 PWA 和 Service Worker
      },
      manifest: {
        name: "加页手记解密手册",
        short_name: "加页手记",
        description: "第五人格“加页手记”多地图、多模式解密攻略手册",
        lang: "zh-CN",
        theme_color: "#1a1410",
        background_color: "#1a1410",
        display: "standalone",
        icons: [
          { src: "pwa-192.png", sizes: "192x192", type: "image/png" },
          {
            src: "pwa-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable",
          },
        ],
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        importScripts: ["/sw-update.js"],
        // 预缓存应用壳和图标；地图图片按需缓存或通过离线包主动下载。
        globPatterns: ["**/*.{js,css,html,woff2,png,ico}", "icons/*.webp"],
        globIgnores: ["registerSW.js", "sw-update.js", "404.html", "admin/**", "assets/font-shards/**"],
        // HTML must reach the network before falling back to an offline copy.
        // Navigation is handled network-first by sw-update.js for pathname routes.
        navigateFallback: null,
        runtimeCaching: [
          {
            urlPattern: /\/font-shards\/[\w-]+\.woff2$/,
            handler: "CacheFirst",
            options: { cacheName: "font-shards-v1", expiration: { maxEntries: 101, maxAgeSeconds: 31536000 } },
          },
          {
            // 地图大图：访问过才缓存（URL 带内容哈希，天然 immutable，CacheFirst 安全）
            urlPattern: /\/assets\/(?!t-).*\.webp$/,
            handler: "CacheFirst",
            options: {
              cacheName: "map-images",
              expiration: {
                maxEntries: 300,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Phase 2：R2 直出的地图图片（img.<domain>/maps/**，内容哈希文件名），
            // 规则按路径匹配、与主机名无关，域名定了无需再改
            urlPattern: CONTENT_IMAGE_URL_PATTERN,
            handler: "CacheFirst",
            options: {
              cacheName: "map-images-r2",
              expiration: {
                maxEntries: 2000,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // 地图配置：在线永远走网络拿最新；离线回落到最近一次成功拉取的版本
            // 首次离线且无缓存时展示加载失败状态，不内嵌旧版静态地图兜底。
            urlPattern: /\/maps-v6\.json(?:\?catalog=layouts)?$/,
            handler: "NetworkFirst",
            options: { cacheName: "maps-config-v6", networkTimeoutSeconds: 3 },
          },
          {
            // 动态更新日志：在线优先回源验证（ETag 304 极速命中），断网 3 秒内回落最近缓存。
            urlPattern: /\/changelog\.json(?:\?.*)?$/,
            handler: "NetworkFirst",
            options: { cacheName: "changelog-v1", networkTimeoutSeconds: 3 },
          },
        ],
      },
    }),
  ],
  server: {
    port: 5210,
    host: true, // 监听 0.0.0.0 开启局域网 IP 访问（手机可通过 http://192.168.x.x:5210 调试）
    // Local Worker provides content and media.
    proxy: {
      "/api": "http://127.0.0.1:8787",
      "/maps-v5.json": "http://127.0.0.1:8787",
      "/maps-v4.json": "http://127.0.0.1:8787",
      "/maps-v6.json": "http://127.0.0.1:8787",
      "/changelog.json": "http://127.0.0.1:8787",
      "/feedback": "http://127.0.0.1:8787",
      "/telemetry": "http://127.0.0.1:8787",
      "/maps-v2.json": "http://127.0.0.1:8787",
      "/r2": "http://127.0.0.1:8787",
    },
  },
  build: {
    // 禁用小资源 base64 内联：缩略图保持独立文件，
    // 改一张图只失效一个文件的缓存，也便于 PWA 按名精确 precache
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        // 地图源文件是中文名（如 左-Y门.webp），产物统一用纯 hash 命名，
        // 规避非 ASCII URL 在 CDN / 工具链上的兼容问题；
        // 入口缩略图加 t- 前缀以便 PWA precache 与大图区分
        assetFileNames: (info) => {
          const original = info.originalFileNames?.[0] ?? "";
          if (original.includes("font-shards/")) return "assets/font-shards/[hash][extname]";
          return original.includes("entry-thumb")
            ? "assets/t-[hash][extname]"
            : "assets/[hash][extname]";
        },
      },
    },
  },
});
