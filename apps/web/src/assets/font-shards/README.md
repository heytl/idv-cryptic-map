# Web 字体分片

`Noto Serif SC` 分片来自 Google Fonts 的 `v36` WOFF2 分发，采用同目录 OFL 1.1 许可。`manifest.json` 固定每片上游 URL 及 SHA-256；仓库保存所有分片，正常构建不访问外站。上游索引页面是清单中的 `source`，资源版本和摘要共同锁定具体字节。

安装 `fonttools==4.39.3` 与 `brotli==1.2.1` 后，运行 `python apps/web/scripts/font-shards.py --check` 校验摘要，并从每个 WOFF2 实际 cmap 比较生成的 CSS；去掉 `--check` 可重建 CSS。仅需恢复相同版本文件时可运行 `python apps/web/scripts/font-shards.py --sync`，下载前后均按清单校验，不会跟随上游最新版。更换字体版本须单独核实来源和许可并更新清单。

这些分片覆盖 13666 个码位，其中基本汉字区有 12258 个；其余字符交给设备字体回退。在线页面按实际显示文字加载分片，已加载的分片由 Service Worker 缓存；尚未加载的分片在离线时依赖设备字体。地图离线包不预下载所有字体分片，也不会随独立地图发布重建 Web。
