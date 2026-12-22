"""固定上游分片的同步、校验和基于真实 cmap 的 CSS 生成。"""
import argparse
import hashlib
import json
import urllib.request
from pathlib import Path
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parents[1]
folder = root / 'src/assets/font-shards'
css_path = root / 'src/styles/font-shards.css'
manifest = json.loads((folder / 'manifest.json').read_text(encoding='utf-8'))
license_bytes = (folder / manifest['license']).read_bytes()
if hashlib.sha256(license_bytes).hexdigest() != manifest['license_sha256']:
    raise ValueError('字体许可摘要不匹配')
parser = argparse.ArgumentParser()
parser.add_argument('--sync', action='store_true')
parser.add_argument('--check', action='store_true')
args = parser.parse_args()
blocks = []
for item in manifest['files']:
    path = folder / item['name']
    if args.sync:
        data = urllib.request.urlopen(manifest['font_url_prefix'] + item['name'], timeout=60).read()
        if hashlib.sha256(data).hexdigest() != item['sha256']:
            raise ValueError(f"上游摘要不匹配: {item['name']}")
        path.write_bytes(data)
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != item['sha256']:
        raise ValueError(f"字体摘要不匹配: {item['name']}")
    font = TTFont(path)
    points = sorted(font.getBestCmap())
    font.close()
    ranges = []
    start = end = points[0]
    for point in points[1:]:
        if point == end + 1:
            end = point
        else:
            ranges.append(f'U+{start:X}' + (f'-{end:X}' if end != start else ''))
            start = end = point
    ranges.append(f'U+{start:X}' + (f'-{end:X}' if end != start else ''))
    blocks.append("@font-face {\n  font-family: 'Noto Serif SC';\n  font-style: normal;\n  font-weight: 200 900;\n  font-display: swap;\n" +
        f"  src: url('../assets/font-shards/{item['name']}') format('woff2');\n" +
        f"  unicode-range: {', '.join(ranges)};\n" + "}\n")
css = '/* 由 scripts/font-shards.py 依据分片真实 cmap 生成。 */\n' + ''.join(blocks)
if args.check:
    if css_path.read_text(encoding='utf-8') != css:
        raise ValueError('字体 CSS 与分片 cmap 不一致')
else:
    css_path.write_text(css, encoding='utf-8', newline='\n')
print(f'已校验 {len(blocks)} 个字体分片')
