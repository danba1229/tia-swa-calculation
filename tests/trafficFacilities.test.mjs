import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { facilityScope, selectFacilityRows, busFacilityPoints, numberFacilityPoints, facilityCoverage, facilityCsv, gyeonggiCrosswalkSupport, unsupportedCrosswalkNotice } from '../lib/trafficFacilities.js';
const input={lat:37.4836248649455,lng:127.032683002019,width:1000,height:1000,region:'seoul'};
const scope=facilityScope(input);
const bytes=readFileSync(new URL('../data/facilities/facilities.json.gz',import.meta.url));
const manifest=JSON.parse(readFileSync(new URL('../data/facilities/manifest.json',import.meta.url)));
const rows=JSON.parse(gunzipSync(bytes));
test('facility survey validates resolved region, finite coordinates and full rectangle dimensions',()=>{
  for(const change of [{lat:''},{lat:NaN},{region:'busan'},{width:0},{height:10001},{lng:0}])assert.throws(()=>facilityScope({...input,...change}));
  assert.ok(Math.abs((scope.north-scope.south)*111320-1000)<.001);
  assert.ok(facilityScope({...input,region:'gyeonggi',lat:37.263,lng:127.028}));
});
test('packaged official snapshot is complete relative to its manifest and contains unique valid IDs',()=>{
  assert.equal(createHash('sha256').update(bytes).digest('hex'),manifest.sha256);
  assert.equal(rows.length,manifest.count);assert.equal(new Set(rows.map(r=>r[0])).size,rows.length);
  assert.ok(rows.every(r=>r[2]>=36.8&&r[2]<=38.4&&r[3]>=126.2&&r[3]<=128&&manifest.sources[r[7]]));
  for(const [id,s] of Object.entries(manifest.sources))assert.equal(rows.filter(r=>r[7]===id).length,s.count);
});
test('Seocho and Suwon snapshots select only in-scope points and preserve unknown intersection classifications',()=>{
  for(const s of [scope,facilityScope({...input,region:'gyeonggi',lat:37.263,lng:127.028,width:1600,height:1600})]){
    const result=selectFacilityRows(rows,s);assert.ok(result.some(p=>p.kind==='crosswalk'));
    assert.ok(result.every(p=>p.lat>=s.south&&p.lat<=s.north&&p.lng>=s.west&&p.lng<=s.east));
  }
  assert.ok(rows.some(r=>r[1]==='unknown_intersection'));
});
test('Seoul intersections are classified from 2026 T-GIS pedestrian signals and keep every basis visible',()=>{
  const seoul=rows.filter(r=>r[7]==='seoul-intersections');
  assert.equal(seoul.length,3563,'the intersection set itself is unchanged; only the classification uses T-GIS');
  const seoulKinds=k=>seoul.filter(r=>r[1]===k).length;
  assert.deepEqual([seoulKinds('signal_intersection'),seoulKinds('unsignal_intersection'),seoulKinds('unknown_intersection')],[3088,323,152]);
  assert.deepEqual(manifest.tgisIntersectionLinks,{linked:3403,unlinked:160});
  const basis=r=>r[9].split(' / ')[1];
  assert.ok(seoul.filter(r=>r[1]==='signal_intersection').every(r=>/보행등 [1-9]\d*개$/.test(basis(r))||basis(r)==='T-GIS 횡단보도 미수록'));
  // Flashing (경보) is unsignalised by project rule; otherwise unsignalised needs no pedestrian signal, no 연등 tag and no 2021 vehicle controller.
  for(const r of seoul.filter(r=>r[1]==='unsignal_intersection')){
    if(basis(r).startsWith('경보(점멸)'))continue;
    assert.match(basis(r),/모두 보행등 없음 · 차량신호 여부 현장 확인/);assert.match(r[9],/2021 차량신호 제어기 연결 없음$/);
    assert.doesNotMatch(r[4],/\(연등\)/);
  }
  assert.ok(seoul.filter(r=>/\(경보\d*\)/.test(r[4])).every(r=>r[1]==='unsignal_intersection'&&basis(r).includes('점멸은 비신호로 분류')));
  assert.equal(seoul.filter(r=>basis(r).startsWith('경보(점멸)')).length,288);
  assert.ok(seoul.some(r=>r[1]==='unknown_intersection'&&basis(r).startsWith('자료 상충')));
  assert.ok(seoul.some(r=>r[1]==='unknown_intersection'&&basis(r).startsWith('연등 표기')));
  assert.equal(manifest.sources['seoul-intersections'].relatedUrl,'https://data.seoul.go.kr/dataList/OA-23081/F/1/datasetView.do');
});
test('official physical and painted hump codes cannot be mixed',()=>{
  for(const row of rows.filter(r=>r[7]==='seoul-humps'))assert.ok(row[1]==='speed_hump'?row[9].endsWith('001'):row[1]==='image_hump'&&row[9].endsWith('002'));
  const seoulHumps=k=>rows.filter(r=>r[7]==='seoul-humps'&&r[1]===k).length;
  assert.equal(seoulHumps('speed_hump'),6791);assert.equal(seoulHumps('image_hump'),10937);
  assert.equal(manifest.excluded['hump:geometry'],656);
});
test('missing source coverage is not a zero-facility claim and geocoded facilities remain approximate',()=>{
  assert.equal(facilityCoverage('seoul').find(c=>c.key==='unsignal_intersection').status,'partial');
  assert.equal(facilityCoverage('gyeonggi').find(c=>c.key==='unsignal_intersection').status,'estimated');
  assert.equal(facilityCoverage('gyeonggi').find(c=>c.key==='unknown_intersection').status,'unavailable');
  assert.equal(facilityCoverage('gyeonggi','failed').find(c=>c.key==='bus_stop').status,'failed');
  assert.ok(rows.filter(r=>['footbridge','roundabout'].includes(r[1])).every(r=>r[10]==='주소 변환 근사위치'));
  assert.ok(rows.filter(r=>r[7]==='yangpyeong-round').every(r=>r[8]===''), 'Publication date must not become a field reference date');
});
test('bus map records are scoped and deduplicated, numbering is stable independent of input order',()=>{
  const bus=busFacilityPoints({busStops:[{id:'1',stationName:'테스트',latitude:scope.lat,longitude:scope.lng,routes:[]},{id:'2',latitude:35,longitude:127}]},scope);
  assert.equal(bus.length,1);assert.ok(bus[0].remark.includes('수동확인필요'));
  const p=selectFacilityRows(rows,scope);const numbered=numberFacilityPoints([...p,...bus,...bus],scope);
  assert.equal(numbered.length,p.length+1);
  assert.deepEqual(numberFacilityPoints([...p,...bus].reverse(),scope),numbered);
  assert.ok(numbered.every(p=>p.roadviewUrl.startsWith('https://map.kakao.com/link/roadview/')));
  assert.throws(()=>numberFacilityPoints(p,scope,1));
});
test('CSV preserves provenance and neutralizes formula cells',()=>{
  const p=numberFacilityPoints([{id:'x',kind:'crosswalk',lat:scope.lat,lng:scope.lng,name:'=1+1',sourceId:'s',positionBasis:'공식 좌표'}],scope);
  const text=facilityCsv(p,{s:{url:'https://www.data.go.kr/',fileVersion:'2026'}});
  assert.ok(text.includes("'=1+1"));assert.ok(text.includes('추가확인필요'));assert.ok(text.includes('https://www.data.go.kr/'));
  assert.equal(text.split('\r\n').length,2);
});
test('Gyeonggi crosswalks come from the full Open API pull, not the capped bulk export',()=>{
  const gg=rows.filter(r=>r[7]==='national-crosswalks');
  assert.equal(gg.length,16971);assert.equal(manifest.sources['national-crosswalks'].count,16971);
  assert.ok(gg.every(r=>r[0].startsWith('gg-crosswalk:')&&r[6]==='경기도'));
  for(const district of ['오산시','의왕시','수원시'])assert.ok(manifest.gyeonggiCrosswalkDistricts.includes(district),district);
  assert.match(manifest.sources['national-crosswalks'].fileVersion,/Open API/);
});
test('Gyeonggi sites outside the crosswalk source are flagged as unsupported, not empty',()=>{
  const d=manifest.gyeonggiCrosswalkDistricts;
  for(const a of ['경기 오산시 성호대로 141','경기도 수원시 팔달구 효원로 241','경기 성남시 분당구 성남대로 997','경기 남양주시 경춘로 1037','경기 의정부시 시민로 1'])assert.equal(gyeonggiCrosswalkSupport(a,d).supported,true,a);
  for(const [a,city] of [['경기 고양시 덕양구 고양시청로 10','고양시'],['경기도 시흥시 시청로 20','시흥시'],['경기 양평군 양평읍 군청앞길 2','양평군'],['경기 군포시 청백리길 6','군포시']]){
    const s=gyeonggiCrosswalkSupport(a,d);assert.deepEqual(s,{city,supported:false},a);
    assert.match(unsupportedCrosswalkNotice(s.city),new RegExp(`^${city}는 .*지원하지 않는 지역`));
  }
  assert.equal(gyeonggiCrosswalkSupport('',d).supported,true);
});
test('경기 intersection candidates come only from non-stacked crosswalk groups and stay labelled as estimates',()=>{
  const gg=rows.filter(r=>r[7]==='gyeonggi-crosswalk-intersections');
  assert.deepEqual([gg.filter(r=>r[1]==='signal_intersection').length,gg.filter(r=>r[1]==='unsignal_intersection').length],[1457,471]);
  assert.equal(manifest.sources['gyeonggi-crosswalk-intersections'].count,gg.length);
  assert.deepEqual(manifest.gyeonggiIntersectionDerivation,{linkMeters:35,stackedLimit:6,maxRadiusMeters:60,stacked_records:2143,signal_intersection:1457,unsignal_intersection:471,too_spread:7});
  assert.ok(gg.every(r=>r[6]==='경기도'&&r[10]==='횡단보도 위치로 추정한 교차로 중심'&&/^횡단보도 \d+개 중 보행자신호등 \d+개 · /.test(r[9])));
  assert.ok(gg.every(r=>(r[1]==='signal_intersection')===!/보행자신호등 0개/.test(r[9])),'signal iff at least one pedestrian signal');
  const stacked=new Map();for(const r of rows.filter(r=>r[7]==='national-crosswalks'))stacked.set(`${r[2]},${r[3]}`,(stacked.get(`${r[2]},${r[3]}`)||0)+1);
  assert.equal([...stacked.values()].filter(n=>n>=6).reduce((a,b)=>a+b,0),2143);
  const near=facilityScope({lat:37.2636,lng:127.0286,region:'gyeonggi',width:2000,height:2000});
  assert.ok(selectFacilityRows(rows,near).some(p=>p.sourceId==='gyeonggi-crosswalk-intersections'),'수원시청 2km has candidates');
});
test('서울 crosswalks use 2026 T-GIS first and keep only uncovered 2021 SHP records',()=>{
  const tgis=rows.filter(r=>r[7]==='seoul-tgis-crosswalks'), old=rows.filter(r=>r[7]==='seoul-crosswalks');
  assert.deepEqual([tgis.length,old.length],[21775,17057]);
  assert.deepEqual(manifest.seoulCrosswalkMerge,{replaceMeters:10,replaced_same_id:19651,replaced_within_10m:401,tgis:21775,kept_2021:17057});
  assert.equal(manifest.sources['seoul-tgis-crosswalks'].count,21775);
  assert.ok(tgis.every(r=>r[1]==='crosswalk'&&r[6]==='서울특별시'&&r[10]==='공식 좌표(T-GIS)'&&/^보행등 [유무] \/ .+ \/ 교차로관리번호 \d+$/.test(r[9])));
  const tgisIds=new Set(tgis.map(r=>r[0].split(':')[1]));
  assert.ok(old.every(r=>!tgisIds.has(r[0].split(':')[1])),'no 2021 record duplicates a T-GIS management number');
  assert.ok(old.every(r=>r[9].startsWith('2021 자료(T-GIS 미수록, 최근 미확인) / 서울시 원본 종류 ')));
  assert.equal(facilityCoverage('seoul').find(c=>c.key==='crosswalk').status,'partial');
  assert.match(manifest.sources['seoul-crosswalks'].note,/T-GIS에 없는 횡단보도만/);
});
test('경기 speed bumps come from the national CSV: painted ones are image humps and stacked points are dropped',()=>{
  const gg=rows.filter(r=>r[7]==='national-speed-bumps');
  assert.deepEqual([gg.filter(r=>r[1]==='speed_hump').length,gg.filter(r=>r[1]==='image_hump').length],[24492,4824]);
  assert.deepEqual([manifest.excluded['national-speed-bumps:stacked'],manifest.excluded['national-speed-bumps:coordinate']],[17427,1081]);
  assert.match(manifest.files['speed-bumps-api.json'],/^[0-9a-f]{64}$/);assert.equal(manifest.files['speed-bumps.csv'],undefined);
  assert.match(manifest.sources['national-speed-bumps'].fileVersion,/Open API/);
  assert.ok(gg.every(r=>r[6]==='경기도'&&r[0].startsWith('gg-speedbump:')&&r[10]==='공식 위경도'));
  assert.ok(gg.every(r=>(r[1]==='image_hump')===r[9].startsWith('형태 가상형')),'가상형 is the only image hump');
  const stacked=new Map();for(const r of gg)stacked.set(`${r[2]},${r[3]}`,(stacked.get(`${r[2]},${r[3]}`)||0)+1);
  assert.ok([...stacked.values()].every(n=>n<3),'no point holds three or more bumps');
  assert.ok(gg.every(r=>r[8]===''||r[8]<='2026-12-04'),'impossible dates such as 2525 are cleared');
  const districts=Object.keys(manifest.gyeonggiSpeedBumpDistricts);
  assert.equal(districts.length,24);assert.ok(!districts.includes('평택시')&&!districts.includes('수원시')&&districts.includes('부천시'));
  assert.equal(facilityCoverage('gyeonggi').find(c=>c.key==='speed_hump').status,'partial');
});
