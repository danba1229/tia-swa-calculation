"""Merge 서울 crosswalks: 2026 T-GIS (OA-23081) first, 2021 SHP (OA-15554) for the rest.

T-GIS lists only crosswalks tied to a managed intersection number, so it is not a full
inventory: about 15,600 of the 37,109 crosswalks in the 2021 SHP have no T-GIS counterpart
(mostly side streets). Those are kept and labelled as unconfirmed 2021 records. A 2021
record is replaced when T-GIS has the same 횡단보도관리번호, or a T-GIS crosswalk lies within
REPLACE_METERS of it. Absence from T-GIS is never read as removal.

Usage (updates an existing snapshot in place; idempotent):
  python scripts/seoul_crosswalks_tgis.py data/facilities path/to/tgis-crosswalks.bin
"""
import argparse, collections, gzip, hashlib, io, json, math, pathlib
import openpyxl
from pyproj import Transformer

SOURCE, OLD_SOURCE = 'seoul-tgis-crosswalks', 'seoul-crosswalks'
REPLACE_METERS = 10
OLD_PREFIX = '2021 자료(T-GIS 미수록, 최근 미확인) / '
SOURCE_INFO = {
 'name':'서울시 T-GIS 교차로 및 횡단보도', 'url':'https://data.seoul.go.kr/dataList/OA-23081/F/1/datasetView.do',
 'fileVersion':'2026-08-24', 'region':'서울특별시',
 'note':'교차로관리번호가 붙은 관리대상 횡단보도의 공식 좌표(EPSG:5186)와 보행등 유무. 골목·이면도로 등 T-GIS에 없는 횡단보도는 2021년 SHP로 보완합니다.',
}
OLD_NOTE = '2021년 공개 파일 중 2026 T-GIS에 없는 횡단보도만 남깁니다(주로 이면도로). 최근 신설·철거 여부는 확인되지 않았습니다. 유효하지 않은 도형은 제외합니다.'

def read_tgis(data):
  """Returns (records, skipped) from the OA-23081 workbook bytes."""
  sheet = openpyxl.load_workbook(io.BytesIO(data), read_only=True).worksheets[0]
  to_wgs84 = Transformer.from_crs('EPSG:5186', 'EPSG:4326', always_xy=True)
  records, skipped, header = [], 0, None
  for r in sheet.iter_rows(values_only=True):
    if header is None:
      header = list(r)
      assert header[2] == '횡단보도관리번호' and header[5] == '보행등유무' and header[7] == 'X좌표', 'Unexpected OA-23081 columns'
      continue
    try: x, y = float(r[7]), float(r[8])
    except (TypeError, ValueError): skipped += 1; continue
    lng, lat = to_wgs84.transform(x, y)
    records.append({'id': str(r[2]), 'district': r[1], 'intersection': r[3], 'kind': r[4], 'signal': r[5], 'name': str(r[6] or ''), 'lat': lat, 'lng': lng})
  return records, skipped

def _meters(a, b):
  return math.hypot((a[0]-b[0])*111320, (a[1]-b[1])*111320*math.cos(math.radians(a[0])))

def merge(rows, records):
  """Replaces 2021 SHP crosswalk rows covered by T-GIS. Returns (rows, stats)."""
  rows = [r for r in rows if r[7] != SOURCE]
  ids = {rec['id'] for rec in records}
  cell = REPLACE_METERS / 111320; grid = collections.defaultdict(list)
  for rec in records: grid[(int(rec['lat']/cell), int(rec['lng']/cell))].append((rec['lat'], rec['lng']))
  def covered(r):
    if r[0].split(':', 1)[1] in ids: return 'same_id'
    k = (int(r[2]/cell), int(r[3]/cell))
    near = any(_meters((r[2], r[3]), p) <= REPLACE_METERS for dx in (-1, 0, 1) for dy in (-1, 0, 1) for p in grid.get((k[0]+dx, k[1]+dy), []))
    return 'within_10m' if near else ''
  stats, kept = collections.Counter(), []
  for r in rows:
    reason = covered(r) if r[7] == OLD_SOURCE else ''
    if reason: stats['replaced_' + reason] += 1; continue
    if r[7] == OLD_SOURCE and not r[9].startswith(OLD_PREFIX): r = [*r[:9], OLD_PREFIX + r[9], *r[10:]]
    kept.append(r)
  for rec in records:
    kept.append(['seoul-tgis-crosswalk:' + rec['id'], 'crosswalk', round(rec['lat'], 7), round(rec['lng'], 7), rec['name'], rec['district'], '서울특별시', SOURCE, '',
      f"보행등 {rec['signal']} / {rec['kind']} / 교차로관리번호 {rec['intersection']}", '공식 좌표(T-GIS)'])
  stats['tgis'] = len(records); stats['kept_2021'] = sum(r[7] == OLD_SOURCE for r in kept)
  return sorted(kept, key=lambda r: r[0]), dict(stats)

def update_snapshot(directory, tgis_path):
  directory = pathlib.Path(directory)
  manifest = json.loads((directory/'manifest.json').read_text(encoding='utf-8'))
  rows = json.loads(gzip.decompress((directory/'facilities.json.gz').read_bytes()))
  records, skipped = read_tgis(pathlib.Path(tgis_path).read_bytes())
  rows, stats = merge(rows, records)
  compressed = gzip.compress(json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode(), mtime=0)
  (directory/'facilities.json.gz').write_bytes(compressed)
  old = manifest['sources'][OLD_SOURCE]
  old.update(note=OLD_NOTE, count=sum(r[7] == OLD_SOURCE for r in rows))
  manifest['sources'][SOURCE] = {**SOURCE_INFO, 'count': stats['tgis'], 'checkedAt': old['checkedAt'], 'referenceDate': '', 'license': old['license']}
  excluded = manifest.setdefault('excluded', {}); excluded['seoul-tgis-crosswalks:coordinate'] = skipped
  manifest.update(sha256=hashlib.sha256(compressed).hexdigest(), count=len(rows), counts=dict(collections.Counter(r[1] for r in rows)),
    # A rerun replaces nothing new; keep the counts from the run that did the replacing.
    seoulCrosswalkMerge={**manifest.get('seoulCrosswalkMerge', {}), 'replaceMeters': REPLACE_METERS, **stats})
  (directory/'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
  return stats

if __name__ == '__main__':
  parser = argparse.ArgumentParser(); parser.add_argument('directory', type=pathlib.Path); parser.add_argument('tgis', type=pathlib.Path)
  args = parser.parse_args(); print(json.dumps(update_snapshot(args.directory, args.tgis), ensure_ascii=False))
