import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { deriveOfficialIdentity, findOfficialLayoutInConfig, migratePublicOfficialIdentity, officialLayoutPath } from '../packages/shared/src/official-layout.ts';

const directory = process.argv[2] ?? 'apps/web/dist';
const snapshot = await readFile(join(directory, 'maps-v6.json'), 'utf8').catch(error => {
  if (error.code !== 'ENOENT') throw error;
});
if (snapshot) {
  const config = migratePublicOfficialIdentity(JSON.parse(snapshot));
  if (config.schemaVersion !== 6 || !Array.isArray(config.layouts)) throw new Error('Invalid static V6 snapshot');
  const shell = await readFile(join(directory, 'index.html'));
  const definitions = { gameMaps: config.gameMaps, difficulties: config.dictionaries.modes };
  for (const layout of config.layouts) {
    const identity = deriveOfficialIdentity(layout, definitions);
    if (!identity) continue;
    if (findOfficialLayoutInConfig(config, identity.season, identity.difficulty, identity.number).length !== 1) continue;
    const path = join(directory, `${officialLayoutPath(identity).slice(1)}.html`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, shell);
  }
}
