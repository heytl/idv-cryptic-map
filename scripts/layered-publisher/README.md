# 官方补丁的本地候选与回放

使用 Node 24、项目已安装依赖、桌面 Chrome 和隔离 SQLite 服务。候选生成读取已导出的真实楼层，调用共享净化器、拼版及来源锁，随后在离线 Chrome 中调用后台的兼容图编码器。外部工具链的提取、审核材料及目标内容备份放在仓库忽略目录。

## 准备候选

先用现有的 `scripts/content-transfer.mjs export` 从**本地副本**导出内容。审核文件以其所在目录解析路径。以下各文件固定实际字节 SHA-256，重新导出后须重新核对。

| 字段 | 所需值 |
| --- | --- |
| `namespace`、`kind`、`sourceId`、`revision` | 本地副本名、操作类型、数值官方布局 ID 和补丁版次。`update` 须对应差分中的更新，`new` 须对应实际新增，`test-new` 使用更新样本验证独立测试 ID。 |
| `before`、`after` | 上一版和当前版的布局明细，各为含 `file`、`sha256` 的对象。 |
| `exportData`、`mapManifest`、`backup` | 工具链指定的 real-map-data.json、带 output_dir 和楼层编号的导出 manifest.json、目标内容备份 manifest.json。三者使用上述文件描述。 |
| `target` | 包含 `gameMapId`、`mode`、目标 `id`，新建时另给 `name`、数值 `sort`。结合历史审核记录、旧媒体和现有后台身份核准。 |
| `floors` | 按拼版顺序给出 `floorId`、数值上游 `sourceId`、原始楼层 SVG 的 `sha256`。首发取 B1–B3，历史更新需覆盖已有楼层。 |
| `directions` | 显式选择 horizontal、vertical 各自的 auto 或 manual。人工方向保留原整图及其真实字节摘要。 |
| `officialDifficulty` | 可选。核实官方难度码后填写，必须与目标地图的 `season`、难度字典的 `officialCode` 及完整来源号匹配。候选保存 `officialLayoutId` 和 `officialNumber`，前台派生 `/S<赛季>/<难度码>/<局内序号>`。例如 `107016` 对应 `/S1/4/16`。 |

```powershell
node scripts/layered-publisher/prepare.mjs <审核文件> <候选输出目录>
```

命令仅写入本地候选目录。候选 JSON 实际字节的 SHA-256 即审核用摘要，并作为目录名。核对来源、布局 ID、楼层顺序、方向、继承的身份、闭包和成品后确认摘要。保留打印的耗时与内存，重跑可核对同一输入与浏览器版本产生相同候选。低配服务只负责存取，Chrome 编码在工作站完成。

## 应用到隔离副本

在复制出的本地数据库上启动支持分层写入的服务，使用副本自己的管理密钥（进程环境变量 `ADMIN_KEY`）。

```powershell
node scripts/layered-publisher/apply.mjs <候选摘要目录> <审核确认的摘要> <副本命名空间> http://127.0.0.1:<副本端口>
```

执行时检查 /api/admin/v4/capabilities 和完整闭包，按内容键复用相同字节，仅补缺件，使用 /api/admin/v4/maps 单次条件保存。中途退出可用原命令恢复。保存期间发生版本冲突时重新读取当前配置，无关编辑可保留并重试一次。开始执行前版本已漂移、目标或字典冲突、新媒体闭包未核验、同键异值、持久能力不足，均须重新核对。提交响应丢失后，已保存且仍匹配的目标只读验收。

## 测试

```powershell
node --test scripts/layered-publisher/replay.test.mjs
```

完整回放使用本项目本地归档的 12 月 9 日导出与 SQLite 演练副本。运行前将 `IDV_PATCH_BEFORE` 设为对应上一版的布局明细 JSON 路径，再运行同一命令。完整用例会在忽略目录建立两份独立副本，使用本地内容导出、当前服务处理器、归档前端和冷 Chrome 上下文，逐一核验深链所见媒体。未提供本地资料时，测试输出会标记该用例跳过。
