'use strict';
// 아침 음성 브리핑(체크 38 D1, v416 — 25_사용자인식AI/D1_착수브리핑_20261102.md §3 D1, PM 11/3 "ㄱ").
// 흐름: 집계(숫자는 코드가) → 문장(Claude 자리표시 글 또는 템플릿) → 숫자 자기검증 → SSML → Azure mp3 → 보관(brief:day·brief:mp3) → 사용량·로그.
// 규칙: ① 금액·업체명·제목은 Anthropic에 가지 않는다(자리표시 — 모델은 {{이름}}만 쓰고 코드가 채움, 전송 직전 scrubPayload) ② 숫자는 전부 facts에서만
//       ③ 키(GW_ANTHROPIC_KEY·AZURE_SPEECH_KEY·ELEVENLABS_API_KEY)는 호출 헤더로만 — 응답·로그·블롭에 값 0 ④ 월 상한 가드(고정값: Azure 40만 자·Claude 100만 토큰·ElevenLabs 8천 자 — v600)를
//       넘으면 글 카드·템플릿 ⑤ 같은 날 생성본이 있으면 예약은 다시 만들지 않는다(force는 관리자 카드만) ⑥ 실호출 없는 순수 함수는 tools/brieftest.mjs가 검증.
const { blobGet, blobSet, blobDelete, blobList } = require('./blobs');
const { callApi, responseText, scrubPayload, usageTokens } = require('./claude');

const SETTINGS_KEY = 'settings:brief';
const PROVIDERS = ['azure', 'elevenlabs'];
const RATES = ['-10%', '0%', '+10%'];
const DEFAULTS = { on: true, provider: 'azure', voice_azure: 'ko-KR-SunHiNeural', voice_elevenlabs: '', rate: '0%' };
const CAP_AZURE_CHARS = 400000;     // F0 월 50만 자의 80% — 보낸 SSML 전체 글자 수(공백·태그 포함)로 센다
const CAP_CLAUDE_TOKENS = 1000000;  // 입력+출력+캐시 합(usageTokens)
const CAP_ELEVEN_CHARS = 8000;      // ElevenLabs 길(키를 넣어야 쓰는 길) — 무료 월 10,000 크레딧(multilingual v2 = 1글자 1크레딧, elevenlabs.io/pricing 12/9 확인)의 80%. 보낸 글 글자 수로 센다(38-T326)
const MP3_KEEP_DAYS = 7;            // 보관 mp3 = 오늘 포함 7일(설계 §3 D4 '보관 mp3 7일') — 생성 때마다 그보다 오래된 brief:mp3:<날짜>를 지운다(38-T326). 글(brief:day)·로그는 그대로
const ADMIN_RUNS_PER_DAY = 5;       // [지금 1회 생성] 하루 상한 — 유료 호출 반복 방지
const MODEL = 'claude-haiku-5-5';
const MAX_TOKENS = 8000;            // 출력 상한(생각 몫 + 글) — 모자라면 글을 못 끝내고 max_tokens로 끝난다. 4000이던 때 12/8·12/10 두 아침이 출력 4,000에서 끊겨 틀 문장으로 나갔다(38-C374 — 한 번에 통과한 날도 높은 날은 출력 약 3,100~3,800, 합계 토큰에서 입력을 뺀 어림). 8,000은 끊긴 두 날의 실제 필요량을 모르고 정한 값(통과한 날 최고치의 약 2배) — 회차 기록의 출력 토큰으로 다시 본다. 글 길이 기준(LEN_MIN~LEN_MAX)·월 상한과는 다른 값
const TIMEOUT_MS = 120000;          // 한 호출 시간 한도 — 출력 상한을 두 배로 올리며 같은 비율로(한 번에 통과한 날 가운데 가장 느린 날 속도로 8,000토큰이 약 50~73초 — 생성 전체 시간에서 고정 몫 0~5초·입력 약 1,000~1,150토큰을 뺀 어림이라 60초로는 모자랄 수 있다 · 끊긴 두 날 속도로는 약 38~39초, 38-C374). Node fetch 응답 머리 한도 300초 아래
const LEN_MIN = 150, LEN_MAX = 300; // 채운 뒤 본문 길이(자)
const LOG_KEEP = 60;
const MP3_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';   // 48kbps — 60초 약 0.36MB, base64 약 0.48MB(함수 6MB 한도 아래)

function kstNow() { return new Date(Date.now() + 9 * 3600000); }
function kstToday() { return kstNow().toISOString().slice(0, 10); }
function kstDate(offsetDays) { return new Date(Date.now() + 9 * 3600000 + (offsetDays || 0) * 86400000).toISOString().slice(0, 10); }
function monthOf(day) { return String(day || kstToday()).slice(0, 7); }
function hhmm(ts) { const d = new Date(Number(ts) + 9 * 3600000); return d.toISOString().slice(11, 16); }

// ---------- 설정(settings:brief) — 알림 설정 카드와 같은 결(기본값·prev 1판·되돌리기) ----------
function settingsDefaults() { return Object.assign({}, DEFAULTS); }
function settingsValid(field, value) {
  if (field === 'on') return value === true || value === false;
  if (field === 'provider') return PROVIDERS.indexOf(String(value)) >= 0;
  if (field === 'rate') return RATES.indexOf(String(value)) >= 0;
  if (field === 'voice_azure') return typeof value === 'string' && /^[A-Za-z]{2}-[A-Za-z]{2}-[A-Za-z0-9]{2,40}$/.test(value);   // 예 ko-KR-SunHiNeural
  if (field === 'voice_elevenlabs') return typeof value === 'string' && /^[A-Za-z0-9_-]{0,64}$/.test(value);                 // 목소리 id(빈칸 허용)
  return false;
}
function settingsNormalize(raw) {
  const s = settingsDefaults();
  if (raw && typeof raw === 'object') Object.keys(s).forEach(function (k) { if (raw[k] !== undefined && settingsValid(k, raw[k])) s[k] = raw[k]; });
  return s;
}
async function settingsRead(st) {
  try {
    const r = await blobGet(st, SETTINGS_KEY);
    if (r.ok && r.data && typeof r.data === 'object') {
      return { values: settingsNormalize(r.data.values), prev: r.data.prev || null, updated_at: r.data.updated_at || 0, updated_by: r.data.updated_by || '' };
    }
  } catch (e) { /* 기본값 */ }
  return { values: settingsDefaults(), prev: null, updated_at: 0, updated_by: '' };
}
function settingsPublic(s) {
  return { values: s.values, defaults: settingsDefaults(), providers: PROVIDERS, rates: RATES,
    prev: s.prev ? { updated_at: s.prev.updated_at || 0, updated_by: s.prev.updated_by || '' } : null, updated_at: s.updated_at || 0, updated_by: s.updated_by || '' };
}

// ---------- 집계(순수 — tools/brieftest.mjs 검증) ----------
function dayDiff(dateStr, today) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr || ''));
  if (!m) return null;
  const t = String(today).split('-');
  const a = Date.UTC(+m[1], +m[2] - 1, +m[3]), b = Date.UTC(+t[0], +t[1] - 1, +t[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((a - b) / 86400000);
}
function shiftDay(day, n) {
  const t = String(day).split('-');
  return new Date(Date.UTC(+t[0], +t[1] - 1, +t[2]) + (n || 0) * 86400000).toISOString().slice(0, 10);
}
function prevWeekday(today) {
  const t = String(today).split('-');
  let d = new Date(Date.UTC(+t[0], +t[1] - 1, +t[2]));
  do { d = new Date(d.getTime() - 86400000); } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}
function koDate(day) { const m = /^\d{4}-(\d{2})-(\d{2})/.exec(String(day || '')); return m ? (Number(m[1]) + '월 ' + Number(m[2]) + '일') : String(day || ''); }
function fmtWon(n) {
  n = Math.round(Number(n) || 0);
  if (n >= 100000000) { const eok = Math.floor(n / 100000000), man = Math.round((n % 100000000) / 10000); return eok + '억' + (man ? ' ' + man.toLocaleString('en-US') + '만' : '') + ' 원'; }
  if (n >= 10000) return Math.round(n / 10000).toLocaleString('en-US') + '만 원';
  return n.toLocaleString('en-US') + ' 원';
}
function liveItems(doc) { const its = (doc && Array.isArray(doc.items)) ? doc.items : (Array.isArray(doc) ? doc : []); return its.filter(function (x) { return x && typeof x === 'object' && x.del !== 1; }); }
function amountOf(a) { const m = /금액\s*([\d,]+)\s*원/.exec(String((a && a.body) || '')); return m ? Number(m[1].replace(/,/g, '')) : 0; }

// cols = {approvals, tasks, bids, vehicles, licenses}(각 col 문서 또는 items 배열), abJob = 어제 올바로 잡(allbaro:job:ab_cron_<어제>, null 가능)
function computeFacts(cols, abJob, today) {
  const f = { date: today, appr_pm: 0, appr_boss: 0, appr_amt: 0, appr_title: '', task_open: 0, task_due: 0, task_review: 0, bid_soon: 0, bid_new: 0,
    veh_30: 0, veh_over: 0, lic_30: 0, ab: null, forbidden: [] };
  const ap = liveItems(cols.approvals).filter(function (a) { return a.status === '대기'; });
  const pm = ap.filter(function (a) { return a.to === 'pm'; });
  f.appr_pm = pm.length; f.appr_boss = ap.filter(function (a) { return a.to === 'boss'; }).length;
  let pick = null, best = 0;
  pm.forEach(function (a) { const n = amountOf(a); if (n > best) { best = n; pick = a; } });
  if (!pick && pm.length) pick = pm.slice().sort(function (a, b) { return String(a.created || '').localeCompare(String(b.created || '')); })[0];
  if (pick) { f.appr_amt = best; f.appr_title = String(pick.title || '').replace(/\s+/g, ' ').trim().slice(0, 40); }
  ap.forEach(function (a) { const t = String(a.title || '').trim(); if (t.length >= 4) f.forbidden.push(t); });
  liveItems(cols.tasks).forEach(function (t) {
    if (t.status === 'open') { f.task_open++; const d = dayDiff(t.due, today); if (d !== null && d <= 0) f.task_due++; }
    else if (t.status === 'review') f.task_review++;
  });
  const pw = prevWeekday(today);
  // 입찰: 레이더가 전국 공고를 다 모으므로(new 2,400건·matched는 전건 키워드라 걸러지지 않음 — 11/3 첫 생성 '사흘 안 마감 615건') 마감 임박은 사람이 '검토'로 표시한 건만, 신규는 유입량으로.
  liveItems(cols.bids).forEach(function (b) {
    if (b.status === '검토') { const d = dayDiff(b.due, today); if (d !== null && d >= 0 && d <= 3) f.bid_soon++; }
    if (b.status === 'new' && String(b.created || '').slice(0, 10) >= pw) f.bid_new++;
  });
  liveItems(cols.vehicles).forEach(function (v) {
    if (v.state === '매각' || v.state === '말소예정') return;
    let soon = false, over = false;
    [v.insp_due, v.ins_due].forEach(function (x) { const d = dayDiff(x, today); if (d === null) return; if (d < 0) over = true; else if (d <= 30) soon = true; });
    if (soon) f.veh_30++; if (over) f.veh_over++;
  });
  liveItems(cols.licenses).forEach(function (l) {
    const hit = [l.expiry, l.edu_due].some(function (x) { const d = dayDiff(x, today); return d !== null && d >= 0 && d <= 30; });
    if (hit) f.lic_30++;
  });
  // 운반일지 — 자동 수집이 매일 08:00 한 번이라 아침 생성 때는 '어제 08:00 수집' 기준 → 그저께분을 말하고 기준 시각을 함께 말한다(브리핑 §3 D1).
  if (abJob && abJob.status === 'done' && Array.isArray(abJob.log)) {
    const day2 = shiftDay(today, -2);
    const re = /^\[(\d{4}-\d{2}-\d{2})\]\s*(\d+)건 · ([\d.]+)톤/;
    let line = null;
    abJob.log.forEach(function (l) { const m = re.exec(String(l)); if (m && m[1] === day2 && !line) line = { day: m[1], cnt: Number(m[2]), ton: Number(m[3]), raw: String(l) }; });
    if (line) {
      const pm2 = /잠정\(확정 전\)\s*(\d+)건/.exec(line.raw);
      f.ab = { day: line.day, cnt: line.cnt, ton: line.ton, prov: pm2 ? Number(pm2[1]) : 0, src_ts: Number(abJob.ts) || 0 };
    }
  }
  return f;
}

// 자리표시 → 채울 값(문자열). 단위가 들어가는 값(금액·톤·날짜)은 여기서 단위까지 붙인다.
function fillsOf(f) {
  const o = { date: koDate(f.date), appr_pm: String(f.appr_pm), appr_boss: String(f.appr_boss), appr_amt: f.appr_amt ? fmtWon(f.appr_amt) : '', appr_title: f.appr_title || '',
    task_open: String(f.task_open), task_due: String(f.task_due), task_review: String(f.task_review), bid_soon: String(f.bid_soon), bid_new: String(f.bid_new),
    veh_30: String(f.veh_30), veh_over: String(f.veh_over), lic_30: String(f.lic_30),
    ab_day: f.ab ? koDate(f.ab.day) : '', ab_cnt: f.ab ? String(f.ab.cnt) : '', ab_ton: f.ab ? (Math.round(f.ab.ton * 10) / 10).toLocaleString('en-US') + '톤' : '', ab_prov: f.ab ? String(f.ab.prov) : '' };
  return o;
}
function hasFlag(f, k) {
  if (k === 'appr_amt') return f.appr_amt > 0;
  if (k === 'appr_title') return !!f.appr_title;
  if (k === 'date') return true;
  if (/^ab_/.test(k)) return !!f.ab;
  return Number(f[k]) > 0;
}

// 템플릿 글(폴백·기준선) — 숫자는 전부 facts. 150~300자.
function templateText(f) {
  const v = fillsOf(f);
  let s = '좋은 아침입니다. ' + v.date + ' 브리핑입니다. ';
  s += '결재는 내 차례 ' + v.appr_pm + '건, 대표님 차례 ' + v.appr_boss + '건이 기다립니다. ';
  if (f.appr_amt > 0) s += (v.appr_title ? '가장 큰 건은 ' + v.appr_title + ', ' + v.appr_amt + '입니다. ' : '가장 큰 금액은 ' + v.appr_amt + '입니다. ');
  s += '지시는 열린 것 ' + v.task_open + '건 중 오늘 기한이거나 지난 것이 ' + v.task_due + '건, 승인 대기가 ' + v.task_review + '건입니다. ';
  s += '입찰은 검토 표시 중 사흘 안 마감 ' + v.bid_soon + '건, 새로 들어온 공고 ' + v.bid_new + '건입니다. ';
  s += '차량 검사·보험 만기 30일 안 ' + v.veh_30 + '대, 지난 것 ' + v.veh_over + '대, 인허가 만기 30일 안 ' + v.lic_30 + '건입니다. ';
  if (f.ab) s += '운반일지는 ' + v.ab_day + ' 기준 ' + v.ab_cnt + '건 ' + v.ab_ton + ', 잠정 ' + v.ab_prov + '건입니다. ';
  else s += '운반일지는 어제 수집 기록이 없어 오늘은 빠집니다. ';
  s += '이상입니다.';
  return s.trim();
}

// 모델에 보내는 요청(자리표시만 — 숫자·금액·제목 0). 반환 body(callApi용).
// 길이(P1 판11, 11/14): 검사(verifyFilled)는 '채운 뒤' 150~300자인데 종전 프롬프트는 "공백 포함 150~250자"라고만 해 모델이 자리표시({{appr_pm}} = 11자 → 채우면 "3" 1자)까지
//   글자로 세면 채운 뒤 크게 줄었다(자리표시 17개 본보기: 자리표시 포함 382자 → 채운 뒤 243자, 자리표시 194자가 값 55자로). 11/8·9·11·12 LENGTH 4회의 원천으로 본다(원문 길이는 그때 안 남음 — 이번부터 남김).
//   → 자리표시를 뺀 나머지 글만 세라고 하고, 그 범위를 '채울 값 길이 합'만큼 뺀 수로 준다(값 자체는 안 감 — 글자 수 하나뿐).
const LEN_AIM = 225;                 // 채운 뒤 목표(150~300 가운데)
function fillChars(f) {               // 있음 표시 자리표시를 채운 값의 글자 수 합(모델이 다 쓴다고 보고)
  const fl = fillsOf(f);
  return Object.keys(fl).reduce(function (n, k) { return n + (hasFlag(f, k) ? String(fl[k]).length : 0); }, 0);
}
function bareRange(f) {               // 자리표시를 뺀 본문 목표 범위(자)
  const fc = fillChars(f);
  const lo = Math.max(80, LEN_MIN + 20 - fc), hi = Math.max(lo + 40, LEN_MAX - 30 - fc);
  return { lo: lo, hi: hi, fill: fc };
}
// 문장 수로 길이 잡기(C355, 12/9 — C348 반박6 P2): 같은 요청이 날마다 통과·재요청을 다 내므로(출력 흔들림) 글자 수를 세게 하는 대신 세지 않아도 지킬 수 있는 문장 수를 준다.
//   상한 = 있음 항목 수 + 4(인사·날짜·없음 묶음·맺음 각 한 문장) — 지난 AI 최종 글 23일은 모두 있음 + 3 안이라 부딪치지 않고, 지시 안에서 셈이 맞는다
//   (+3이면 '없음 한 문장'을 허용하는 ④와 1문장 어긋남 — 독립 확인 12/9). 있음이 적은 날도 150자를 채울 수 있게 최소 6. 지시만 — 검사는 길이 그대로.
const HAS_KEYS = ['appr_pm', 'appr_boss', 'appr_amt', 'task_open', 'task_due', 'task_review', 'bid_soon', 'bid_new', 'veh_30', 'veh_over', 'lic_30'];
function hasCount(f) { return HAS_KEYS.filter(function (k) { return hasFlag(f, k); }).length + (f && f.ab ? 1 : 0); }
function sentMax(f) { return Math.max(6, hasCount(f) + 4); }
function systemOf(f) {
  const r = bareRange(f);
  return '너는 회사 그룹웨어의 아침 음성 브리핑 작가다. 입력은 항목 목록이고 항목마다 자리표시({{이름}})와 있음/없음 표시가 있다.\n'
  + '규칙: ① 숫자·금액·업체명·제목을 절대 쓰지 말고 반드시 자리표시 {{이름}}을 그대로 쓴다(값은 프로그램이 채운다). ② "한 건·세 곳·네 대" 같은 한글 수사도 쓰지 않는다. '
  + '③ 건수 자리표시 뒤에는 단위(건·대)를 붙이고, {{date}}·{{appr_amt}}·{{ab_ton}}·{{ab_day}}·{{appr_title}}에는 단위를 붙이지 않는다(들어 있음). 기간은 "한 달 안"처럼 숫자 없이 쓴다. ④ "없음" 항목은 생략하거나 한 문장으로 묶어 짧게 없다고 한다. '
  + '⑤ 자리표시는 주어진 것만, 각각 최대 1회. ⑥ 존댓말, 소리 내어 읽기 좋은 짧은 문장. 문장 수는 인사·날짜·없음 묶음·맺음까지 모두 ' + sentMax(f) + '문장 이하로, "있음" 항목은 한 항목에 한 문장 이하로 쓴다(같은 갈래는 한 문장에 묶어도 된다). '
  + '길이는 자리표시({{…}})를 뺀 나머지 글자만 공백 포함 ' + r.lo + '~' + r.hi + '자로 쓴다'
  + '(자리표시는 채우면 값이 짧아진다 — 자리표시 이름 글자는 세지 않는다. 채운 뒤 전체가 ' + LEN_MIN + '~' + LEN_MAX + '자여야 한다). ⑦ "좋은 아침입니다"로 시작하고 "이상입니다"로 끝낸다. ⑧ "그만"이라는 말은 쓰지 않는다. ⑨ 출력은 본문만.';
}
// 길이 재요청(P1 판11) — 첫 글이 채운 뒤 길이(LENGTH)로만 떨어졌을 때 한 번. 첫 글(자리표시만 든 모델 글)을 assistant로 돌려주고 방향·목표를 적어 다시 쓰게 한다.
function retryBody(f, raw, lenFail) {
  const b = claudeBody(f);
  const r = bareRange(f);
  const short = lenFail.dir === 'short';
  const need = Math.max(20, Math.abs(LEN_AIM - lenFail.n));
  const ask = '방금 글은 자리표시를 채우면 ' + lenFail.n + '자라 기준 ' + LEN_MIN + '~' + LEN_MAX + '자보다 ' + (short ? '짧다' : '길다') + '. '
    + '같은 규칙으로 다시 쓰되 ' + (short ? '더 길게' : '더 짧게') + ' 써라: 자리표시를 뺀 나머지 글을 지금보다 약 ' + need + '자 ' + (short ? '늘려' : '줄여') + ' '
    + r.lo + '~' + r.hi + '자로 맞춘다' + (short ? '(없음 항목도 짧게 없다고 말해도 된다).' : '(없음 항목은 생략하고, 문장은 모두 ' + sentMax(f) + '문장 이하).') + ' 출력은 본문만.';
  b.messages = [b.messages[0], { role: 'assistant', content: String(raw) }, { role: 'user', content: ask }];
  return b;
}
function claudeBody(f) {
  const Y = function (k) { return hasFlag(f, k) ? '있음' : '없음'; };
  const lines = [
    '오늘 날짜 {{date}}.',
    '- 결재 내 차례 건수 {{appr_pm}} — ' + Y('appr_pm') + ' / 대표님 결재 대기 건수 {{appr_boss}} — ' + Y('appr_boss'),
    '- 내 차례 중 가장 큰 금액 {{appr_amt}} — ' + Y('appr_amt') + ' / 그 건의 제목 {{appr_title}} — ' + Y('appr_title'),
    '- 열린 지시 {{task_open}} — ' + Y('task_open') + ' / 오늘 기한이거나 지난 지시 {{task_due}} — ' + Y('task_due') + ' / 승인 대기 {{task_review}} — ' + Y('task_review'),
    '- 입찰 검토 표시 중 사흘 안 마감 {{bid_soon}} — ' + Y('bid_soon') + ' / 직전 평일 뒤 새로 들어온 공고 {{bid_new}} — ' + Y('bid_new'),
    '- 차량 검사·보험 만기가 한 달 안인 차량 {{veh_30}} — ' + Y('veh_30') + ' / 기한 지난 차량 {{veh_over}} — ' + Y('veh_over'),
    '- 인허가 만기가 한 달 안인 건 {{lic_30}} — ' + Y('lic_30'),
    '- 운반일지 {{ab_day}} 기준 운반 {{ab_cnt}}건·{{ab_ton}}·잠정 {{ab_prov}} — ' + Y('ab_cnt') + '(없음이면 "운반일지 수집 기록이 없다"고 한 문장)',
  ];
  return { model: MODEL, max_tokens: MAX_TOKENS, system: systemOf(f), output_config: { effort: 'low' }, messages: [{ role: 'user', content: lines.join('\n') }] };
}

// 숫자 자기검증 — 채우기 전(모델 글)과 채운 뒤. 반환 {ok, code, text}.
const RE_KO_NUM = /(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스무|서른|마흔|쉰)\s?(건|곳|대|명|개|번|종|회|톤|일)/;
const ALLOWED_LITERALS = ['30'];   // 템플릿의 "30일 안" — facts 밖에서 허용하는 유일한 숫자
function verifyModelText(text, f) {
  const t = String(text || '').trim();
  if (!t) return { ok: false, code: 'EMPTY' };
  const bare = t.replace(/\{\{\w+\}\}/g, '');   // 자리표시 이름(veh_30 등)의 숫자는 제외하고 본다
  if (/\d/.test(bare)) return { ok: false, code: 'DIGIT' };
  if (RE_KO_NUM.test(bare)) return { ok: false, code: 'KO_NUM' };
  if (/그만/.test(t)) return { ok: false, code: 'STOP_WORD' };
  const fills = fillsOf(f);
  const seen = {};
  const re = /\{\{(\w+)\}\}/g; let m;
  while ((m = re.exec(t))) {
    if (!Object.prototype.hasOwnProperty.call(fills, m[1])) return { ok: false, code: 'UNKNOWN_PLACEHOLDER' };
    seen[m[1]] = (seen[m[1]] || 0) + 1;
    if (seen[m[1]] > 2) return { ok: false, code: 'PLACEHOLDER_REPEAT' };
  }
  return { ok: true, code: '' };
}
function fillText(text, f) {
  const fills = fillsOf(f);
  return String(text || '').replace(/\{\{(\w+)\}\}/g, function (_, k) { return Object.prototype.hasOwnProperty.call(fills, k) ? fills[k] : ''; }).replace(/[ \t]+/g, ' ').trim();
}
// 숫자 묶음(C355): 숫자 사이의 쉼표·점만 묶음에 넣는다 — 종전 /\d[\d,.]*/는 '{{appr_pm}}건.' 대신 '{{appr_pm}}.'처럼 값 바로 뒤 문장부호까지 묶어
//   facts에 없는 '7.'로 떨어뜨렸다(12/3·11/14 NUMBER 2일의 후보 — 꼴은 기록이 없어 못 가림 → 이번부터 shape로 남김). 값끼리 붙은 '74'·'3,5'는 그대로 걸린다.
const RE_NUM_GROUP = /\d+(?:[.,]\d+)*/g;
// 걸린 묶음의 꼴만(값 0): joined = 값 둘 이상이 바로 붙음 · joined_punct = 값끼리 쉼표·점으로 붙음 · other = 그 밖(facts에 없는 숫자)
function numShape(group, vals) {
  const nums = {}; (vals || []).forEach(function (v) { const s = String(v); if (/^\d+$/.test(s)) nums[s] = 1; });
  const memo = {};
  const pieces = function (s) {   // s를 값(숫자만인 값)으로 끊을 수 있는 가장 많은 조각 수, 못 끊으면 0 — 끝 조각 위치로 기억(같은 꼬리 다시 안 셈)
    if (Object.prototype.hasOwnProperty.call(memo, s)) return memo[s];
    let best = 0;
    for (let i = 1; i <= s.length; i++) {
      if (!nums[s.slice(0, i)]) continue;
      if (i === s.length) best = Math.max(best, 1); else { const r = pieces(s.slice(i)); if (r) best = Math.max(best, 1 + r); }
    }
    memo[s] = best;
    return best;
  };
  const g = String(group || '');
  if (g.length > 24) return 'other';   // 값끼리 붙여 이만큼 길어질 일은 없다 — 셈을 짧게 끊는다
  if (/[.,]/.test(g)) return g.split(/[.,]/).every(function (p) { return nums[p]; }) ? 'joined_punct' : 'other';
  return pieces(g) >= 2 ? 'joined' : 'other';   // '10'처럼 값 '1'·'0'이 다 있으면 붙음으로 본다(꼴 후보일 뿐 — 판정은 사람이)
}
function verifyFilled(text, f) {
  const t = String(text || '');
  if (/\{\{/.test(t)) return { ok: false, code: 'PLACEHOLDER_LEFT' };
  // 길이 먼저(C355): 길면서 숫자도 걸린 글이 NUMBER로 떨어져 재요청 기회 없이 틀 문장으로 가던 것을 막는다(재요청 글은 다시 이 검사를 다 거친다).
  if (t.length < LEN_MIN || t.length > LEN_MAX) return { ok: false, code: 'LENGTH', len: t.length, dir: t.length < LEN_MIN ? 'short' : 'long' };   // 길이·방향만(글은 안 남김 — 제목·금액이 들어 있음)
  const fl = fillsOf(f);
  const vals = Object.keys(fl).map(function (k) { return fl[k]; }).concat(ALLOWED_LITERALS);
  const allowed = vals.join(' | ');
  const groups = t.match(RE_NUM_GROUP) || [];
  for (let i = 0; i < groups.length; i++) { if (allowed.indexOf(groups[i]) < 0) return { ok: false, code: 'NUMBER_NOT_IN_FACTS', shape: numShape(groups[i], vals) }; }
  if (/그만/.test(t)) return { ok: false, code: 'STOP_WORD' };
  return { ok: true, code: '' };
}
// 회차 기록(C355 — 값 0): 입력·출력 토큰 나눔 · 모델 글(채우기 전)의 문장 수·자리표시 수.
function tokenSplit(json) {
  const u = (json && json.usage) || {};
  return { in: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), out: u.output_tokens || 0 };
}
// 생각 블록 수(38-C374) — 이 모델은 생각 글을 돌려주지 않아도 블록(빈 thinking + signature)은 온다. 회차 기록에 수만 남겨 '생각이 상한을 다 썼는지'를 가른다
// content가 배열이 아닌 응답에도 던지지 않는다(여기서 던지면 틀 문장으로도 못 넘어가고 생성이 실패한다)
function thinkCount(json) {
  const c = json && json.content;
  if (!Array.isArray(c)) return 0;
  return c.filter(function (b) { return !!b && (b.type === 'thinking' || b.type === 'redacted_thinking'); }).length;
}
function sentCount(raw) { return String(raw || '').split(/(?<!\d)[.?!](?!\d)/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; }).length; }
function phCount(raw) { return (String(raw || '').match(/\{\{\w+\}\}/g) || []).length; }

// ---------- 음성 ----------
function xmlEsc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;'); }
function ssmlOf(text, voice, rate) {
  return '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ko-KR"><voice name="' + xmlEsc(voice) + '"><prosody rate="' + xmlEsc(rate || '0%') + '">' + xmlEsc(text) + '</prosody></voice></speak>';
}
function azureEnv() {
  const key = String(process.env.AZURE_SPEECH_KEY || '').trim(), region = String(process.env.AZURE_SPEECH_REGION || '').trim().toLowerCase();
  return { key: key, region: /^[a-z0-9]{3,30}$/.test(region) ? region : '', ok: !!key && /^[a-z0-9]{3,30}$/.test(region) };
}
async function fetchTimeout(url, opts, ms) {
  const ctl = new AbortController(); const timer = setTimeout(function () { ctl.abort(); }, ms || 30000);
  try { return await fetch(url, Object.assign({}, opts, { signal: ctl.signal })); } finally { clearTimeout(timer); }
}
async function azureTts(ssml) {
  const env = azureEnv(); if (!env.ok) throw new Error('AZURE_ENV_MISSING');
  const res = await fetchTimeout('https://' + env.region + '.tts.speech.microsoft.com/cognitiveservices/v1', {
    method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': env.key, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': MP3_FORMAT, 'User-Agent': 'jongwoon-gw-brief' }, body: ssml }, 45000);
  if (!res.ok) throw new Error('AZURE_HTTP_' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1000) throw new Error('AZURE_EMPTY');
  return buf;
}
async function azureVoices() {
  const env = azureEnv(); if (!env.ok) return { ok: false, code: 'AZURE_ENV_MISSING' };
  const res = await fetchTimeout('https://' + env.region + '.tts.speech.microsoft.com/cognitiveservices/voices/list', { method: 'GET', headers: { 'Ocp-Apim-Subscription-Key': env.key, 'User-Agent': 'jongwoon-gw-brief' } }, 30000);
  if (!res.ok) return { ok: false, code: 'AZURE_HTTP_' + res.status };
  let arr = []; try { arr = await res.json(); } catch (e) { return { ok: false, code: 'AZURE_PARSE' }; }
  const ko = (Array.isArray(arr) ? arr : []).filter(function (v) { return v && /^ko-KR/i.test(String(v.Locale || '')); }).map(function (v) { return String(v.ShortName || ''); });
  return { ok: true, ts: Date.now(), region: env.region, total: Array.isArray(arr) ? arr.length : 0, ko: ko, sunhi: ko.indexOf('ko-KR-SunHiNeural') >= 0 };
}
// ElevenLabs — 호출 경로만(10/21 'ELEVENLABS_API_KEY만 넣으면 전환'). 키가 없으면 호출하지 않는다(브리핑 §8).
async function elevenTts(text, voiceId) {
  const key = String(process.env.ELEVENLABS_API_KEY || '').trim(); if (!key) throw new Error('ELEVENLABS_NO_KEY');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(voiceId || ''))) throw new Error('ELEVENLABS_NO_VOICE');
  const res = await fetchTimeout('https://api.elevenlabs.io/v1/text-to-speech/' + voiceId + '?output_format=mp3_44100_64', {
    method: 'POST', headers: { 'xi-api-key': key, 'Content-Type': 'application/json', 'Accept': 'audio/mpeg' }, body: JSON.stringify({ text: String(text), model_id: 'eleven_multilingual_v2' }) }, 45000);
  if (!res.ok) throw new Error('ELEVENLABS_HTTP_' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1000) throw new Error('ELEVENLABS_EMPTY');
  return buf;
}

// ---------- 사용량·로그 ----------
function usageKey(day) { return 'brief:usage:' + monthOf(day); }
async function usageRead(st, day) {
  try { const r = await blobGet(st, usageKey(day)); if (r.ok && r.data) return { azure_chars: Number(r.data.azure_chars) || 0, claude_tokens: Number(r.data.claude_tokens) || 0, eleven_chars: Number(r.data.eleven_chars) || 0, runs: Number(r.data.runs) || 0 }; } catch (e) {}
  return { azure_chars: 0, claude_tokens: 0, eleven_chars: 0, runs: 0 };
}
async function usageAdd(st, day, add) {
  const u = await usageRead(st, day);
  u.azure_chars += Number(add.azure_chars) || 0; u.claude_tokens += Number(add.claude_tokens) || 0; u.eleven_chars += Number(add.eleven_chars) || 0; u.runs += Number(add.runs) || 0;
  u.month = monthOf(day); u.ts = Date.now(); u.cap_azure = CAP_AZURE_CHARS; u.cap_claude = CAP_CLAUDE_TOKENS; u.cap_eleven = CAP_ELEVEN_CHARS;
  try { await blobSet(st, usageKey(day), u); } catch (e) {}
  return u;
}
function capState(u) {
  return { azure_over: (u.azure_chars || 0) >= CAP_AZURE_CHARS, claude_over: (u.claude_tokens || 0) >= CAP_CLAUDE_TOKENS, azure_pct: Math.round(100 * (u.azure_chars || 0) / CAP_AZURE_CHARS), claude_pct: Math.round(100 * (u.claude_tokens || 0) / CAP_CLAUDE_TOKENS),
    eleven_over: (u.eleven_chars || 0) >= CAP_ELEVEN_CHARS, eleven_pct: Math.round(100 * (u.eleven_chars || 0) / CAP_ELEVEN_CHARS) };
}
// 지난 mp3(순수 — tools/brieftest.mjs): 키 목록 중 'brief:mp3:YYYY-MM-DD'이고 날짜가 오늘 포함 MP3_KEEP_DAYS일보다 앞선 것만. 꼴이 다른 키는 건드리지 않는다.
function mp3Expired(keys, today) {
  const keepFrom = shiftDay(today, -(MP3_KEEP_DAYS - 1));
  return (Array.isArray(keys) ? keys : []).filter(function (k) { const m = /^brief:mp3:(\d{4}-\d{2}-\d{2})$/.exec(String(k)); return !!m && m[1] < keepFrom; }).sort();
}
// 생성 끝에 한 번: 목록 → 지난 것 지우기(한 번에 최대 40 — 처음 쌓인 31일치도 한 번에). 실패는 로그 한 줄뿐(생성 결과를 막지 않음).
async function mp3Prune(st, today, log) {
  try { return await mp3PruneRun(st, today, log); }
  catch (e) { log.push('[보관] mp3 정리 예외 ' + String((e && e.message) || e).slice(0, 40)); return { ok: false, deleted: 0 }; }   // 정리가 던져도 생성 기록(logAppend)은 남게
}
async function mp3PruneRun(st, today, log) {
  const ls = await blobList(st, 'brief:mp3:');
  if (!ls.ok) { log.push('[보관] mp3 목록 실패 ' + (ls.code || '') + ' — 정리 건너뜀'); return { ok: false, deleted: 0 }; }
  const old = mp3Expired(ls.keys, today).slice(0, 40);
  let n = 0, bad = 0;
  for (const k of old) { const r = await blobDelete(st, k); if (r && r.ok) n++; else bad++; }
  if (old.length) log.push('[보관] ' + MP3_KEEP_DAYS + '일 넘은 mp3 ' + n + '개 정리' + (bad ? ' · 실패 ' + bad : ''));
  return { ok: bad === 0, deleted: n };
}
async function logAppend(st, entry) {
  let doc = { schema: 1, items: [] };
  try { const r = await blobGet(st, 'brief:log'); if (r.ok && r.data && Array.isArray(r.data.items)) doc = r.data; } catch (e) {}
  doc.items.push(entry); if (doc.items.length > LOG_KEEP) doc.items = doc.items.slice(-LOG_KEEP);
  doc.ts = Date.now();
  try { await blobSet(st, 'brief:log', doc); } catch (e) {}
}
async function logRead(st, n) {
  try { const r = await blobGet(st, 'brief:log'); if (r.ok && r.data && Array.isArray(r.data.items)) return r.data.items.slice(-(n || 7)).reverse(); } catch (e) {}
  return [];
}

// ---------- 생성(오케스트레이션) ----------
async function readCols(st) {
  const out = {};
  for (const name of ['approvals', 'tasks', 'bids', 'vehicles', 'licenses']) {
    try { const r = await blobGet(st, 'col:' + name); out[name] = (r.ok && r.data) ? r.data : null; } catch (e) { out[name] = null; }
  }
  return out;
}
async function readAbJob(st, today) {
  for (const off of [-1, -2]) {
    const key = 'allbaro:job:ab_cron_' + kstDate(off);
    try { const r = await blobGet(st, key); if (r.ok && r.data && r.data.status === 'done') return r.data; } catch (e) {}
  }
  return null;
}

async function sentence(st, f, today, log) {
  const apiKey = String(process.env.GW_ANTHROPIC_KEY || '').trim();
  const usage = await usageRead(st, today);
  if (!apiKey) return { mode: 'template', reason: 'NO_CLAUDE_KEY', text: templateText(f), tokens: 0 };
  if (capState(usage).claude_over) return { mode: 'template', reason: 'CLAUDE_CAP', text: templateText(f), tokens: 0 };
  const body = claudeBody(f);
  const forb = f.forbidden.concat(f.appr_amt ? [String(f.appr_amt)] : []);
  const sc = scrubPayload(body, forb);
  if (!sc.ok) { log.push('[문장] scrub 걸림 → 템플릿'); return { mode: 'template', reason: 'SCRUB_HIT', text: templateText(f), tokens: 0 }; }
  const lenFail = [];   // 길이로 떨어진 회차마다 {n: 채운 뒤 자 수, dir: short|long} — 글은 남기지 않는다(P1 판11)
  const att = [];       // 회차마다 {in, out, sents, ph, len, code, shape?, think, rawlen} — 수만(C355, 값·글 0). think = 생각 블록 수 · rawlen = 모델 글 자 수(채우기 전 — 끊긴 회차도 잼, 38-C374)
  let retried = false;
  const tpl = function (reason, tokens) { return { mode: 'template', reason: reason, text: templateText(f), tokens: tokens, retry: retried ? 1 : 0, len_fail: lenFail.slice(), att: att.slice() }; };
  // 한 회차: 호출 → stop_reason → 채우기 전 검증 → 채움 → 채운 뒤 검증. 반환 {ok, text} 또는 {ok:false, reason, lenFail?, raw?}
  const once = async function (b, tag) {
    let json;
    try { json = await callApi(apiKey, b, TIMEOUT_MS); }
    catch (e) {
      // detail은 API 오류 문구(키 값 없음 — claude.js가 상태·메시지만 담는다). 400은 요청 형태 문제라 문구가 있어야 고친다.
      att.push({ in: 0, out: 0, sents: 0, ph: 0, len: 0, code: 'CALL_FAIL', think: 0, rawlen: 0 });
      log.push('[문장' + tag + '] Claude 실패 ' + String((e && e.code) || e).slice(0, 40) + (e && e.detail ? ' — ' + String(e.detail).slice(0, 160) : '') + ' → 템플릿');
      return { ok: false, reason: 'CLAUDE_' + String((e && e.code) || 'FAIL').slice(0, 20), tokens: 0 };
    }
    const tokens = usageTokens(json);
    const ts2 = tokenSplit(json);
    const a1 = { in: ts2.in, out: ts2.out, sents: 0, ph: 0, len: 0, code: '', think: thinkCount(json), rawlen: 0 };
    att.push(a1);
    const raw = responseText(json);
    a1.sents = sentCount(raw); a1.ph = phCount(raw); a1.rawlen = raw.length;
    // 끝까지 못 쓴 회차(max_tokens·refusal 등) — 글은 쓰지 않고 수만 남긴다. 다시 부를지는 아래에서 정한다(출력 상한일 때만 한 번 — 38-C374)
    if (json.stop_reason !== 'end_turn') {
      a1.code = 'STOP';
      const sr = String(json.stop_reason || '').slice(0, 20);
      // 첫 회차가 출력 상한이면 아래에서 한 번 더 부를 수 있어 '→ 템플릿'을 붙이지 않는다(월 상한에 막히면 그 줄이 따로 남는다)
      log.push('[문장' + tag + '] stop_reason ' + sr + '(출력 ' + ts2.out + '토큰 · 생각 블록 ' + a1.think + ' · 글 ' + a1.rawlen + '자)' + (sr === 'max_tokens' && !tag ? '' : ' → 템플릿'));
      return { ok: false, reason: 'STOP_' + sr, tokens: tokens };
    }
    const v1 = verifyModelText(raw, f);
    if (!v1.ok) { a1.code = v1.code; log.push('[문장' + tag + '] 자기검증(채우기 전) ' + v1.code + ' → 템플릿'); return { ok: false, reason: 'VERIFY_' + v1.code, tokens: tokens }; }
    const filled = fillText(raw, f);
    a1.len = filled.length;
    const v2 = verifyFilled(filled, f);
    a1.code = v2.ok ? 'OK' : v2.code;
    if (v2.shape) a1.shape = v2.shape;
    if (!v2.ok) {
      if (v2.code === 'LENGTH') {
        const lf = { n: v2.len, dir: v2.dir };
        lenFail.push(lf);
        log.push('[문장' + tag + '] 자기검증(채운 뒤) LENGTH ' + (lf.dir === 'short' ? '짧음' : '김') + ' ' + lf.n + '자(기준 ' + LEN_MIN + '~' + LEN_MAX + ')');
        return { ok: false, reason: 'VERIFY_LENGTH', tokens: tokens, lenFail: lf, raw: raw };
      }
      log.push('[문장' + tag + '] 자기검증(채운 뒤) ' + v2.code + (v2.shape ? '(꼴 ' + v2.shape + ')' : '') + ' → 템플릿');
      return { ok: false, reason: 'VERIFY_' + v2.code, tokens: tokens };
    }
    return { ok: true, text: filled, tokens: tokens };
  };
  const a = await once(body, '');
  if (a.ok) return { mode: 'claude', reason: '', text: a.text, tokens: a.tokens, retry: 0, len_fail: [], att: att.slice() };
  const cut = a.reason === 'STOP_max_tokens';   // 출력 상한에 걸려 글을 못 끝냄(38-C374) — 다른 끝남(refusal 등)·숫자 검사 실패는 다시 부르지 않는다
  if (!a.lenFail && !cut) return tpl(a.reason, a.tokens);
  // 한 번 다시 — 길이로 떨어졌을 때, 또는 출력 상한에 걸렸을 때만(둘 중 어느 쪽이든 생성 한 번에 1회 그대로). 월 상한(CAP_CLAUDE_TOKENS) 안에서만(첫 호출 토큰까지 더해 넘으면 재요청 없이 템플릿). 상한 값은 그대로.
  if ((usage.claude_tokens || 0) + a.tokens >= CAP_CLAUDE_TOKENS) { log.push('[문장] 월 상한 — 재요청 없이 템플릿'); return tpl(a.reason, a.tokens); }
  // 출력 상한에 걸린 날은 같은 요청 그대로 한 번 더(돌려줄 첫 글이 없다). 생각은 끄지 않는다 — 기록 42줄에서 토큰이 적어 생각이 거의 없던 것으로 보이는 첫 글 15번은 한 번도 통과하지 못했다(길이 14·숫자 1 — 12/10 읽음)
  const rb = cut ? body : retryBody(f, a.raw, a.lenFail);
  const sc2 = scrubPayload(rb, forb);
  if (!sc2.ok) { log.push('[문장] 재요청 scrub 걸림 → 템플릿'); return tpl(cut ? a.reason : 'VERIFY_LENGTH', a.tokens); }
  retried = true;
  log.push(cut ? '[문장] 출력 상한 재요청 1회(같은 요청)' : '[문장] 길이 재요청 1회(' + (a.lenFail.dir === 'short' ? '더 길게' : '더 짧게') + ')');
  const b2 = await once(rb, ' 재요청');
  const tok = a.tokens + (b2.tokens || 0);
  if (b2.ok) return { mode: 'claude', reason: '', text: b2.text, tokens: tok, retry: 1, len_fail: lenFail.slice(), att: att.slice() };
  if (b2.lenFail) log.push('[문장 재요청] 길이 ' + (cut ? '' : '또 ') + '벗어남 → 템플릿');
  return tpl(b2.reason, tok);
}

// 목소리 목록 확인(brief:voices) — 없거나 30일 넘었으면 voices/list 1회(무료 GET). 브리핑 §3 D1 끝 조건 "voices/list에 선히 있음 — 없으면 중단·보고".
async function ensureVoices(st, log) {
  let cur = null;
  try { const r = await blobGet(st, 'brief:voices'); if (r.ok && r.data) cur = r.data; } catch (e) {}
  if (cur && cur.ts && (Date.now() - Number(cur.ts)) < 30 * 86400000) return cur;
  let v;
  try { v = await azureVoices(); } catch (e) { v = { ok: false, code: String((e && e.message) || e).slice(0, 40) }; }
  if (!v.ok) { log.push('[음성] voices/list 실패 ' + (v.code || '')); return cur; }
  const doc = { schema: 1, ts: Date.now(), region: v.region, total: v.total, ko: (v.ko || []).slice(0, 40), ko_count: (v.ko || []).length, sunhi: v.sunhi };
  try { await blobSet(st, 'brief:voices', doc); } catch (e) {}
  return doc;
}

async function voiceOf(st, s, text, today, log) {
  const out = { ok: false, reason: '', bytes: 0, chars: 0, provider: s.values.provider, voice: '' };
  if (!s.values.on) { out.reason = 'OFF'; return out; }
  const usage = await usageRead(st, today);
  if (s.values.provider === 'elevenlabs') {
    out.voice = s.values.voice_elevenlabs;
    if (!String(process.env.ELEVENLABS_API_KEY || '').trim()) { out.reason = 'ELEVENLABS_NO_KEY'; return out; }
    if ((usage.eleven_chars || 0) + String(text).length > CAP_ELEVEN_CHARS) { out.reason = 'ELEVENLABS_CAP'; log.push('[음성] ElevenLabs 월 상한 → 글 카드'); return out; }   // 38-T326: 부르기 전에(Azure 길과 같은 꼴)
    try { const buf = await elevenTts(text, s.values.voice_elevenlabs); out.ok = true; out.bytes = buf.length; out.chars = String(text).length; out.b64 = buf.toString('base64'); }
    catch (e) { out.reason = String((e && e.message) || e).slice(0, 40); log.push('[음성] ' + out.reason); }
    return out;
  }
  out.voice = s.values.voice_azure;
  const env = azureEnv(); if (!env.ok) { out.reason = 'AZURE_ENV_MISSING'; return out; }
  const vo = await ensureVoices(st, log);
  if (vo && Array.isArray(vo.ko) && vo.ko.length && vo.ko.indexOf(s.values.voice_azure) < 0) { out.reason = 'VOICE_MISSING'; log.push('[음성] ' + s.values.voice_azure + ' 이 voices/list에 없음 — 중단'); return out; }
  const ssml = ssmlOf(text, s.values.voice_azure, s.values.rate);
  if ((usage.azure_chars || 0) + ssml.length > CAP_AZURE_CHARS) { out.reason = 'AZURE_CAP'; log.push('[음성] 월 상한 → 글 카드'); return out; }
  try { const buf = await azureTts(ssml); out.ok = true; out.bytes = buf.length; out.chars = ssml.length; out.b64 = buf.toString('base64'); }
  catch (e) { out.reason = String((e && e.message) || e).slice(0, 40); log.push('[음성] ' + out.reason); }
  return out;
}

// opts: {force, by}. 반환 {ok, skipped?, doc}. 같은 날 생성본이 있으면 force가 아닌 한 다시 만들지 않는다(유료 호출 2회 방지).
async function generate(st, opts) {
  const o = opts || {}; const today = kstToday(); const t0 = Date.now(); const log = [];
  const dayKey = 'brief:day:' + today;
  if (!o.force) {
    try { const r = await blobGet(st, dayKey); if (r.ok && r.data && r.data.text) return { ok: true, skipped: 'exists', doc: r.data }; } catch (e) {}
  }
  const s = await settingsRead(st);
  const cols = await readCols(st);
  const abJob = await readAbJob(st, today);
  const f = computeFacts(cols, abJob, today);
  const missing = Object.keys(cols).filter(function (k) { return !cols[k]; });
  if (missing.length) log.push('[집계] 못 읽은 컬렉션 ' + missing.join(','));
  const sen = await sentence(st, f, today, log);
  const vo = await voiceOf(st, s, sen.text, today, log);
  const facts = { appr_pm: f.appr_pm, appr_boss: f.appr_boss, appr_amt: f.appr_amt, task_open: f.task_open, task_due: f.task_due, task_review: f.task_review, bid_soon: f.bid_soon, bid_new: f.bid_new,
    veh_30: f.veh_30, veh_over: f.veh_over, lic_30: f.lic_30, ab: f.ab ? { day: f.ab.day, cnt: f.ab.cnt, ton: f.ab.ton, prov: f.ab.prov, src_ts: f.ab.src_ts } : null };
  const doc = { schema: 1, date: today, ts: Date.now(), by: String(o.by || 'cron'), mode: sen.mode, reason: sen.reason, text: sen.text, len: sen.text.length, facts: facts, cols_missing: missing,
    provider: vo.provider, voice: vo.voice, rate: s.values.rate, mp3: { ok: vo.ok, bytes: vo.bytes, chars: vo.chars, reason: vo.reason }, claude: { model: MODEL, tokens: sen.tokens, retry: sen.retry || 0, len_fail: sen.len_fail || [], has: hasCount(f), sent_max: sentMax(f), att: sen.att || [] }, ms: Date.now() - t0, log: log.slice(0, 20) };
  const w = await blobSet(st, dayKey, doc);
  if (!w.ok) return { ok: false, code: w.code, doc: doc };
  if (vo.ok && vo.b64) { await blobSet(st, 'brief:mp3:' + today, { schema: 1, date: today, ts: doc.ts, fmt: 'audio/mpeg', bytes: vo.bytes, b64: vo.b64 }); }
  // 음성 글자는 제공자별 칸에(38-T326 — 종전엔 ElevenLabs 글자도 azure_chars에 셌다)
  const eleven = vo.provider === 'elevenlabs';
  await usageAdd(st, today, { azure_chars: vo.ok && !eleven ? vo.chars : 0, eleven_chars: vo.ok && eleven ? vo.chars : 0, claude_tokens: sen.tokens, runs: 1 });
  const pr = await mp3Prune(st, today, log);   // 보관 mp3 7일(38-T326) — 기록은 아래 로그 한 줄(day 문서는 이미 썼음)
  await logAppend(st, { ts: doc.ts, date: today, by: doc.by, mode: sen.mode, reason: sen.reason, len: doc.len, tokens: sen.tokens, retry: sen.retry || 0, len_fail: sen.len_fail || [], has: hasCount(f), att: sen.att || [], chars: vo.ok ? vo.chars : 0, mp3: vo.ok, mp3_reason: vo.reason, ms: doc.ms, mp3_pruned: pr.deleted, mp3_prune_ok: pr.ok });
  return { ok: true, doc: doc };
}

// ---------- D2 집 PC 재생기(체크 38 D2 — 브리핑 §3 D2 '창 인증 = 브리핑 전용 토큰') — 순수 함수(tools/brieftest.mjs 검증) ----------
// 기기 등록 = 해시만: 창이 비밀 S(32바이트 난수 base64url 43자)를 자기 localStorage에만 두고 서버에는 sha256(S) hex(h)만 간다.
// 짝 맞추기: 창 brief_pair_start {h}(인증 없음) → 6자리 코드(10분) → 관리자 카드 brief_pair_confirm {code} → brief:devices(최대 5대).
// 기기 길(brief_dev_*)은 body.secret → sha256 → devices의 h와 같을 때만, 오늘 브리핑 읽기·재생 보고만(그 밖의 앱 데이터 0).
const PAIR_TTL_MS = 10 * 60000;
const PAIR_MAX = 3;
const DEV_MAX = 5;
const PLAYLOG_KEEP = 60;
const PLAY_KINDS = ['sound', 'text', 'fail'];
function hOk(h) { return typeof h === 'string' && /^[0-9a-f]{64}$/.test(h); }
function secretOk(s) { return typeof s === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s); }
function secretHash(s) { return secretOk(s) ? require('crypto').createHash('sha256').update(s, 'utf8').digest('hex') : ''; }
function playCodeOk(c) { return typeof c === 'string' && /^[A-Z0-9_]{0,32}$/.test(c); }
function pairLive(items, now) { return (Array.isArray(items) ? items : []).filter(function (p) { return p && typeof p.code === 'string' && hOk(p.h) && Number(p.exp) > now; }); }
// randInt(lo, hi) — crypto.randomInt 꼴. 대기끼리 겹치지 않는 6자리(앞 0 포함).
function pairNewCode(live, randInt) {
  const used = {}; (live || []).forEach(function (p) { used[p.code] = 1; });
  for (let i = 0; i < 50; i++) { const c = String(randInt(0, 1000000)).padStart(6, '0'); if (!used[c]) return c; }
  return '';
}
function quietAt(ts) { const hr = new Date(Number(ts) + 9 * 3600000).getUTCHours(); return hr >= 22 || hr < 6; }   // KST 22~06시
function devPublic(d) { return { id: d.id, name: d.name || '', created: d.created || 0, by: d.by || '', last_seen: d.last_seen || 0, last_played: d.last_played || 0 }; }   // h는 빼고
function hEq(a, b) {
  if (!hOk(a) || !hOk(b)) return false;
  return require('crypto').timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}
function playlogPush(items, entry) { const a = (Array.isArray(items) ? items : []).concat([entry]); return a.length > PLAYLOG_KEEP ? a.slice(-PLAYLOG_KEEP) : a; }

module.exports = { PAIR_TTL_MS, PAIR_MAX, DEV_MAX, PLAYLOG_KEEP, PLAY_KINDS, hOk, secretOk, secretHash, playCodeOk, pairLive, pairNewCode, quietAt, devPublic, hEq, playlogPush,
  SETTINGS_KEY, PROVIDERS, RATES, CAP_AZURE_CHARS, CAP_CLAUDE_TOKENS, ADMIN_RUNS_PER_DAY, MODEL, LEN_MIN, LEN_MAX,
  kstToday, kstDate, hhmm, dayDiff, shiftDay, prevWeekday, koDate, fmtWon, computeFacts, fillsOf, templateText, claudeBody, retryBody, bareRange, fillChars, LEN_AIM, verifyModelText, fillText, verifyFilled, xmlEsc, ssmlOf,
  HAS_KEYS, hasCount, sentMax, RE_NUM_GROUP, numShape, tokenSplit, sentCount, phCount, thinkCount, MAX_TOKENS, TIMEOUT_MS,
  CAP_ELEVEN_CHARS, MP3_KEEP_DAYS, mp3Expired, mp3Prune,
  settingsDefaults, settingsValid, settingsNormalize, settingsRead, settingsPublic, azureEnv, azureVoices, azureTts, elevenTts, ensureVoices,
  usageRead, usageAdd, capState, logAppend, logRead, generate };
