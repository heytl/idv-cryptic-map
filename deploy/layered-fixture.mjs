import { layeredDirectionInputSha256 } from '../packages/shared/src/layered-source.ts';

export async function layerFixture(layout, svgSha256, rasterSha256) {
  const view = role => ({
    viewBox: '0 0 10 10', logicalWidth: 10, logicalHeight: 10, rasterWidth: 10, rasterHeight: 10,
    svgKey: `maps/layout/${role}/${svgSha256}.svg`, rasterKey: `maps/layout/${role}/${rasterSha256}.webp`,
  });
  layout.presentation = { floors: { floor1: view('floor') }, full: { horizontal: view('full') } };
  layout.floorImages = { full: { key: layout.presentation.full.horizontal.rasterKey } };
  delete layout.floorRegions;
  const direction = mode => ({
    mode, gap: 60, margin: { top: 0, right: 0, bottom: 0, left: 0 }, inputSha256: '',
    output: mode === 'auto' ? { svgSha256, rasterSha256 } : null,
  });
  layout.layeredSource = {
    version: 1, generatorVersion: '1', origin: { layoutId: 'fixture', revision: 'r1', sha256: svgSha256 },
    floors: [{ floorId: 'floor1', sourceId: '-1', svgSha256 }],
    directions: { horizontal: direction('auto'), vertical: direction('manual') },
  };
  for (const dir of ['horizontal', 'vertical'])
    layout.layeredSource.directions[dir].inputSha256 = await layeredDirectionInputSha256(layout, dir);
}
