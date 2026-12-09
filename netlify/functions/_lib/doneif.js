'use strict';
// 공통 done_if 워커 라이브러리(공통 기반 2, v397 — 업무별 최적화 설계 3-14 appr A3ⓑ·A4 · 착수 브리핑 A5). 순수 함수 — servertest 절 51 대상.
// 데이터 사건(신호) → 열린 자동 지시를 '승인 대기(review)·done_by 앱 기준'으로만 올린다(done 자동 종결 아님 — 카드 1-5 추천안, 규정 §6② 개정 불요).
// 신호 3종(v397): 차량 정기검사·보험 만기가 카드 기한보다 뒤로 갱신 / 인허가 만료·보수교육 기한이 뒤로 갱신 / 미수 청구가 입금(paid).
// 증명서(cert:) 3종 올림 신호(P1 판19 · 원장 T359 — A5 2일차): 아래 '증명서 3종' 절. 적격(bid:)은 입찰 도메인 P2.
// 손대지 않는 것: 사람이 완료 체크한 review(done_by 실명) · done · 삭제 · 승인권자가 반려해 신호를 끈 항목(doneif_off=1) · 자동 지시 아닌 것.
const crypto = require('crypto');
const AR = require('./autorules');   // v417 카드 10 ⑤ 완료 신호 2종(site·wk 월 키 — 다음 회차 미입력 0) — 집계 함수를 서버 autotask_facts와 공유
const LD = require('./licduty');     // P1 판20 인허가 기한 지시 키 꼴(만드는 곳과 같은 함수)

const DONEIF_KEY = 'settings:doneif';   // {schema:1, on:false, prev:{on}, updated_at, updated_by} — 기본 꺼짐 = dry-run(계획만 기록)
const DONEIF_LAST = 'it:doneif:last';    // 마지막 점검 {ts, today, on, scanned, candidates[≤50], moved, notified}

function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')); }

function parseKey(k) {   // 'veh:<id>:insp:<due>' · 'veh:<id>:ins:<due>' · 'lic:<id>:exp:<due>' · 'lic:<id>:edu:<due>' · 'rec:<id>:over45'
  const ld = LD.parse(k);   // P1 판20 인허가 기한 지시 'lic:<허가증>:duty:<번호>:<회차 기한>' · 첫 회차 묶음 'lic:-:duty:over:<날>:<n>' — 아래 lic 갈래보다 먼저
  if (ld) return ld.bundle ? { dom: 'licduty', col: 'licenses', id: '', kind: 'bundle', bundle: true } : { dom: 'licduty', col: 'licenses', id: ld.lic, kind: 'duty', no: ld.no, due: ld.due };
  // C185 판2 입·퇴사 지시(서버 규칙 실행기 — _lib/evrules 키 꼴과 같음): hr:<회원>:join|leave:<날짜>:<번호> = 사람 [완료]만 · acct:<회원>:join|leave:<날짜> = 계정(입사 = 승인 기기 신호 · 퇴사 = 판3)
  const hrm = /^(hr|acct):([^:\s\x00-\x1f\x7f]{1,80}):(join|leave):(\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))(?::([1-9]\d?))?$/.exec(String(k || ''));   // 판2 검토 7: 항목 번호 1~99(evrules KEY_RE.hr와 같음)
  if (hrm && (hrm[1] === 'hr') === !!hrm[5]) return { dom: hrm[1], col: hrm[1] === 'acct' ? 'devices' : '__none', id: hrm[2], kind: hrm[3], due: hrm[4], no: hrm[5] ? Number(hrm[5]) : 0 };
  const p = String(k || '').split(':');
  if (p[0] === 'veh' && p[2] === 'ev' && p.length >= 4) return { dom: 'vehev', col: '__none', id: p[1], kind: 'ev' };   // C224(C185 판6) 차량 매각·말소 지시(서버 실행기만 만듦) = 사람 [완료]만 — 차량 문서를 읽지 않음
  if (p[0] === 'veh' && p.length >= 4) return { dom: 'veh', col: 'vehicles', id: p[1], kind: p[2], due: p[3] };
  if (p[0] === 'lic' && p.length >= 4) return { dom: 'lic', col: 'licenses', id: p[1], kind: p[2], due: p[3] };
  if (p[0] === 'rec' && p.length >= 3) return { dom: 'rec', col: 'receivables', id: p[1], kind: p[2] };
  if (p[0] === 'site' && p[1] === 'missing' && p.length >= 3) return { dom: 'site', col: 'asbestos', id: '', kind: 'missing', ym: p[2] };   // v417 카드 10
  if (p[0] === 'wk' && p[1] === 'missing' && p.length >= 3) return { dom: 'wk', col: 'workers', id: '', kind: 'missing', ym: p[2] };
  if (p[0] === 'ks' && p.length === 2 && /^\d{4}$/.test(p[1])) return { dom: 'ks', col: 'ks', id: '', kind: 'year', year: Number(p[1]) };   // C185 판5 현장 실적 신고 묶음(서버 실행기만 만듦)
  if (p[0] === 'cert' && p.length === 2 && /^c\d{1,6}$/.test(p[1])) return { dom: 'cert', col: 'proof', id: '', kind: 'cycle', cyc: Number(p[1].slice(1)) };   // P1 판19 — 키 꼴은 gw-data AUTOTASK_KEY_RE.cert와 같다
  return null;
}

// ---- 증명서 3종 올림 신호(P1 판19 · T359) ----
// 지시: cert:c<n> = 20일 주기 '증명서 갱신 발급 — 납세·지방세·4대보험 완납증명'(index.html runAutoTaskGen — 기준일 2026-01-01, n = 지난 일수/20, 기한 = 그 회차 마지막 날 — 앱이 다음 회차 첫날 KST 0시를 toISOString으로 적어 하루 당겨짐, 예 c15 기한 2026-11-16).
// 3종 = 국세 납세증명(홈택스) · 지방세 납세증명(위택스) · 4대(사회)보험 완납증명(정부24) — 같은 지시 detail · FEATURES.md '증명서 갱신 루틴' · 업무별 설계 3-14 appr A3ⓑ.
// 원천: 지시 본문이 올리라는 '적격심사 증빙 보관함'(gw_files proof:<이름> + 색인 proof:__index__) — 문서함은 기한 있는 실물 증빙을 받지 않는다(9/4 규칙, 오케스트레이터 11/14 결정).
//   크론은 색인 한 개만 읽는다(파일 본문 안 읽음): {names:[이름], meta:{이름:{ts 서버 올린 시각, file 원래 이름, by_id}}} — meta는 판19부터 proof_put이 남긴다(시각 없는 옛 항목은 안 셈, 이행 없음).
//   보관함엔 종류별 자리·발급일·만료일 칸이 없어 종류는 원래 이름(file)으로만 가르고, 회차 판정은 올린 시각으로 한다.
// 넘기지 않는 쪽으로 닫는 경우(사람이 [완료]): 색인 읽기 실패·없음·깨진 꼴 · 3종 중 하나라도 없음 · 회차 시작(기준일 + n×20일)·지시 만든 날(created) 이전에 올린 항목 ·
//   지운 항목(names에서 빠짐 — meta만 남아도 안 셈) · 시각 메타 없는 옛 항목 · pdf 아닌 항목(사진·스캔 그림) · 한 이름이 두 종류 이상에 걸림 ·
//   한 항목이 열린 증명서 지시 둘 이상에 걸림(회차 겹침) · 깨진 메타(ts·file·by_id) · 미래 시각(서버 +10분 초과) · 지시 만든 날 칸이 날짜가 아님.
const CERT_EPOCH_MS = Date.parse('2026-01-01T00:00:00+09:00');   // 앱 생성기 기준일(KST 자정 — 앱은 기기 현지 시각, 운영 기기 = KST)
const CERT_CYCLE_MS = 20 * 86400000;
const CERT_KINDS = [   // 이름 판정 — 한 파일이 정확히 한 종류에만 맞아야 센다(라벨은 why·화면 후보 요약에 나감 — 파일 이름은 내보내지 않는다)
  { k: 'nat', label: '국세', ok: function (s) { return /(납세|국세\s*완납)\s*증명/.test(s) && !/지방세/.test(s) && !/보험/.test(s); } },
  { k: 'loc', label: '지방세', ok: function (s) { return /지방세/.test(s) && /(납세|완납)/.test(s) && /증명/.test(s); } },
  { k: 'soc', label: '4대보험', ok: function (s) { return /(4대|사회)\s*(사회\s*)?보험/.test(s) && /완납/.test(s) && /증명/.test(s); } },
];
function kstDayStartMs(day) { return isDate(day) ? Date.parse(day + 'T00:00:00+09:00') : NaN; }
const CERT_NOT_RE = /안내|신청|방법|양식|서식|불가|견본|샘플|예시|과세/;   // 판19 검토: 안내문·신청서·빈 양식·과세증명(세목별 과세 포함 — 납세증명 아님)은 어느 종류로도 안 셈
function certKindOf(name) {
  const s = String(name || '');
  if (!/\.pdf$/i.test(s) || CERT_NOT_RE.test(s)) return '';
  const hit = CERT_KINDS.filter(function (c) { return c.ok(s); });
  return hit.length === 1 ? hit[0].k : '';
}
// 열린(자격 있는) 증명서 지시 → [{id, start}] — start = max(회차 시작, 만든 날 KST 자정). 만든 날이 날짜가 아니면 목록에서 빠지고 신호도 없다
function certOpenList(tasks) {
  const out = [];
  (tasks || []).forEach(function (t) {
    if (!eligible(t)) return;
    const k = parseKey(t.auto_key);
    if (!k || k.dom !== 'cert') return;
    const c0 = kstDayStartMs(t.created);
    if (!isFinite(c0)) return;
    out.push({ id: t.id, start: Math.max(CERT_EPOCH_MS + k.cyc * CERT_CYCLE_MS, c0) });
  });
  return out;
}
function certSignal(task, k, recs) {
  const idx = recs && recs.__rows ? recs.__rows.proof : null;
  if (!idx || typeof idx !== 'object' || !Array.isArray(idx.names)) return { ok: false, why: 'no_proof' };   // 읽기 실패·없음·깨진 꼴 = 신호 없음
  const meta = (idx.meta && typeof idx.meta === 'object' && !Array.isArray(idx.meta)) ? idx.meta : {};
  const open = recs.__certOpen;
  if (!Array.isArray(open)) return { ok: false, why: 'cert.no_ctx' };
  const me = open.find(function (o) { return o && o.id === task.id; });
  if (!me) return { ok: false, why: 'cert.no_created' };
  const now = Number(recs.__now) || 0;
  const have = {}, seen = {};
  idx.names.forEach(function (n) {
    if (typeof n !== 'string' || !n || seen[n] || !Object.prototype.hasOwnProperty.call(meta, n)) return;   // 지운 항목은 names에 없어 여기 안 옴 · 시각 메타 없는 옛 항목 = 안 셈
    seen[n] = 1;
    const m = meta[n];
    if (!m || typeof m !== 'object') return;
    const ts = m.ts;
    if (typeof ts !== 'number' || !isFinite(ts) || ts <= 0 || typeof m.file !== 'string' || typeof m.by_id !== 'string' || !m.by_id) return;
    if (now && ts > now + 600000) return;   // 서버 시각보다 10분 넘게 앞선 항목 = 깨진 값
    const kind = certKindOf(m.file);
    if (!kind) return;
    const hits = open.filter(function (o) { return ts >= o.start; });
    if (hits.length !== 1 || hits[0].id !== task.id) return;   // 지시 전 올림(0건)·회차 겹침(2건 이상)·다른 지시 몫
    have[kind] = 1;
  });
  const miss = CERT_KINDS.filter(function (c) { return !have[c.k]; });
  if (miss.length) return { ok: false, why: 'cert.missing ' + miss.map(function (c) { return c.label; }).join('·') };
  // 승인자 화면(권한관리 카드 후보 요약)은 why의 첫 낱말만 보여 준다 — '파일 이름 기준'임이 거기서도 보이게 첫 낱말에 붙인다(파일 이름 자체는 안 넣음, done_src 60자 안)
  return { ok: true, why: 'cert.c' + k.cyc + '·이름기준 ' + CERT_KINDS.map(function (c) { return c.label; }).join('·') };
}

// ---- P1 판20 인허가 기한 지시 올림 신호 ----
// 행별(lic:<허가증>:duty:<번호>:<회차 기한>): 그 행 완료 기록에 그 회차(runs[].due = 회차 기한 — 이번 달 탭 [완료+수령 올리기]가 접수번호나 수령본과 함께 남김)가 있거나 [해당 없음](na.on)이면 신호.
//   [기한 정정]은 회차를 바꾸지 않으므로 신호가 아니다(지시는 열린 채 기한만 따라감 — 만드는 쪽 _lib/licduty).
// 묶음(lic:-:duty:over:<날>:<n>): 묶은 행·회차(task.lic_rows) 전부가 위 조건이면 신호. 묶음 칸이 없거나 비면 신호 없음(사람이 [완료]).
function licDutyDone(rows, no, due) {
  const r = rows.find(function (x) { return x && x.no === no; });
  if (!r) return '';
  if (r.na && r.na.on) return 'na';
  return (Array.isArray(r.runs) && r.runs.some(function (x) { return x && x.due === due; })) ? 'done' : '';
}
function licDutySignal(task, k, recs) {
  const rows = recs && recs.__rows ? recs.__rows.lic_duties : null;
  if (!Array.isArray(rows)) return { ok: false, why: 'no_rows' };
  if (k.bundle) {
    const list = Array.isArray(task.lic_rows) ? task.lic_rows.filter(function (x) { return x && Number.isInteger(x.no) && isDate(x.due); }) : [];
    if (!list.length) return { ok: false, why: 'lic.duty no_list' };
    const n = list.filter(function (x) { return !!licDutyDone(rows, x.no, x.due); }).length;
    return n === list.length ? { ok: true, why: 'lic.duty over ' + n + '/' + list.length } : { ok: false, why: 'lic.duty over ' + n + '/' + list.length };
  }
  const s = licDutyDone(rows, k.no, k.due);
  return s ? { ok: true, why: 'lic.duty ' + k.no + ' ' + (s === 'na' ? '해당 없음' : k.due + ' 완료') } : { ok: false, why: 'lic.duty open' };
}

function eligible(t) {
  return !!(t && t.auto_key && t.del !== 1 && (t.status === 'open' || t.status === 'hold') && !t.doneif_off);
}

// 신호 판정. recs = {vehicles:{id:레코드}, licenses:{...}, receivables:{...}}. 반환 {ok, why}
function signalFor(task, recs) {
  const k = parseKey(task && task.auto_key);
  if (!k) return { ok: false, why: 'unknown_key' };
  if (k.dom === 'site' || k.dom === 'wk') {   // v417 카드 10 ⑤: 월 지시는 레코드 1건이 아니라 집계 — 다음 회차 미입력 0이면 신호(recs.__rows = 원본 행 배열, 크론이 싣는다)
    const rows = (recs && recs.__rows) || {};
    if (!Array.isArray(rows.asbestos)) return { ok: false, why: 'no_rows' };
    if (k.dom === 'site') { const n = AR.siteMissing(rows.asbestos).count; return n === 0 ? { ok: true, why: 'site.missing 0' } : { ok: false, why: 'site.missing ' + n }; }
    if (!Array.isArray(rows.workers)) return { ok: false, why: 'no_rows' };
    const n2 = AR.wkMissing(rows.workers, rows.asbestos).birth_blank;
    return n2 === 0 ? { ok: true, why: 'wk.birth_blank 0' } : { ok: false, why: 'wk.birth_blank ' + n2 };
  }
  if (k.dom === 'cert') return certSignal(task, k, recs);   // P1 판19 — recs.__rows.proof(증빙 보관함 색인, 읽기 실패 = null) · recs.__certOpen(plan이 싣는다)
  if (k.dom === 'licduty') return licDutySignal(task, k, recs);   // P1 판20 — recs.__rows.lic_duties(의무 대장 행, 크론이 싣는다 · 못 읽음 = 신호 없음)
  if (k.dom === 'ks') return ksSignal(k, recs);   // C185 판5
  if (k.dom === 'hr' || k.dom === 'vehev') return { ok: false, why: 'manual' };   // C224: 차량 매각·말소 지시도 사람 [완료]   // C185 판2: 입·퇴사 체크 항목은 사람이 [완료]
  if (k.dom === 'acct') return acctSignal(k, recs);   // C185 판2: 입사 계정 = 그 직원의 승인 기기 1대 이상(크론이 기기 레코드를 싣는다 · 못 읽음·이번 회차 안 읽음 = 신호 없음)
  const rec = ((recs || {})[k.col] || {})[k.id];
  if (!rec) return { ok: false, why: 'no_record' };
  if (k.dom === 'veh' || k.dom === 'lic') {
    const f = k.dom === 'veh' ? (k.kind === 'insp' ? 'insp_due' : (k.kind === 'ins' ? 'ins_due' : null))
                              : (k.kind === 'exp' ? 'expiry' : (k.kind === 'edu' ? 'edu_due' : null));
    if (!f) return { ok: false, why: 'unknown_kind' };
    const cur = rec[f];
    if (isDate(cur) && isDate(k.due) && cur > k.due) return { ok: true, why: k.dom + '.' + f + ' ' + k.due + '→' + cur };
    return { ok: false, why: 'not_renewed' };
  }
  if (k.dom === 'rec') {
    if (rec.paid) return { ok: true, why: 'rec.paid ' + String(rec.paid).slice(0, 10) };
    return { ok: false, why: 'unpaid' };
  }
  return { ok: false, why: 'unknown_dom' };
}

// C185 판2 계정 신호 — recs.__rows.devices = gw_users device:* 레코드 배열(크론이 매 시 첫 회차에만 읽음) · null = 못 읽음/안 읽음 = 신호 없음 · 퇴사(leave) 회수 신호는 판3
function acctSignal(k, recs) {
  if (k.kind === 'leave') return acctLeaveSignal(k, recs);   // C185 판3
  if (k.kind !== 'join') return { ok: false, why: 'manual' };
  const devs = recs && recs.__rows ? recs.__rows.devices : null;
  if (!Array.isArray(devs)) return { ok: false, why: 'no_rows' };
  const n = devs.filter(function (d) { return d && d.member_id === k.id && d.status === 'approved'; }).length;
  return n >= 1 ? { ok: true, why: 'acct.device ' + n } : { ok: false, why: 'acct.device 0' };
}
// C185 판3 계정 회수 신호 — recs.__rows.devstate = 회원 저장소의 자동 회수 기록 문서(퇴사 다음 날 07시 기기·구독 회수 · 크론이 열린 퇴사 계정 지시가 있을 때 읽음 · 못 읽음 = null = 신호 없음)
//   신호 = 그 회원의 회수 표식 tag가 'leave:<지시 키의 퇴사일>' ∧ 못 돌린 기기(left)·못 지운 구독(subs_left) 없음 → 승인 대기 · 표식이 다른 퇴사일·없음·남은 것 있음 = 신호 없음
function acctLeaveSignal(k, recs) {
  const ds = recs && recs.__rows ? recs.__rows.devstate : null;
  if (!ds || typeof ds !== 'object' || Array.isArray(ds)) return { ok: false, why: 'no_rows' };
  const r = ds.rev && typeof ds.rev === 'object' ? ds.rev[k.id] : null;
  if (!r || typeof r !== 'object' || r.tag !== 'leave:' + k.due) return { ok: false, why: 'acct.rev none' };
  if ((Array.isArray(r.left) && r.left.length) || r.subs_left) return { ok: false, why: 'acct.rev left' };
  return { ok: true, why: 'acct.rev ' + k.due };
}
// C185 판5 실적 신고 신호 — recs.__rows.ks = { sites, contracts, tasks } (크론이 열린 ks: 지시가 있을 때 대장·계약을 읽음 · 하나라도 못 읽음 = null = 신호 없음)
//   신호 = 그 해(키 연도)의 지난해 대상(_lib/autorules ksTargets — 계획 함수와 같은 함수)이 0곳 → 승인 대기 · 남음 = 그대로
function ksSignal(k, recs) {
  const r = recs && recs.__rows ? recs.__rows.ks : null;
  if (!r || !Array.isArray(r.sites) || !Array.isArray(r.contracts)) return { ok: false, why: 'no_rows' };
  const n = AR.ksTargets(r.sites, r.contracts, r.tasks, k.year - 1).count;
  return n === 0 ? { ok: true, why: 'ks.target 0' } : { ok: false, why: 'ks.target ' + n };
}
// 전환 계획: 자격 있는 자동 지시 중 신호가 켜진 것
function plan(tasks, recs) {
  const candidates = []; let scanned = 0;
  const ctx = Object.assign({}, recs || {});
  ctx.__certOpen = certOpenList(tasks);   // P1 판19: 증명서 첨부 한 건이 어느 회차 몫인지(겹치면 아무 지시에도 안 셈)는 열린 증명서 지시 전체를 봐야 안다
  (tasks || []).forEach(function (t) {
    if (!eligible(t)) return;
    scanned++;
    const s = signalFor(t, ctx);
    if (s.ok) candidates.push({ id: t.id, title: String(t.title || '').slice(0, 60), who_id: t.who_id || '', from_id: t.from_id || '', why: s.why });
  });
  return { candidates: candidates, scanned: scanned };
}

// 적용: review · done_at · done_by '앱 기준' · done_src. 바뀐 수 반환. 다시 자격 검사(계획 뒤 바뀐 항목 보호)
function apply(tasks, candidates, today) {
  const by = {}; (candidates || []).forEach(function (c) { by[c.id] = c; });
  let n = 0;
  (tasks || []).forEach(function (t) {
    const c = t && by[t.id];
    if (!c || !eligible(t)) return;
    t.status = 'review'; t.done_at = today; t.done_by = '앱 기준'; t.done_src = 'doneif:' + String(c.why).slice(0, 60); t.updated = today;
    n++;
  });
  return n;
}

// 변경 기록 clog:appr:<YYYY-MM> — append-only·해시 체인(규약 clog:<domain>:<YYYY-MM>). 값은 필드·사유만(PII 없음)
// 상한 CLOG_MAX줄 — 넘으면 앞을 잘라 첫 줄 p가 ''가 아닐 수 있다(gw-data backup_put 재해 복원 병합이 같은 상한·느슨한 시작 검사를 쓴다 — v453 검토)
const CLOG_MAX = 5000;
// C273(11/24): 체인 칸(h·p)은 이 함수만 쓴다 — 넣는 줄에 같은 이름 칸이 있어도 해시 본문에서 빼고, 체인 값을 마지막에 덮는다.
//   종전엔 Object.assign({h, p: prev}, entry)라 결재 학습 줄의 접두어 칸 p가 체인 p를 덮고 해시에도 들어가 체인이 깨졌다(그 달 키 재해 복원 400 CLOG_CHAIN_BAD).
//   줄 칸 순서(h, p, 나머지)는 종전 그대로라 체인 칸이 없는 줄의 해시·저장 꼴은 바뀌지 않는다.
function clogAppend(doc, entry) {
  const d = (doc && Array.isArray(doc.items)) ? doc : { schema: 1, items: [], head: '' };
  const prev = d.head || '';
  const e = Object.assign({}, entry); delete e.h; delete e.p;
  const h = crypto.createHash('sha256').update(prev + '|' + JSON.stringify(e)).digest('hex').slice(0, 16);
  d.items.push(Object.assign({ h: h, p: prev }, e, { h: h, p: prev }));
  d.head = h;
  if (d.items.length > CLOG_MAX) d.items = d.items.slice(-CLOG_MAX);
  return d;
}

function byId(items) { const o = {}; (items || []).forEach(function (x) { if (x && x.id && x.del !== 1) o[x.id] = x; }); return o; }

module.exports = { DONEIF_KEY, DONEIF_LAST, isDate, parseKey, eligible, signalFor, plan, apply, clogAppend, CLOG_MAX, byId, CERT_EPOCH_MS, CERT_CYCLE_MS, CERT_KINDS, certKindOf, certOpenList };
