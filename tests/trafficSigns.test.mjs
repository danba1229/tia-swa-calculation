import test from 'node:test';
import assert from 'node:assert/strict';
import { signScope, selectSigns, layoutSignLabels } from '../lib/trafficSigns.js';
import { loadSignSnapshot, querySeoulSigns } from '../lib/server/seoulSigns.js';
import { classifySign, signRoadviewUrl, visibleSigns } from '../lib/signClassification.js';
import { POLICE_SIGN_CODES } from '../lib/policeSignCodes.js';
import { SEOUL_SIGN_CODE_MAPPINGS, seoulSignDisplayRule } from '../lib/seoulSignCodeMappings.js';

test('sixteen user-approved codes map regardless of remarks while retaining original records', () => {
  const expected = {
    '205-2': '205의2', '206-2': '206의2', '309-2': '309의2', '320-2': '320의2',
    '320-3': '320의3', '320-4': '320의4', '321-2': '321의2', '415-2': '415의2',
    '220-1': '224', '220-2': '224', '220-3': '224', '220-4': '224',
    '220-5': '224', '220-6': '224', '220-7': '224', '220-8': '224',
  };
  assert.deepEqual(SEOUL_SIGN_CODE_MAPPINGS, expected);
  for (const [code, target] of Object.entries(expected)) {
    for (const remark of ['', '30', '40', '직진및유턴', '보행자주의', '소방차 출동시']) {
      const point = { id: 'S:one', source: 'S', label: 'one', sourceIndex: code, lat: 37.48, lng: 127.03, remark };
      const original = structuredClone(point);
      const result = classifySign(point);
      assert.equal(result.label, code === '415-2' ? '?' : target);
      assert.equal(result.policeCode, code === '415-2' ? null : target);
      assert.equal(result.ignored, code === '415-2');
      assert.ok(POLICE_SIGN_CODES.includes(target));
      assert.equal(result.mappingBasis, 'user');
      if (code !== '415-2') assert.match(result.reason, /사용자 지정 매핑.*추가 확인/);
      assert.equal(result.sourceIndex, code);
      assert.ok(result.sourceCodeRemark.endsWith(code));
      assert.equal(result.managementId, 'one');
      assert.equal(result.color, '#2563eb');
      assert.equal(result.roadviewUrl, 'https://map.kakao.com/link/roadview/37.48,127.03');
      assert.deepEqual(point, original);
      assert.equal(classifySign({ ...point, source: 'R' }).policeCode, null);
    }
  }
});

test('fixed-code mapping covers 10213 records alongside the approved 514 families', async () => {
  const { rows } = await loadSignSnapshot();
  let mapped = 0, speedMapped = 0;
  for (const [id, lat, lng, sourceIndex] of rows) {
    const source = id.slice(0, 1);
    const result = classifySign({ id, source, label: id.slice(2), lat, lng, sourceIndex });
    if (Object.hasOwn(SEOUL_SIGN_CODE_MAPPINGS, sourceIndex) && source === 'S') {
      mapped++;
      if (result.policeCode === '224') speedMapped++;
    }
    else if (source === 'S' && sourceIndex.startsWith('514')) assert.equal(result.ignored, true);
    else if (source === 'S' && ['544', '611', '613', '712-1'].includes(sourceIndex)) assert.equal(result.policeCode, { '544': '220', '712-1': '324, 224' }[sourceIndex] || '203');
    else assert.equal(result.policeCode, source === 'S' && POLICE_SIGN_CODES.includes(sourceIndex) && (!sourceIndex.startsWith('4') || ['427', '428'].includes(sourceIndex)) ? sourceIndex : null);
  }
  assert.equal(mapped, 10213);
  assert.equal(speedMapped, 9860);
});

test('514 families prioritize subtype over distance and reject malformed or unrelated suffixes', () => {
  for (const [sourceIndex, expected] of [['514', '417'], ['514-100', '417'], ['514-200', '417'], ['514-400', '417'],
    ['514-1', '418'], ['514-1-50', '418'], ['514-1-200', '418'], ['514-1-600', '418'],
    ['514-2', '419'], ['514-2-100', '419'], ['514-2-400', '419']]) {
    for (const sourceRemark of ['', '2000m', '구간끝 190m', '보수요망']) {
      const point = { id: 'S:one', source: 'S', label: 'one', lat: 37.5, lng: 127, sourceIndex, sourceRemark };
      const result = classifySign(point);
      assert.equal(result.label, '?');
      assert.deepEqual(result.omittedPoliceCodes, [expected]);
      assert.equal(result.sourceIndex, sourceIndex);
      assert.equal(result.sourceRemark, sourceRemark);
      assert.equal(result.mappingBasis, 'user');
      assert.match(result.reason, /보조표지/);
      assert.equal(result.ignored, true);
      assert.equal(classifySign({ ...point, source: 'R' }).label, '?');
    }
  }
  for (const sourceIndex of ['514-Z', '514-1-Z', '514-2-100-extra', '514-100-200', '1514-100', '521', '538', '563']) {
    assert.equal(classifySign({ source: 'S', sourceIndex }).label, '?');
  }
});

test('513 maps only the two approved full phrases after whitespace normalization', () => {
  for (const [sourceRemark, expected] of [['보행자 작동신호기', '407의4'], ['보행자작동신호기', '407의4'],
    ['속도를 줄이시오', '415'], [' 속도를줄이시오 ', '415']]) {
    const result = classifySign({ source: 'S', sourceIndex: '513', sourceRemark });
    assert.equal(result.label, '?');
    assert.deepEqual(result.omittedPoliceCodes, [expected]);
    assert.equal(result.sourceRemark, sourceRemark);
    assert.match(result.reason, /보조표지/);
  }
  for (const sourceRemark of ['', '보행시 작동신호기', '보행자 작동신호기 안내', '여기부터 속도를 줄이시오', '속도를 줄이시오/LED', '신호준수']) {
    assert.equal(classifySign({ source: 'S', sourceIndex: '513', sourceRemark }).label, '?');
  }
  assert.equal(classifySign({ source: 'R', sourceIndex: '513', sourceRemark: '속도를 줄이시오' }).label, '?');
});

test('514 and 513 supplementary records are excluded while source rows remain available', async () => {
  const { rows } = await loadSignSnapshot();
  const counts = {};
  for (const [id, lat, lng, sourceIndex, , , sourceRemark] of rows) {
    if (id[0] !== 'S' || !(sourceIndex.startsWith('514') || sourceIndex === '513')) continue;
    const result = classifySign({ source: 'S', sourceIndex, sourceRemark, lat, lng });
    const key = `${sourceIndex === '513' ? '513' : '514'}:${result.ignored ? 'ignored' : result.label}`;
    counts[key] = (counts[key] || 0) + 1;
  }
  assert.deepEqual(counts, { '514:ignored': 532, '513:ignored': 97 });
});

test('chart number equality never verifies meaning or invents codes for unknown/road signs', () => {
  const base = { id: 'S:one', source: 'S', label: 'one', lat: 37.48, lng: 127.03 };
  assert.equal(POLICE_SIGN_CODES.length, 144);
  for (const code of ['220', '224', '219', '322', '428', '110의2']) {
    const result = classifySign({ ...base, sourceIndex: code });
    assert.equal(result.label, code);
    assert.equal(result.color, '#2563eb');
    assert.equal(result.managementId, 'one');
  }
  for (const code of ['220-0', '220-9', '220-10', '110-2', '309-3', '415-3', '751', '704', '513', '999', '', 'toString', '__proto__']) {
    const result = classifySign({ ...base, sourceIndex: code });
    assert.equal(result.label, '?');
    assert.equal(result.policeCode, null);
  }
  assert.equal(classifySign({ ...base, source: 'R', sourceIndex: '219' }).label, '?');
});

test('Seoul codes remain verbatim in notes and every source uses the same color', () => {
  for (const [source, code] of [['S', '220-1'], ['S', '751'], ['S', '219'], ['R', '3방향표지']]) {
    const point = { id: `${source}:one`, source, label: 'one', sourceIndex: code, lat: 37.48, lng: 127.03 };
    const result = classifySign(point);
    assert.equal(result.sourceIndex, code);
    assert.ok(result.sourceCodeRemark.endsWith(code));
    assert.equal(result.color, '#2563eb');
    assert.equal(result.roadviewUrl, 'https://map.kakao.com/link/roadview/37.48,127.03');
    assert.equal(result.managementId, 'one');
    assert.equal(Object.hasOwn(result, 'verified'), false, 'Color does not communicate verification');
  }
});

test('roadview links use latitude then longitude and reject absent or invalid coordinates', () => {
  assert.equal(signRoadviewUrl({ lat: 37.483625, lng: 127.032683 }), 'https://map.kakao.com/link/roadview/37.483625,127.032683');
  for (const patch of [{ lat: null }, { lat: '' }, { lng: undefined }, { lng: ' ' }, { lat: Infinity }, { lng: 'javascript:bad' }, { lat: 91 }, { lng: 181 }]) assert.equal(signRoadviewUrl({ lat: 37.48, lng: 127.03, ...patch }), null);
});

test('Seocho display excludes 704 and maps the actual 751 remark without guessing composites', async () => {
  const result = await querySeoulSigns({ lat: 37.483625, lng: 127.032683, width: 500, height: 500 });
  assert.equal(result.points.length, 119);
  const classified = visibleSigns(result.points);
  assert.equal(classified.length, 101);
  assert.ok(classified.every(p => p.color === '#2563eb'));
  assert.ok(classified.every(p => p.sourceCodeRemark.includes(p.sourceIndex)));
  assert.equal(classified.filter(p => p.mappingBasis === 'code-match').length, 81);
  const mapped = classified.filter(p => p.mappingBasis === 'user');
  assert.equal(mapped.length, 9);
  assert.equal(mapped.filter(p => p.sourceIndex === '220-1' && p.policeCode === '224').length, 5);
  assert.equal(mapped.find(p => p.sourceIndex === '751' && p.policeCode === '224').sourceRemark, '30/LED');
  assert.equal(mapped.filter(p => p.sourceRemark === '어린이보호구역/30' && p.label === '324, 224').length, 2);
  assert.equal(classified.filter(p => p.policeCode).length, 90);
  assert.equal(classified.filter(p => p.label === '?').length, 11);
});

test('751 generalizes speed and release phrases and excludes blank or right-turn-only remarks', () => {
  const base = { source: 'S', sourceIndex: '751', label: 'one', lat: 37.5, lng: 127 };
  for (const [sourceRemark, codes] of [
    ['30', ['224']], ['30/LED', ['224']], ['30 / LED', ['224']],
    ['20', ['224']], ['50', ['224']], ['80/LED', ['224']], ['130km/h', ['224']],
    ['최고속도제한 40 해제', ['224', '427']], ['속도해제(30)', ['224', '427']],
    ['30속도 해제', ['224', '427']], ['50 km 속도제한 해제', ['224', '427']],
    ['30 해제', ['224', '427']], ['30해제 / LED', ['224', '427']],
    ['여기부터 속도를 줄이시오', ['415']], ['여기부터 속도를줄이시오 / LED', ['415']],
    ['어린이보호구역 해제', ['324', '427']], ['어린이보호 해제', ['324', '427']],
    ['30/여기부터속도를줄이시오/LED', ['224']], ['30 여기부터 속도를 줄이시오', ['224']],
    ['어린이보호구역 30', ['324', '224']], ['어린이보호구역/30', ['324', '224']],
    ['30, 여기부터 속도를 줄이시오', ['224']], ['30, 여기부터 속도를 줄이시오 / LED', ['224']],
    ['여기부터 300m 속도를 줄이시오', ['418', '415']], ['여기부터300m속도를줄이시오/LED', ['418', '415']],
    ['어린이보호구역', ['324']], ['어린이 보호구역 / LED', ['324']],
  ]) {
    const result = classifySign({ ...base, sourceRemark });
    assert.deepEqual(result.policeCodes, codes);
    assert.equal(result.label, codes.join(', ') || '?');
    assert.equal(result.ignored, codes.length === 0);
    assert.equal(result.sourceRemark, sourceRemark);
    assert.equal(result.mappingBasis, 'user');
  }
  for (const sourceRemark of ['LED', ' led / ', '', '  ', '우회전시', '우회전시 / LED', '07:00~21:00 토요일 공휴일 제외', '07:00 ~ 21:00 / 토요일 공휴일 제외', '여기부터', '여기부터/LED', '여기부터 / LED', 'LED 여기부터', '07:00~10:00 17:00~21:00 토요일 공휴일 제외', '07:00~10:00 / 17:00~21:00 토요일 공휴일 제외 / LED', '사고잦은곳', '사고 잦은 곳 / LED']) assert.equal(visibleSigns([{ ...base, sourceRemark }]).length, 0);
  for (const sourceRemark of ['219', '0', '30m', '안전속도50', '30/40', '1/20', '10/2', '30 주의', '30,40', '사고잦은곳 전방100m', '높이 미확인', '어린이보호구역40 진입금지']) {
    const result = classifySign({ ...base, sourceRemark });
    assert.equal(result.label, '?');
    assert.equal(result.ignored, true);
  }
  assert.equal(classifySign({ ...base, source: 'R', sourceRemark: '30 해제' }).label, '?');
});

test('ignored source codes are removed from display only, not raw records or other sources', () => {
  const points = ['704', '750', '232', '540', '543', '532', '534', '559', '751'].map(sourceIndex => ({ source: 'S', sourceIndex, label: sourceIndex, sourceRemark: '미지정 문구' }));
  const original = structuredClone(points);
  assert.deepEqual(visibleSigns(points).map(p => p.sourceIndex), []);
  assert.deepEqual(points, original);
  assert.equal(visibleSigns(points.map(p => ({ ...p, source: 'R' }))).length, points.length);
  for (const sourceIndex of ['540-1', '543-1', '532-1', '534-1', '559-1']) {
    assert.equal(classifySign({ source: 'S', sourceIndex, sourceRemark: '보행신호시' }).ignored, true);
  }
});

test('526 requires an explicit one-way arrow direction and preserves incomplete remarks', () => {
  for (const [sourceRemark, code] of [['일방통행 (오른쪽 화살표)', '326'], ['일방통행→', '326'],
    ['학교내 일방통행(좌측)', '327'], ['일방통행←', '327'], ['일방통행 위쪽', '328'], ['일방통행(↑)', '328']]) {
    const point = { source: 'S', sourceIndex: '526', sourceRemark };
    const result = classifySign(point);
    assert.equal(result.policeCode, code);
    assert.equal(result.sourceRemark, sourceRemark);
    assert.equal(result.mappingBasis, 'user');
    assert.equal(classifySign({ ...point, source: 'R' }).policeCode, null);
  }
  for (const sourceRemark of ['', '일방통행', '학교내 일방통행', '학교앞', '일반통행', '일방통행(오른쪽/왼쪽)', '일방통행 우측통행 주의', '일방통행(좌측 화살표 철거)']) {
    const result = classifySign({ source: 'S', sourceIndex: '526', sourceRemark, direction: '002' });
    assert.equal(result.policeCode, null);
    assert.equal(result.label, '일방');
    assert.equal(result.displayOnly, true);
    assert.deepEqual(result.policeCodes, []);
    assert.match(result.reason, /방향이 미확인/);
    assert.equal(result.ignored, false);
  }
});

test('distance templates map type independently of distance and retain unrecognized contexts', () => {
  for (const sourceIndex of ['521', '538', '563']) {
    for (const [sourceRemark, code] of [['100m 앞부터', '401'], ['전방10m부터', '401'], ['전방 0.5km 앞부터', '401'],
      ['여기부터500M', '402'], ['여기서부터 300m', '402'], ['구간시작 100m', '417'], ['구간 내', '418'],
      ['구간끝 30m', '419'], ['↑ 전방 50m', '422'], ['전방50m ↑', '422'], ['100', '425'], ['250m', '425'], ['전방100m', '422'],
      ['좌측 전방 50m', '421'], ['우전방5m', '420'], ['전방100m육교', '422'],
      ['여기부터100m (휴교일제외)', '402'], ['SCHOOL20 M 여기부터300M', '402'],
      ['전방 250m 시간X학교앞', '422'], ['160m 유치원앞', '425']]) {
      const point = { source: 'S', sourceIndex, sourceRemark };
      const result = classifySign(point);
      assert.equal(result.policeCode, null);
      assert.deepEqual(seoulSignDisplayRule(point).codes, [code]);
      assert.deepEqual(result.omittedPoliceCodes, [code]);
      assert.equal(result.ignored, true);
      assert.equal(result.sourceRemark, sourceRemark);
      assert.equal(result.mappingBasis, 'user');
      assert.equal(classifySign({ ...point, source: 'R' }).policeCode, null);
    }
    for (const sourceRemark of ['', '250ㅡ', '시간X', '목동교방향70m', '막다른길진입금지', '교차로내주차금지',
      '구간끝130m 구간내200m', '200m앞부터/LED', '구간시작점검', '전방#', '100m/200m', '전방100m높이4.5m']) {
      assert.equal(classifySign({ source: 'S', sourceIndex, sourceRemark }).policeCode, null);
    }
  }
  assert.equal(classifySign({ source: 'S', sourceIndex: '559', sourceRemark: '보행신호시' }).policeCode, null);
});

test('distance supplementary families are hidden while 526 retains approved one-way text', async () => {
  const { rows } = await loadSignSnapshot();
  const counts = {};
  for (const [id, , , sourceIndex, , , sourceRemark] of rows) {
    if (id[0] !== 'S' || !['526', '521', '538', '563', '540', '543', '532', '534', '559'].includes(sourceIndex)) continue;
    const result = classifySign({ source: 'S', sourceIndex, sourceRemark });
    const key = `${sourceIndex}:${result.ignored ? 'ignored' : result.label}`;
    counts[key] = (counts[key] || 0) + 1;
  }
  assert.deepEqual(counts, {"521:ignored": 198, "538:ignored": 91, "563:ignored": 23, "532:ignored": 35, "559:ignored": 41, "540:ignored": 25, "526:일방": 165, "534:ignored": 8, "543:ignored": 5});
});

test('751 raw remark ingestion reconciles all records with exact mapping and exclusion totals', async () => {
  const { rows } = await loadSignSnapshot();
  const counts = {};
  for (const [id, lat, lng, sourceIndex, , , sourceRemark] of rows) {
    if (id[0] !== 'S' || sourceIndex !== '751') continue;
    const p = classifySign({ id, label: id.slice(2), source: 'S', sourceIndex, sourceRemark, lat, lng });
    const key = p.ignored ? 'ignored' : p.label;
    counts[key] = (counts[key] || 0) + 1;
  }
  assert.deepEqual(counts, {"111": 46, "112": 35, "113": 6, "114": 4, "132": 175, "134": 84, "227": 5, "325": 2, "213, 327": 8, "214, 326": 5, "220": 112, "221": 15, "224": 4680, "302": 4, "318": 27, "323": 57, "324": 96, "427": 26, "428": 11, "220, 221, 222": 409, "ignored": 11564, "415": 1564, "415, 420": 59, "415, 421": 11, "418, 415": 262, "418, 415, 420": 13, "418, 415, 421": 1, "324, 224, 427": 6, "224, 427": 1454, "324, 427": 483, "324, 224": 169, "323, 427": 42, "323, 224": 24, "일방": 47, "221, 222": 7, "302, 427": 28, "303, 427": 2, "220, 221": 3, "323, 224, 427": 1, "220, 222": 1});
});

test('all unmatched safety signs are hidden while retained numbers, labels and road signs survive', async () => {
  const { rows } = await loadSignSnapshot();
  const counts = {};
  for (const [id, lat, lng, sourceIndex, , , sourceRemark] of rows) {
    const point = { id, label: id.slice(2), source: id[0], lat, lng, sourceIndex, sourceRemark };
    const result = classifySign(point);
    const state = result.ignored ? 'excluded' : result.displayOnly ? 'text' : result.policeCode ? result.mappingBasis : 'unmapped';
    const key = `${point.source}:${state}`;
    counts[key] = (counts[key] || 0) + 1;
    if (point.source === 'S') assert.notEqual(state, 'unmapped');
    assert.equal(result.sourceRemark, sourceRemark);
    assert.equal(result.managementId, point.label);
  }
  assert.deepEqual(counts, {"S:user": 20197, "S:code-match": 149512, "R:unmapped": 12008, "S:excluded": 50166, "S:text": 212});
  const points = [
    { source: 'S', sourceIndex: '513', sourceRemark: '미지정 문구' },
    { source: 'S', sourceIndex: '513', sourceRemark: '속도를 줄이시오' },
    { source: 'S', sourceIndex: '526', sourceRemark: '' },
    { source: 'S', sourceIndex: '751', sourceRemark: '30/여기부터 속도를 줄이시오' },
    { source: 'R', sourceIndex: '513', sourceRemark: '' },
  ];
  const original = structuredClone(points);
  assert.deepEqual(visibleSigns(points).map(p => p.label), ['일방', '224', '?']);
  assert.deepEqual(points, original);
});

test('labels avoid reserved legend area without discarding any points', () => {
  const points = Array.from({ length: 20 }, (_, i) => ({ id: String(i), label: '219', number: i, x: 610 + i * 8, y: 370 + i * 5 }));
  const legend = { x: 664, y: 328, w: 228, h: 248 };
  const result = layoutSignLabels(points, 900, 600, '0', [legend]);
  assert.equal(result.points.length, points.length);
  assert.ok(result.labels.length > 0);
  for (const { box: b } of result.labels) assert.ok(b.x + b.w <= legend.x || b.x >= legend.x + legend.w || b.y + b.h <= legend.y || b.y >= legend.y + legend.h);
});

test('sign scope rejects missing, non-finite, oversized and non-Seoul coordinates', () => {
  const input = { lat: 37.48, lng: 127.03, width: 500, height: 800 };
  for (const patch of [{ lat: '' }, { lng: null }, { width: 0 }, { height: 10001 }, { lat: 35.1 }, { width: Infinity }]) assert.throws(() => signScope({ ...input, ...patch }));
  const scope = signScope(input);
  assert.ok(Math.abs((scope.north - scope.south) * 111320 - 800) < 1e-6);
  assert.ok(Math.abs((scope.east - scope.west) * 111320 * Math.cos(input.lat * Math.PI / 180) - 500) < 1e-6);
});

test('rectangular selection includes edges, preserves official identifiers and deterministically sorts', () => {
  const scope = { north: 2, south: 1, west: 1, east: 2 };
  const a = ['S:04-0000000001', 2, 1, '322', '', '001'];
  const b = ['R:공식-서울-1', 1, 2, '3방향표지', '', ''];
  const outside = ['S:outside', 2.000001, 1, '', '', ''];
  const result = selectSigns([b, outside, a], scope);
  assert.deepEqual(result.map(p => p.label), ['04-0000000001', '공식-서울-1']);
  assert.deepEqual(result, selectSigns([a, outside, b], scope));
  assert.throws(() => selectSigns([a, b], scope, 1), /범위를 줄여/);
});

test('official snapshot counts reconcile, identifiers unique and coordinates valid', async () => {
  const { rows, manifest } = await loadSignSnapshot();
  assert.equal(rows.length, 232095);
  assert.equal(new Set(rows.map(r => r[0])).size, rows.length);
  assert.ok(rows.every(r => Number.isFinite(r[1]) && Number.isFinite(r[2])));
  assert.equal(manifest.sources[0].rawCount - 720 - 20, manifest.counts.S);
  assert.equal(manifest.sources[1].rawCount - 8 - 4, manifest.counts.R);
  const result = await querySeoulSigns({ lat: 37.483, lng: 127.034, width: 500, height: 500 });
  assert.ok(result.points.length > 0);
  assert.ok(result.points.every(p => p.lat >= result.scope.south && p.lat <= result.scope.north && p.lng >= result.scope.west && p.lng <= result.scope.east));
});

test('callouts retain real point locations and never overlap or clip official labels', () => {
  const points = Array.from({ length: 40 }, (_, i) => ({ id: `S:${i}`, label: `04-${String(i).padStart(10, '0')}`, number: i + 1, x: 250 + i % 3, y: 230 + i % 5 }));
  const original = structuredClone(points);
  const { labels, points: visible } = layoutSignLabels(points, 900, 600, 'S:39');
  assert.deepEqual(points, original);
  assert.equal(visible.length, 40);
  assert.equal(labels[0].id, 'S:39', 'Selected coincident point receives priority');
  assert.ok(labels.length > 0 && labels.length < points.length, 'Dense points remain while labels are selectively shown');
  for (const p of labels) {
    assert.ok(p.box.x >= 8 && p.box.x + p.box.w <= 858 && p.box.y >= 8 && p.box.y + p.box.h <= 564);
    for (const q of labels) if (p !== q) assert.ok(p.box.x + p.box.w <= q.box.x || q.box.x + q.box.w <= p.box.x || p.box.y + p.box.h <= q.box.y || q.box.y + q.box.h <= p.box.y);
  }
});
test('match level: chart number equal to the Seoul code (notation aside) is exact, everything else shown is partial', async () => {
  const { rows } = await loadSignSnapshot(); const levels = {};
  for (const [id, lat, lng, sourceIndex, , , sourceRemark] of rows) {
    const r = classifySign({ id, source: id[0], label: id.slice(2), lat, lng, sourceIndex, sourceRemark: sourceRemark || '' });
    if (!r.ignored) levels[`${id[0]}:${r.matchLevel}`] = (levels[`${id[0]}:${r.matchLevel}`] || 0) + 1;
  }
  assert.deepEqual(levels, { 'S:exact': 149827, 'S:partial': 20094, 'R:null': 12008 });
  const level = (sourceIndex, sourceRemark = '') => classifySign({ id: 'S:x', source: 'S', label: 'x', lat: 37.5, lng: 127, sourceIndex, sourceRemark }).matchLevel;
  assert.equal(level('219'), 'exact'); assert.equal(level('205-2'), 'exact');
  assert.equal(level('219', '주차금지, 견인지역'), 'partial'); assert.equal(level('220-1'), 'partial');
  assert.equal(level('751', '30'), 'partial'); assert.equal(level('712-1'), 'partial');
});
test('301 "일반승용차로" lane plates are hidden in the police view; other 301 records stay exact', () => {
  const sign = sourceRemark => classifySign({ id: 'S:x', source: 'S', label: 'x', lat: 37.59, lng: 127.06, sourceIndex: '301', sourceRemark });
  for (const remark of ['일반승용차로', '일반 승용차로']) assert.equal(sign(remark).ignored, true, remark);
  for (const remark of ['', '자동차전용도로']) { const r = sign(remark); assert.equal(r.ignored, false); assert.equal(r.policeCode, '301'); assert.equal(r.matchLevel, 'exact'); }
  assert.equal(visibleSigns([{ id: 'S:x', source: 'S', label: 'x', lat: 37.59, lng: 127.06, sourceIndex: '301', sourceRemark: '일반승용차로' }], 'seoul').length, 1, 'still shown in the Seoul view');
});
