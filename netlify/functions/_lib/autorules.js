'use strict';
// 자동 지시 서버 규칙 3건(카드 10, v417 — 09_조사_문서/착수브리핑_카드10_자동지시_20261102.md §3, PM 11/3 13:15 "착수").
// site G2-a 현장 대장 미입력 월 1회 · veh G1 차량 정기검사 D-90 · worker P0 일용직 인적사항 월 1회.
// 결정적 집계(모델 호출 없음). 산출물은 id·수만 — 이름·생년월일·연락처 값은 어디에도 싣지 않는다(브리핑 §8).
// 같은 함수를 ① 서버 autotask_facts(appdata autotask.py가 호출 — 생성 여부는 규칙 스위치 settings:autotask) ② 완료 신호(_lib/doneif.js: 다음 회차 미입력 0 → 승인 대기)가 쓴다.
const GREY = ['말소예정', '매각', '검사보류'];   // 앱 isGreyState·autotask.py GREY와 동일
const VEH90_MIN = 31, VEH90_MAX = 90;           // D-90 구간: 기존 D-30(≤30)이 이미 잡는 날은 뺀다(같은 auto_key라 live면 서버가 먼저 만들 뿐)
const CEQ_SIZE = '건설기계', CEQ31 = 31;          // C185 판4 ⑦: 규모 칸 끝 값(앱 VEH_SIZE_DEF·근거 표 attr.size 끝 값과 같은 글자) · 정기검사 31일 전(봇 autotask.py CEQ31과 같은 수 — 앱 runAutoTaskGen은 31을 갖지 않음)
const WK_SINCE_YEAR = 2025;                      // 일용직 셈 범위 = 2025년 이후 참여자(PM 10/1 '우선')

function live(items) { return (Array.isArray(items) ? items : []).filter(function (x) { return x && typeof x === 'object' && x.del !== 1; }); }
function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')); }
function dayDiff(dateStr, today) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr || ''));
  if (!m) return null;
  const t = String(today).split('-');
  const a = Date.UTC(+m[1], +m[2] - 1, +m[3]), b = Date.UTC(+t[0], +t[1] - 1, +t[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((a - b) / 86400000);
}
function asList(v) { return Array.isArray(v) ? v : []; }
function blank(s) { return !String(s == null ? '' : s).trim(); }

// ---- 3-1 site G2-a: 현장 대장 미입력 ----
// 준설(dredge) 행의 투입 근로자 0명 + 철거·준설 행의 소재지(site) 공란. 석면(asbestos) 행의 근로자 없음은 확인목록 판단 대기와 겹쳐 제외(브리핑 3-1 [추정]).
// 반환 {count(행 수, 중복 없음), ids, seqs, by:{dredge_workers, site_blank:{dredge, demolition}}}
function siteMissing(asbRows) {
  const rows = live(asbRows);
  const hit = {}; const by = { dredge_workers: 0, site_blank: { dredge: 0, demolition: 0 } };
  rows.forEach(function (r) {
    const kind = String(r.kind || 'asbestos');
    let miss = false;
    if (kind === 'dredge' && !asList(r.worker_ids).length) { by.dredge_workers++; miss = true; }
    if ((kind === 'dredge' || kind === 'demolition') && blank(r.site)) { by.site_blank[kind]++; miss = true; }
    if (miss) hit[r.id] = r;
  });
  const ids = Object.keys(hit);
  return { count: ids.length, ids: ids, seqs: ids.map(function (id) { return hit[id].seq; }).filter(function (x) { return x != null; }), by: by, total: rows.length };
}

// ---- 3-2 veh G1: 정기검사 D-90 ----
// 회색 3종 제외 · insp_due가 오늘부터 31~90일 · 같은 auto_key(veh:<id>:insp:<만료일>)가 col:tasks에 이미 있으면 겹침(overlap)으로 세고 후보에서 뺀다.
// 종류(kind) 칸에 건설기계류 글(굴삭기·지게차·크레인·덤프·로더·건설기계)이 있는 행은 flag(건설기계 D-31은 G2 뒤 — 브리핑 3-2 ⓑ).
const RE_CONSTR = /굴삭기|굴착기|지게차|크레인|로더|불도저|건설기계|덤프/;
function veh90(vehRows, today, existingKeys) {
  const have = {}; asList(existingKeys).forEach(function (k) { have[String(k)] = 1; });
  const items = []; let overlap = 0; const flags = [];
  live(vehRows).forEach(function (v) {
    if (GREY.indexOf(String(v.state || '')) >= 0) return;
    if (isCeq(v)) return;   // C185 판4 ⑦: 규모 '건설기계'는 90일 규칙에서 늘 뺌(31일 전 규칙 veh_ceq31 몫 — 이 규칙의 스위치·근거 승격과 무관)
    if (!isDate(v.insp_due)) return;
    const d = dayDiff(v.insp_due, today);
    if (d === null || d < VEH90_MIN || d > VEH90_MAX) return;
    const key = 'veh:' + v.id + ':insp:' + v.insp_due;
    if (have[key]) { overlap++; return; }
    items.push({ id: v.id, due: v.insp_due, days: d, key: key });
    if (RE_CONSTR.test(String(v.kind || '') + ' ' + String(v.type || ''))) flags.push(v.id);
  });
  items.sort(function (a, b) { return a.days - b.days; });
  return { count: items.length, items: items, overlap: overlap, flags: flags, window: [VEH90_MIN, VEH90_MAX] };
}

// ---- C185 판4 ⑦ 건설기계 정기검사 31일 전 ----
// 규모(size)가 '건설기계' ∧ 회색 3종 아님 ∧ 검사 만기가 날짜 ∧ 오늘부터 정확히 31일 · 같은 키(veh:<id>:insp:<만료일> — 30일 전 지시와 같은 키)가 있으면 겹침으로 셈
function isCeq(v) { return !!(v && typeof v === 'object' && String(v.size || '') === CEQ_SIZE); }
function ceq31(vehRows, today, existingKeys) {
  const have = {}; asList(existingKeys).forEach(function (k) { have[String(k)] = 1; });
  const rows = live(vehRows), items = []; let overlap = 0, ceq = 0;
  rows.forEach(function (v) {
    if (!isCeq(v)) return;
    ceq++;
    if (GREY.indexOf(String(v.state || '')) >= 0) return;
    if (!isDate(v.insp_due)) return;
    if (dayDiff(v.insp_due, today) !== CEQ31) return;
    const key = 'veh:' + v.id + ':insp:' + v.insp_due;
    if (have[key]) { overlap++; return; }
    items.push({ id: v.id, no: String(v.no || ''), due: v.insp_due, key: key });
  });
  return { count: items.length, items: items, overlap: overlap, ceq: ceq, total: rows.length };
}

// ---- C185 판5 ⑤ 현장 실적 신고 대상(evrules 계획 함수와 doneif 신호가 같이 씀) ----
// 대상 = 대장의 살아 있는 줄 ∧ 종결(status 'done') ∧ 끝난 날 end의 연도 = year ∧ 신고번호 빈칸(대장 ks.no · 연결 계약(con_id)의 어느 단계 vals.ks_no — 건너뛴 단계 빼고) ∧
//   그 계약의 계약별 할 일이 없음(지우지 않은 지시의 con_ref = con_id — 열림·완료 모두 '있음' · 제목은 보지 않음 — 착수계획 검토 8) · 끝난 날이 빈 종결 줄 = 대상 아님(수만)
const KS_FROM = '01-15', KS_DUE = '02-15';   // 건설산업기본법 시행규칙 22조①(2월 15일) — 앱 csNextFeb15와 같은 날
function ksConNo(c) { let v = ''; (c && Array.isArray(c.pipes) ? c.pipes : []).forEach(function (p) { ((p && Array.isArray(p.stages)) ? p.stages : []).forEach(function (s) { const x = (s && s.status !== 'skipped' && s.vals) ? s.vals.ks_no : ''; if (!v && x !== undefined && x !== null && String(x).trim()) v = String(x); }); }); return v; }
// 31-C389: 청구 상신 때 실적신고·대장 종결 단계 '없음'을 고른 계약(ks_stage 객체 ∧ v 'none' — 앱 csKsNone과 같은 식) — 앱이 그 계약의 2/15 할 일을 만들지 않으므로
//   '계약별 할 일 없음'으로 묶음 대상에 다시 들어가지 않게 뺌(수만 ks_none · 번호가 있으면 종전대로 번호 있음)
//   단, 원 계약 줄(main)의 전용 단계 '실적신고·대장 종결'(이름 비교 공백 무시 — 앱 csKsKind "ks"와 같은 비교)이 done이면 없음 아님(종전) · 건너뜀·단계 없음 = 없음 그대로
const KS_STAGE_NAME = '실적신고·대장 종결';   // 앱 CS_KS_STAGE_NAME과 같은 이름
function ksStageDone(c) { const n = KS_STAGE_NAME.replace(/\s+/g, ''); const p = (c && Array.isArray(c.pipes) ? c.pipes : []).find(function (x) { return x && x.key === 'main'; }); return !!(p && Array.isArray(p.stages) && p.stages.some(function (s) { return !!s && s.status === 'done' && String(s.name || '').replace(/\s+/g, '') === n; })); }
function ksConNone(c) { const k = c ? c.ks_stage : null; return !!(k && typeof k === 'object' && k.v === 'none') && !ksStageDone(c); }
function ksTargets(sites, contracts, tasks, year) {
  const con = {}; live(contracts).forEach(function (c) { if (c && c.id) con[c.id] = c; });
  const ref = {}; asList(tasks).forEach(function (t) { if (t && t.del !== 1 && t.con_ref) ref[String(t.con_ref)] = 1; });
  const out = { done: 0, numbered: 0, has_task: 0, no_end: 0, ks_none: 0, ids: [], seqs: [] }, y = String(year);
  live(sites).forEach(function (r) {
    if (r.status !== 'done') return;
    if (!isDate(r.end)) { out.no_end++; return; }
    if (String(r.end).slice(0, 4) !== y) return;
    out.done++;
    const no = (r.ks && typeof r.ks === 'object' && String(r.ks.no == null ? '' : r.ks.no).trim()) || (r.con_id ? ksConNo(con[r.con_id]) : '');
    if (no) { out.numbered++; return; }
    if (r.con_id && ksConNone(con[r.con_id])) { out.ks_none++; return; }   // 31-C389
    if (r.con_id && ref[String(r.con_id)]) { out.has_task++; return; }
    out.ids.push(r.id); if (r.seq != null) out.seqs.push(r.seq);
  });
  out.count = out.ids.length;
  return out;
}
function ksWindow(today) { const y = String(today).slice(0, 4); return String(today) >= y + '-' + KS_FROM && String(today) <= y + '-' + KS_DUE; }

// ---- 3-3 worker P0: 일용직 인적사항 ----
// 생년월일 6자리 정규화: '81.08.17'·'810817'·'1981-08-17' → '810817'. 월 01~12·일 01~31이 아니면 빈칸(=미입력).
function birth6(s) {
  const d = String(s == null ? '' : s).replace(/\D/g, '');
  const six = d.length === 8 ? d.slice(2) : (d.length === 6 ? d : '');
  if (!six) return '';
  const mo = Number(six.slice(2, 4)), da = Number(six.slice(4, 6));
  if (mo < 1 || mo > 12 || da < 1 || da > 31) return '';
  return six;
}
// 범위 = 시작일이 sinceYear년 이후인 대장 행의 worker_ids(중복 제거). 반환 {scope, birth_blank, phone_blank, dup_pairs, ids_birth_blank, total_live, ref:{birth_blank_all, phone_blank_all}}
function wkMissing(workerRows, asbRows, sinceYear) {
  const since = String(sinceYear || WK_SINCE_YEAR) + '-01-01';
  const ws = live(workerRows);
  const byId = {}; ws.forEach(function (w) { byId[w.id] = w; });
  const scope = {};
  live(asbRows).forEach(function (r) { if (String(r.start || '') >= since) asList(r.worker_ids).forEach(function (id) { if (byId[id]) scope[id] = 1; }); });
  const ids = Object.keys(scope);
  const blankB = ids.filter(function (id) { return !birth6(byId[id].birth); });
  const blankP = ids.filter(function (id) { return blank(byId[id].phone); });
  // 동명이인 의심(이름만 같음) — 수만 센다(이름 값은 내보내지 않음)
  const names = {}; ws.forEach(function (w) { const n = String(w.name || '').replace(/\s+/g, '').trim(); if (n) names[n] = (names[n] || 0) + 1; });
  let dup = 0; Object.keys(names).forEach(function (n) { if (names[n] > 1) dup += names[n] * (names[n] - 1) / 2; });
  return { scope: ids.length, birth_blank: blankB.length, phone_blank: blankP.length, dup_pairs: dup, ids_birth_blank: blankB, total_live: ws.length,
    ref: { birth_blank_all: ws.filter(function (w) { return !birth6(w.birth); }).length, phone_blank_all: ws.filter(function (w) { return blank(w.phone); }).length } };
}

// 월 키 — KST 날짜 기준(브리핑 3-1: 러너 UTC 날짜로 세면 08:10 정시 기동 때 전날·월초엔 전월)
function monthKeyOf(today) { return String(today).slice(0, 7); }

// ---- P1 판2(원장 T693·T364): 차량 만기 '다시 지시' — 기존 D-30 차량 규칙(veh:<id>:<insp|ins>:<만료일>, 스위치 무관)에 더한 갈래 ----
// 만료일이 오늘보다 앞(지남)인데 그 만료일 키의 지시가 이미 완료(done)되어 같은 키로는 다시 생기지 않는 차 → 키 끝에 ':re:<YYYY-MM>'(달마다 한 번) 붙여 새 지시.
// 조건: 회색 3종 제외 · 같은 만료일 키(원 키 + ':re:' 키들, 지운 것 제외) 중 완료가 1건 이상 · 진행·보류·승인 대기 0건 · 이번 달 다시 키가 없음(지운 것 포함 — 지웠으면 다음 달).
// 앱 index.html vehRedoItems와 같은 규칙(uismoke P1 판2가 같은 표본에서 대조). 반환 [{auto_key, id, kind, due, days, title, detail}] — 이름·연락처 없음(차번호는 기존 D-30 제목과 같음).
const VEH_DUE_KIND = { insp: { f: 'insp_due', label: '정기검사' }, ins: { f: 'ins_due', label: '보험' } };
function vehRedo(vehRows, taskRows, today) {
  const vt = live(taskRows).filter(function (t) { return typeof t.auto_key === 'string' && t.auto_key.indexOf('veh:') === 0; });
  const anyKey = {}; asList(taskRows).forEach(function (t) { if (t && typeof t.auto_key === 'string') anyKey[t.auto_key] = 1; });
  const out = [];
  live(vehRows).forEach(function (v) {
    if (GREY.indexOf(String(v.state || '')) >= 0) return;
    ['insp', 'ins'].forEach(function (kind) {
      const cur = v[VEH_DUE_KIND[kind].f];
      if (!isDate(cur)) return;
      const dd = dayDiff(cur, today);
      if (dd === null || dd >= 0) return;   // 지난 것만
      const base = 'veh:' + v.id + ':' + kind + ':' + cur;
      const same = vt.filter(function (t) { return t.auto_key === base || t.auto_key.indexOf(base + ':re:') === 0; });
      if (!same.some(function (t) { return t.status === 'done'; })) return;
      if (same.some(function (t) { return t.status !== 'done'; })) return;
      const key = base + ':re:' + monthKeyOf(today);
      if (anyKey[key]) return;
      const lb = VEH_DUE_KIND[kind].label;
      out.push({ auto_key: key, id: v.id, kind: kind, due: cur, days: dd,
        title: (String(v.no || '') || '차량') + ' ' + lb + ' 갱신 — 다시(완료 뒤 만기일 그대로)',
        detail: '지난 지시는 완료됐지만 차량 ' + lb + ' 만기일이 ' + cur + ' 그대로입니다. 갱신했으면 완료할 때 새 만기일을 넣어 주세요.' });
    });
  });
  return out;
}
function siteKey(today) { return 'site:missing:' + monthKeyOf(today); }
function wkKey(today) { return 'wk:missing:' + monthKeyOf(today); }

// 산출물 PII 가드 — 값 문자열에 한글 이름 꼴·전화번호·생년월일(6자리 숫자)이 들어가면 거부(브리핑 §7 1회차 중단 조건). id·수·날짜·키만 통과.
function piiScan(obj) {
  const s = JSON.stringify(obj || {});
  if (/01[016789]-?\d{3,4}-?\d{4}/.test(s)) return 'PHONE';
  if (/"(?:name|이름|birth|생년월일|phone|연락처)":/.test(s)) return 'FIELD';
  return '';
}

module.exports = { GREY, VEH90_MIN, VEH90_MAX, CEQ_SIZE, CEQ31, isCeq, ceq31, KS_FROM, KS_DUE, ksConNo, ksConNone, ksTargets, ksWindow, WK_SINCE_YEAR, live, isDate, dayDiff, siteMissing, veh90, birth6, wkMissing, monthKeyOf, siteKey, wkKey, piiScan, VEH_DUE_KIND, vehRedo };
