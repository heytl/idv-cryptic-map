import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  applyOfficialLayoutMappings,
  normalizeOfficialLayoutIdentity,
  deriveOfficialIdentity,
  officialLayoutPath,
  validOfficialDifficulty,
} from '../packages/shared/src/official-layout.ts';

const [command, ...args] = process.argv.slice(2);

async function json(file) {
  return JSON.parse(await readFile(resolve(file), 'utf8'));
}

function option(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function positional() {
  const values = [];
  for (let index = 0; index < args.length; index++) {
    if (args[index].startsWith('--')) {
      index += 1;
      continue;
    }
    values.push(args[index]);
  }
  return values;
}

function indexBy(rows, key) {
  const result = new Map();
  for (const row of rows) {
    const value = row[key];
    if (result.has(value)) throw new Error(`来源清单中的 ${key}=${value} 重复`);
    result.set(value, row);
  }
  return result;
}

function coverage(config) {
  const layouts = config.layouts;
  const withOfficial = layouts.filter(layout => layout.officialNumber);
  const numbers = new Map();
  let conflicts = 0;
  for (const layout of withOfficial) {
    if (layout.deletedAt) continue;
    const identity = deriveOfficialIdentity(layout, config);
    if (!identity) continue;
    const path = officialLayoutPath(identity);
    const previous = numbers.get(path);
    if (previous !== undefined && previous !== layout.id) conflicts += 1;
    else numbers.set(path, layout.id);
  }
  const publicLayouts = layouts.filter(layout => layout.published && !layout.deletedAt);
  return {
    layouts: layouts.length,
    publicLayouts: publicLayouts.length,
    withOfficial: withOfficial.length,
    publicWithOfficial: publicLayouts.filter(layout => layout.officialNumber).length,
    conflicts,
    coverage: publicLayouts.length
      ? Number((publicLayouts.filter(layout => layout.officialNumber).length / publicLayouts.length).toFixed(4))
      : 0,
  };
}

async function derive() {
  const [layoutFile, difficultyFile, bindingFile] = positional();
  assert(layoutFile && difficultyFile && bindingFile,
    '用法: node scripts/official-layout-identity.mjs derive <地图布局明细.json> <地图难度汇总.json> <绑定.json> --out <映射.json>');
  const layouts = await json(layoutFile);
  const difficulties = await json(difficultyFile);
  const binding = await json(bindingFile);
  assert(Array.isArray(layouts) && Array.isArray(difficulties), '官方导出必须是数组');
  assert(binding?.format === 'idv-official-layout-bindings' &&
    binding.formatVersion === 1 && Array.isArray(binding.bindings), '绑定文件格式无效');
  const levels = new Map();
  for (const row of difficulties) {
    if (levels.has(row.level_id)) throw new Error(`难度汇总中的 level_id=${row.level_id} 重复`);
    levels.set(row.level_id, row);
  }
  const byLevel = new Map();
  for (const row of layouts) {
    if (!byLevel.has(row.level_id)) byLevel.set(row.level_id, []);
    byLevel.get(row.level_id).push(row);
  }
  const entries = [];
  const seen = new Map();
  for (const item of binding.bindings) {
    assert(Number.isSafeInteger(item.levelId) && item.gameMapId && item.mode, '绑定条目缺少级别、地图或难度');
    const difficulty = levels.get(item.levelId);
    assert(difficulty, `难度汇总缺少 level_id=${item.levelId}`);
    const code = String(difficulty.difficulty_code);
    assert(validOfficialDifficulty(code), `level_id=${item.levelId} 的官方难度序号无效`);
    const rows = byLevel.get(item.levelId) ?? [];
    assert(rows.length, `布局明细缺少 level_id=${item.levelId}`);
    for (const row of rows) {
      const sourceLayoutId = String(row.layout_id);
      const identity = normalizeOfficialLayoutIdentity({ difficulty: code, number: sourceLayoutId });
      assert(identity && Number(sourceLayoutId.slice(0, -3)) === row.level_id &&
        difficulty.map_id === (identity.season === 'S0' ? 1 : 2),
        `官方布局序号、赛季或难度不一致: ${sourceLayoutId}`);
      const previous = seen.get(sourceLayoutId);
      if (previous && (previous.difficulty !== code || previous.gameMapId !== item.gameMapId || previous.mode !== item.mode))
        throw new Error(`官方布局序号 ${sourceLayoutId} 被绑定到多个身份`);
      if (previous) continue;
      const entry = { ...identity, sourceLayoutId, gameMapId: item.gameMapId, mode: item.mode };
      seen.set(sourceLayoutId, entry);
      entries.push(entry);
    }
  }
  entries.sort((a, b) => Number(a.sourceLayoutId) - Number(b.sourceLayoutId));
  const mapping = {
    format: 'idv-official-layout-map',
    formatVersion: 1,
    source: binding.source || '官方布局明细与难度汇总',
    entries,
  };
  const out = option('--out');
  if (out) await writeFile(resolve(out), JSON.stringify(mapping, null, 2) + '\n');
  console.log(JSON.stringify({ entries: entries.length, out: out ? resolve(out) : null }, null, 2));
}

function verifyAgainstOfficial(mapping, officialLayouts, officialDifficulties) {
  const levels = indexBy(officialLayouts, 'layout_id');
  const difficulties = indexBy(officialDifficulties, 'level_id');
  for (const entry of mapping.entries) {
    const row = levels.get(Number(entry.sourceLayoutId));
    assert(row, `官方布局明细缺少 ${entry.sourceLayoutId}`);
    const difficulty = difficulties.get(row.level_id);
    assert(difficulty, `官方难度汇总缺少 level_id=${row.level_id}`);
    const identity = normalizeOfficialLayoutIdentity({ difficulty: String(difficulty.difficulty_code), number: entry.sourceLayoutId });
    assert(identity && Number(entry.sourceLayoutId.slice(0, -3)) === row.level_id &&
      difficulty.map_id === (identity.season === 'S0' ? 1 : 2) &&
      officialLayoutPath(identity) === officialLayoutPath(entry), `官方布局 ${entry.sourceLayoutId} 的身份与映射不符`);
  }
}

async function apply() {
  const [configFile, mappingFile] = positional();
  assert(configFile && mappingFile,
    '用法: node scripts/official-layout-identity.mjs apply <配置或内容导出.json> <映射.json> --out <新配置.json> [--official-layouts <明细.json> --official-difficulties <汇总.json>]');
  const document = await json(configFile);
  const mapping = await json(mappingFile);
  const officialLayouts = option('--official-layouts');
  const officialDifficulties = option('--official-difficulties');
  if (officialLayouts && officialDifficulties)
    verifyAgainstOfficial(mapping, await json(officialLayouts), await json(officialDifficulties));
  else
    console.error('提示: 未提供官方导出，本次按显式映射信任；正式发布前应使用 derive 或 --official-* 复核。');
  const target = document?.format === 'idv-content' ? document.config : document;
  assert(target && Array.isArray(target.layouts), '配置缺少 layouts 数组');
  const result = applyOfficialLayoutMappings(target, mapping);
  const output = document?.format === 'idv-content'
    ? { ...document, config: result.config }
    : result.config;
  const out = option('--out');
  assert(out, '必须通过 --out 指定新文件，禁止原地覆盖');
  await writeFile(resolve(out), JSON.stringify(output, null, 2) + '\n');
  console.log(JSON.stringify({
    out: resolve(out),
    applied: result.applied,
    unresolved: result.unresolved.map(entry => entry.number),
    coverage: coverage(result.config),
  }, null, 2));
}

try {
  if (command === 'derive') await derive();
  else if (command === 'apply') await apply();
  else {
    console.error('命令: derive | apply');
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
