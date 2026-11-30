"""Derive 경기 signalised / unsignalised intersection candidates from 전국횡단보도표준데이터.

경기 has no intersection ledger with coordinates, so crosswalks within LINK_METERS of each
other are linked into one spot. A spot is an intersection candidate when it has at least
three crosswalks, or two crosswalks on different roads. Any pedestrian signal (보행자신호등
있음) makes it a signal candidate; otherwise it is an unsignalised candidate.

Coordinates shared by STACKED_LIMIT or more crosswalks are a representative point in the
source (e.g. 25 crosswalks of one 번길 at one coordinate), not real positions, so those
records are left out. Spots wider than MAX_RADIUS_METERS are chains along a road, not one
intersection, and are dropped.

Usage (updates an existing snapshot in place; idempotent):
  python scripts/gyeonggi_intersections.py data/facilities
"""
import argparse, collections, gzip, hashlib, json, math, pathlib

SOURCE = 'gyeonggi-crosswalk-intersections'
LINK_METERS, STACKED_LIMIT, MAX_RADIUS_METERS = 35, 6, 60
SOURCE_INFO = {
 'name':'경기 교차로 후보 (전국횡단보도표준데이터 기반 추정)', 'url':'https://www.data.go.kr/data/15028201/standard.do',
 'region':'경기도',
 'note':f'교차로 대장이 없어 {LINK_METERS}m 안에 모인 횡단보도(3개 이상, 또는 서로 다른 도로 2개 이상)를 하나의 교차로로 추정합니다. 보행자신호등이 하나라도 있으면 신호교차로 후보, 모두 없으면 비신호교차로 후보입니다. 위치는 횡단보도 평균점이며, 같은 좌표에 {STACKED_LIMIT}개 이상 겹친 횡단보도(원본 대표점)는 제외합니다. 차량신호 운영 여부는 현장 확인이 필요합니다.',
}

def _meters(a, b):
  return math.hypot((a[0]-b[0])*111320, (a[1]-b[1])*111320*math.cos(math.radians(a[0])))

def derive(rows):
  """Returns (candidate rows, stats). rows use the snapshot row layout."""
  crosswalks = [r for r in rows if r[7] == 'national-crosswalks' and r[1] == 'crosswalk']
  stacked = collections.Counter((r[2], r[3]) for r in crosswalks)
  usable = [r for r in crosswalks if stacked[(r[2], r[3])] < STACKED_LIMIT]
  cell = LINK_METERS / 111320; grid = collections.defaultdict(list)
  for i, r in enumerate(usable): grid[(int(r[2]/cell), int(r[3]/cell))].append(i)
  parent = list(range(len(usable)))
  def find(x):
    while parent[x] != x: parent[x] = parent[parent[x]]; x = parent[x]
    return x
  for i, r in enumerate(usable):
    cx, cy = int(r[2]/cell), int(r[3]/cell)
    for dx in (-1, 0, 1):
      for dy in (-1, 0, 1):
        for j in grid.get((cx+dx, cy+dy), []):
          if j > i and _meters((r[2], r[3]), (usable[j][2], usable[j][3])) <= LINK_METERS: parent[find(i)] = find(j)
  spots = collections.defaultdict(list)
  for i in range(len(usable)): spots[find(i)].append(usable[i])
  out, stats = [], collections.Counter(stacked_records=len(crosswalks) - len(usable))
  for members in spots.values():
    roads = {m[4] for m in members if m[4]}
    if not (len(members) >= 3 or (len(members) >= 2 and len(roads) >= 2)): continue
    center = (sum(m[2] for m in members)/len(members), sum(m[3] for m in members)/len(members))
    if max(_meters(center, (m[2], m[3])) for m in members) > MAX_RADIUS_METERS:
      stats['too_spread'] += 1; continue
    lit = sum('보행자신호등 있음' in m[9] for m in members)
    kind = 'signal_intersection' if lit else 'unsignal_intersection'
    stats[kind] += 1
    ids = sorted(m[0] for m in members)
    names = [n for n, _ in collections.Counter(m[4] for m in members if m[4]).most_common(2)]
    out.append(['gg-intersection:' + hashlib.sha1('|'.join(ids).encode()).hexdigest()[:16], kind,
      round(center[0], 7), round(center[1], 7), '·'.join(names), members[0][5], '경기도', SOURCE,
      max(m[8] for m in members),
      f'횡단보도 {len(members)}개 중 보행자신호등 {lit}개 · 교차로 대장 없이 횡단보도 위치로 추정한 후보',
      '횡단보도 위치로 추정한 교차로 중심'])
  return sorted(out, key=lambda r: r[0]), dict(stats)

def update_snapshot(directory):
  directory = pathlib.Path(directory)
  manifest = json.loads((directory/'manifest.json').read_text(encoding='utf-8'))
  rows = [r for r in json.loads(gzip.decompress((directory/'facilities.json.gz').read_bytes())) if r[7] != SOURCE]
  derived, stats = derive(rows)
  rows = sorted(rows + derived, key=lambda r: r[0])
  compressed = gzip.compress(json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode(), mtime=0)
  (directory/'facilities.json.gz').write_bytes(compressed)
  crosswalk_source = manifest['sources']['national-crosswalks']
  manifest['sources'][SOURCE] = {**SOURCE_INFO, 'fileVersion': crosswalk_source['fileVersion'] + ' 기반 추정',
    'count': len(derived), 'checkedAt': crosswalk_source['checkedAt'], 'referenceDate': '', 'license': crosswalk_source['license']}
  manifest.update(sha256=hashlib.sha256(compressed).hexdigest(), count=len(rows),
    counts=dict(collections.Counter(r[1] for r in rows)),
    gyeonggiIntersectionDerivation={'linkMeters': LINK_METERS, 'stackedLimit': STACKED_LIMIT, 'maxRadiusMeters': MAX_RADIUS_METERS, **stats})
  (directory/'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
  return stats

if __name__ == '__main__':
  parser = argparse.ArgumentParser(); parser.add_argument('directory', type=pathlib.Path); args = parser.parse_args()
  print(json.dumps(update_snapshot(args.directory), ensure_ascii=False))
