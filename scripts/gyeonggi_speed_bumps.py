"""Add 경기 speed bumps from 전국과속방지턱표준데이터 (행정안전부 과속방지턱정보).

Input is either speed-bumps-api.json from collect_gyeonggi_speed_bumps.py (Open API, preferred)
or the CSV download (CP949), which file.localdata.go.kr serves only to browsers. Both use the
CSV column names; the input's SHA-256 is kept in the manifest. 가상형 (painted) bumps become image humps; 원호형·사다리꼴·기타 become speed
humps. Rows whose WGS84 point is outside 경기 bounds are dropped, and so are coordinates shared
by STACKED_LIMIT or more bumps: several 시군 register every bump at one representative point
(평택 1,903 at one coordinate), so those are not positions.

Usage (updates an existing snapshot in place; idempotent):
  python scripts/gyeonggi_speed_bumps.py data/facilities path/to/speed-bumps-api.json --downloaded-at 2026-12-04
"""
import argparse, collections, csv, datetime, gzip, hashlib, io, json, pathlib

SOURCE, STACKED_LIMIT = 'national-speed-bumps', 3
SOURCE_INFO = {
 'name':'전국과속방지턱표준데이터 (행정안전부 과속방지턱정보)', 'url':'https://www.data.go.kr/data/15028195/standard.do', 'region':'경기도',
 'note':f'자료를 등록한 경기 시군의 공식 위경도. 가상형은 이미지험프, 원호형·사다리꼴·기타는 과속방지턱으로 표시합니다. 같은 좌표에 {STACKED_LIMIT}개 이상 겹친 대표점(평택·수원 전부, 하남·고양·군포 대부분 등)과 좌표 오류는 제외합니다. 성남·화성·안양·의왕 등 미등록 시군은 없습니다.',
}

def _valid_date(value, today):
  try: return value if datetime.date.fromisoformat(value) <= today else ''
  except ValueError: return ''

def read_records(path):
  """Rows with the CSV column names, from the API JSON or the CP949 CSV."""
  data = pathlib.Path(path).read_bytes()
  if str(path).endswith('.json'): return json.loads(data.decode('utf-8'))
  return list(csv.DictReader(io.StringIO(data.decode('cp949'))))

def derive(records, today=datetime.date.today()):
  """Returns (rows, stats, districts) for 경기 from rows with the CSV column names."""
  records = [r for r in records if r['시도명'] == '경기도']
  def point(r):
    try: lat, lng = float(r['WGS84위도']), float(r['WGS84경도'])
    except ValueError: return None
    # Rounded as stored, so the stacking test sees the same points as the snapshot.
    return (round(lat, 7), round(lng, 7)) if 36.8 <= lat <= 38.4 and 126.2 <= lng <= 128 else None
  stacked = collections.Counter(point(r) for r in records if point(r))
  rows, stats, districts = [], collections.Counter(), collections.Counter()
  for r in records:
    p = point(r)
    if not p: stats['coordinate'] += 1; continue
    if stacked[p] >= STACKED_LIMIT: stats['stacked'] += 1; continue
    kind = 'image_hump' if r['과속방지턱형태구분'] == '가상형' else 'speed_hump'
    stats[kind] += 1; districts[r['시군구명']] += 1
    # The source has no unit column and 시군 mix cm and m (높이 5 vs 폭 200), so keep raw values.
    size = ' · '.join(f'{k} {r[col]}' for k, col in (('높이', '과속방지턱높이'), ('폭', '과속방지턱폭'), ('연장', '과속방지턱연장')) if r[col])
    rows.append(['gg-speedbump:' + r['관리번호'], kind, p[0], p[1], r['도로명'],
      r['소재지도로명주소'] or r['소재지지번주소'], '경기도', SOURCE, _valid_date(r['데이터기준일자'], today),
      f"형태 {r['과속방지턱형태구분'] or '미확인'} / {(size + ' (원본 값, 단위 미기재)') if size else '규격 미기재'} / 관리 {r['관리기관명']}", '공식 위경도'])
  return rows, dict(stats), dict(sorted(districts.items()))

def update_snapshot(directory, input_path, downloaded_at):
  directory, data = pathlib.Path(directory), pathlib.Path(input_path).read_bytes()
  via_api = str(input_path).endswith('.json')
  manifest = json.loads((directory/'manifest.json').read_text(encoding='utf-8'))
  rows = [r for r in json.loads(gzip.decompress((directory/'facilities.json.gz').read_bytes())) if r[7] != SOURCE]
  added, stats, districts = derive(read_records(input_path), datetime.date.fromisoformat(downloaded_at))
  rows = sorted(rows + added, key=lambda r: r[0])
  compressed = gzip.compress(json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode(), mtime=0)
  (directory/'facilities.json.gz').write_bytes(compressed)
  old = next(iter(manifest['sources'].values()))
  manifest['sources'][SOURCE] = {**SOURCE_INFO, 'fileVersion': f"{downloaded_at} {'Open API 조회' if via_api else '수동 다운로드'}", 'count': len(added),
    'checkedAt': downloaded_at, 'referenceDate': '', 'license': old['license']}
  excluded = manifest.setdefault('excluded', {})
  excluded['national-speed-bumps:coordinate'] = stats.get('coordinate', 0); excluded['national-speed-bumps:stacked'] = stats.get('stacked', 0)
  manifest['files'].pop('speed-bumps.csv' if via_api else 'speed-bumps-api.json', None)
  manifest['files']['speed-bumps-api.json' if via_api else 'speed-bumps.csv'] = hashlib.sha256(data).hexdigest()
  manifest.update(sha256=hashlib.sha256(compressed).hexdigest(), count=len(rows), counts=dict(collections.Counter(r[1] for r in rows)),
    gyeonggiSpeedBumpDistricts=districts, gyeonggiSpeedBumpStackedLimit=STACKED_LIMIT)
  (directory/'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
  return stats

if __name__ == '__main__':
  parser = argparse.ArgumentParser(); parser.add_argument('directory', type=pathlib.Path); parser.add_argument('input', type=pathlib.Path)
  parser.add_argument('--downloaded-at', required=True); args = parser.parse_args()
  print(json.dumps(update_snapshot(args.directory, args.input, args.downloaded_at), ensure_ascii=False))
