# 路线工程 v2

`codex-route` v2 可在原有折线、图标和自由文字之外记录房间高亮及跨层联通。后台继续读取 v1，也会保留原始工程字节供复核和导出。

| 元素 | 坐标 | 字段 |
| --- | --- | --- |
| `line` | `map` 指定的原视图 | 保留 v1 字段，新增可选 `role`（`primary`、`secondary`）、`corner`（`miter`、`round`）、`arrowStyle`（`open`、`filled`）和 `needsReview` |
| `roomHighlight` | `floor` 指定的单层 | `floor`、`owner`、`paths`、`label`、`labelPos`，可选 `fontSize`、`labelColor`、`labelOutlineColor`、`labelOutlineWidth`。空 `label` 只显示房间框 |
| `text` | 有 `floor` 时为对应楼层的局部坐标 | `x`、`y`、`text`、`size`、`color`，可选 `outlineColor`、`outlineWidth`。未标记楼层的旧文字保留原视图待审 |
| `portalLink` | 端点使用各自的单层坐标 | `from` 与 `to` 各含 `floor`、`x`、`y` 及可选 `owner`。可用 `directionRoutes.horizontal` 和 `directionRoutes.vertical` 保存该方向全图的正交折点 |

源楼层使用 `floor_-1` 这样的工具链标识。全图可带有按拼版顺序排列的 `map.floors`。后台核对其顺序、尺寸和已确认的楼层映射。方向覆写的首尾必须与目标排版的端点重合，排版变化后按当前坐标重新派生。

主线红色 `#FF2D2D`，次线蓝色 `#2F6BFF`。快捷预设线宽 7.5、直角连接和实心锐角箭头，线身收于箭头内。特殊房间使用无填充的 `#FFE600` 轮廓。常规房间默认 60px 白字，紧凑房间 48px，字重 800，暗色描边 9.5px，标签锚点按面板范围避边。跨层联通在单层显示端点徽标，在全图显示位于面板裁切之外的 5px 红色 `12 10` 虚线和箭头。

分层预览需要确认版次和布局身份。普通越界折线和自由文字仍进入原视图复核。自动提取的低置信度箭头保留复核标记，发布批次需先查看质检图。后台对派生图执行 SVG 净化，再生成与各视图底图对齐的兼容 WebP。
