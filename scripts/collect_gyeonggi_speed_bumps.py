"""Collect every 경기도 row of 전국과속방지턱표준데이터 through the 행정안전부 Open API.
apis.data.go.kr/1741000/speed_bump_info/info (data.go.kr/data/15155087, daily, auto-approved).
Needs DATA_GO_KR_CROSSWALK_KEY (the same data.go.kr account key) in the environment; the key is
never written out. Fields are renamed to the CSV download's column names (CTPV_NM -> 시도명) so
gyeonggi_speed_bumps.py reads one shape from either source.
"""
import argparse, json, os, pathlib, time, urllib.parse, urllib.request
API = 'https://apis.data.go.kr/1741000/speed_bump_info/info'
PER = 100  # the API caps numOfRows at 100
FIELDS = {
 'CTPV_NM':'시도명', 'SGG_NM':'시군구명', 'MNG_NO':'관리번호', 'SPDMDB_MNG_NO':'과속방지턱관리번호', 'ROAD_NM':'도로명',
 'LCTN_ROAD_NM_ADDR':'소재지도로명주소', 'LCTN_LOTNO_ADDR':'소재지지번주소', 'INSTL_PLC':'설치장소', 'SPDMDB_MATRL':'과속방지턱재료',
 'SPDMDB_SHP_SE':'과속방지턱형태구분', 'SPDMDB_HGT':'과속방지턱높이', 'SPDMDB_WDT':'과속방지턱폭', 'SPDMDB_PRLG':'과속방지턱연장',
 'ROAD_TYPE_SE':'도로유형구분', 'SPCFCT_YN':'규격여부', 'WGS84_LAT':'WGS84위도', 'WGS84_LOT':'WGS84경도', 'MTRFC_SEPR_YN':'보차분리여부',
 'CNTNS_YN':'연속형여부', 'SPDMDB_INSTL_YR':'과속방지턱설치연도', 'MNG_INST_NM':'관리기관명', 'DAT_CRTR_YMD':'데이터기준일자',
 'DAT_UPDT_SE':'데이터갱신구분', 'DAT_UPDT_PNT':'데이터갱신시점', 'LAST_MDFCN_PNT':'최종수정시점', 'OPN_ATMY_GRP_CD':'개방자치단체코드',
}

def fetch(enc, page):
  q = urllib.parse.urlencode({'pageNo': page, 'numOfRows': PER, 'returnType': 'json', 'cond[CTPV_NM::EQ]': '경기도'})
  for attempt in range(4):
    try:
      with urllib.request.urlopen(f'{API}?serviceKey={enc}&{q}', timeout=90) as res: body = json.load(res)['response']
      break
    except Exception:
      if attempt == 3: raise
      time.sleep(3 * (attempt + 1))
  if body['header']['resultCode'] not in ('0', '00'): raise RuntimeError('API error ' + body['header']['resultCode'])
  items = body['body'].get('items') or []
  if isinstance(items, dict): items = items.get('item') or []
  return int(body['body']['totalCount']), items if isinstance(items, list) else [items]

if __name__ == '__main__':
  parser = argparse.ArgumentParser(); parser.add_argument('output', type=pathlib.Path); args = parser.parse_args()
  key = os.environ.get('DATA_GO_KR_CROSSWALK_KEY', '').strip()
  if not key: raise SystemExit('DATA_GO_KR_CROSSWALK_KEY is required')
  enc = key if '%' in key else urllib.parse.quote(key, safe='')
  total, rows = fetch(enc, 1)
  for page in range(2, (total + PER - 1) // PER + 1):
    rows.extend(fetch(enc, page)[1])
    if page % 50 == 0: print('page', page, len(rows), flush=True)
  # Pages can shift if the source updates mid-run; a short or duplicated pull is refused.
  ids = {r.get('MNG_NO') for r in rows}
  if len(rows) != total or len(ids) != total: raise RuntimeError(f'Incomplete API pull: {len(rows)} rows, {len(ids)} ids, total {total}')
  if any(r.get('CTPV_NM') != '경기도' for r in rows): raise RuntimeError('API returned rows outside 경기도')
  records = [{name: ('' if r.get(field) is None else str(r.get(field))) for field, name in FIELDS.items()} for r in rows]
  args.output.mkdir(parents=True, exist_ok=True)
  (args.output/'speed-bumps-api.json').write_text(json.dumps(records, ensure_ascii=False), encoding='utf-8')
  print('rows', len(records), 'latest update', max(r['데이터갱신시점'] for r in records))
