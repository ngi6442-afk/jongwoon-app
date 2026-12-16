'use strict';
// 사진AI(블로그 초안·태그) 작업의 공용 층 — v360(PM 2026-09-16 "틀어막지 말고 근본적으로").
//
// 문제였던 구조: 생성 시작과 결과 적용을 "기록을 저장한 사람의 브라우저"가 했다(paKick → 폴링 → paApplyToRecord).
//   브라우저가 닫히거나(폰에서 등록 뒤 화면 끔), 대기열이 메모리에서 사라지거나(9/7), 서버의 모델 호출이 한 번 끊기면(9/16 08:58 NETWORK)
//   아무도 다시 하지 않고 카드에는 "사진AI 미생성"만 남았다. 세 번째 같은 사고.
// 바뀐 구조: ① 워커가 끝나면 결과를 **기록(col:promo)에 직접 쓴다**(브라우저 불필요) ② 실패·진행 상태를 기록의 ai_st에 남겨 카드가 말로 보여준다
//   ③ 크론(gw-promo-ai-cron, 10분)이 "사진은 있는데 초안이 없는 기록"을 찾아 서버가 다시 시작한다(재시도 4회, 10·30·120분 간격) ④ 완료됐는데 적용 안 된 옛 작업도 크론이 적용.
//   브라우저의 즉시 시작(paKick)은 빠른 길로 남긴다 — 없어도 크론이 끝까지 간다.
const crypto = require('crypto');
const { blobGet, blobSet } = require('./blobs');
const { issueSession } = require('./session');

const USAGE_KEY = 'promoai:usage';
const MAX_PHOTOS = 30;                     // 비용 상한(계약서 A절) — 초과분은 앞 30장만
// v610(10-C392): 잠금·'running' 판정은 워커가 살아 있을 수 있는 가장 긴 시간(넷리파이 백그라운드 15분)보다 길어야 한다.
//   종전 5분 잠금은 12/11 실측 생성 시간(393~430초)보다 짧아, 도는 작업 옆에 [사진으로 다시 쓰기]가 하나 더 돌 수 있었다.
const LOCK_TTL_MS = 16 * 60 * 1000;        // 같은 기록 동시 생성 잠금(워커가 죽어도 16분 뒤 만료)
const MONTH_CALL_CAP = 500;                // 월 호출 상한 — 넘으면 조용히 줄이지 않고 거부(사람이 볼 일)
const RE_REC_ID = /^[A-Za-z0-9_-]{2,48}$/;
const RE_ATT = /^att_[a-f0-9]{16}$/i;
const RETRY_MIN = [0, 10, 30, 120];        // n번째 실패 뒤 다시 시도까지의 간격(분): 즉시 → 10분 → 30분 → 2시간
const MAX_TRIES = 4;                       // 그 뒤로는 사람이 카드에서 버튼으로(카드에 이유가 적혀 있다)
const RUNNING_STALE_MS = 16 * 60 * 1000;   // 'running'이 16분 넘게 그대로면 워커가 죽은 것으로 보고 다시 시도(백그라운드 상한 15분 + 여유 — v610)
const AUTO_STATUSES = { review: 1, rejected: 1, approved: 1 };   // 게시 완료(posted)는 손대지 않는다
// 체크 10 2단계 E(C061, PM 11/10 '2단계 ㄱ'): API 잔액 부족은 일시 오류 — 시도 횟수를 쓰지 않고, 충전될 때까지 한 시간에 한 건씩만 다시 본다.
//   10/23 잔액 부족이 HTTP 400(BAD_REQUEST)로 와서 재시도 4회를 다 쓰고 멈췄고, 그사이 템플릿 예비 글이 10/30·11/2에 그대로 게시됐다.
//   판정은 이 파일 setAiState 한 곳(워커 finish·크론 공용) — 옛 기록(이미 게시된 BAD_REQUEST 2건)의 상태값은 다시 해석하지 않는다(PM 11/10 '기존글은 그대로').
const CREDIT_RE = /credit balance is too low|purchase credits/i;
const CREDIT_WAIT_MIN = 60;                // 잔액 부족 뒤 다시 보는 간격(분) — 전체에서 한 건씩(사진 수십 장 요청을 헛되이 되풀이하지 않게)
// v610(10-C392): 보안 검사(LEAK_BLOCKED)에 걸린 자리 — 값은 어디에도 적지 않고 '칸 열쇠'와 '종류'만 남긴다(화면이 한글로 안내).
//   열쇠 = 워커 input 조립(gw-promo-ai-run-background)의 필드를 사람 화면 칸으로 묶은 것. 사람이 고칠 칸이 아닌 자리는 그렇다고 적는다.
//   index.html PA_LEAK_LABEL과 열쇠가 같아야 한다(uismoke·servertest 대조).
//   v611(10-C396): note = 현장 메모(기록 memo) · reject_note = 반려 사유(기록 note) — 두 칸을 따로 검사·따로 이름.
const LEAK_LABEL = {
  region: '지역', facility: '시설·대상', problem: '문제·상황', metric: '수치',          // [+ 현장 기록] 입력 칸 — v611부터 기록 창 '기록 칸 고치기'에서도 고침
  note: '현장 메모', reject_note: '반려 사유', shot_at: '사진 촬영 시각', contract: '관련 계약에서 가져온 공종·지역',
  photo_names: '사진 파일 이름·촬영 시각', history: '최근 글·학습 자료', prompt: '자동으로 붙는 안내문',
};
const LEAK_FIELDS = Object.keys(LEAK_LABEL);
const LEAK_KINDS = ['금액', '발주처', '입찰번호', '담당자', '면허', '계약ID', '계약 세부정보', '검사 불능'];   // 워커 forbiddenFrom 분류명(+labelOf·guard 기본값)
const LEAK_INPUT_MAP = [['region', 'region'], ['facility', 'facility'], ['problem', 'problem'], ['metric', 'metric'], ['note', 'note'], ['reject_note', 'reject_note'], ['shot_at', 'shot_at'],
  ['contract', 'contract'], ['auto_facts', 'photo_names'], ['recent_titles', 'history'], ['own_titles', 'history'], ['recent_heads', 'history'],
  ['exemplar', 'history'], ['lessons', 'history'], ['qrules', 'history'], ['qfocus', 'history']];
// 걸린 칸 찾기(순수 함수) — 워커의 전송 직전 검사와 같은 검사 함수(scrub = scrubPayload)·같은 금지 문자열 사전 F([{s,label}])로
//   input 필드를 금지 문자열 하나씩 본다 → 칸 열쇠와 '그 칸에서 실제로 걸린 금지어의 종류'(검토 5: 칸과 종류가 다른 금지어에서 온 엉뚱한 짝 방지).
//   input 필드에 없으면(조립된 system/user 문구에서만 걸림·짝 없는 필드) fields ['prompt']·kinds []. 반환은 열쇠·분류명뿐(값 없음).
function leakFields(scrub, input, F) {
  const fields = [], kinds = [];
  const list = Array.isArray(F) ? F : [];
  const hit = function (v, s) { let r = null; try { r = scrub({ v: v }, [s]); } catch (e) { r = null; } return !(r && r.ok === true); };
  for (const pair of LEAK_INPUT_MAP) {
    const v = input ? input[pair[0]] : undefined;
    if (v === undefined || v === null || v === '') continue;
    for (const f of list) {
      if (!f || !hit(v, f.s)) continue;
      if (fields.indexOf(pair[1]) < 0) fields.push(pair[1]);
      if (kinds.indexOf(f.label) < 0) kinds.push(f.label);
    }
  }
  if (!fields.length) fields.push('prompt');
  return { fields: fields, kinds: kinds };
}
// 기록할 종류 — 칸에서 걸린 종류가 하나면 그것, 여럿이면 '계약 세부정보'(화면 '계약 정보'), 칸에서 못 찾았으면 전체 검사의 분류명
function leakKind(kinds, fallback) {
  const k = Array.isArray(kinds) ? kinds : [];
  if (k.length === 1) return k[0];
  if (k.length > 1) return '계약 세부정보';
  return fallback;
}
// 기록·잡에 남길 꼴로 거르기 — 열쇠·종류 모두 정해진 목록 안의 것만(값이 끼어들 길 없음)
function leakInfo(kind, fields) {
  const k = LEAK_KINDS.indexOf(String(kind || '')) >= 0 ? String(kind) : '계약 세부정보';
  const f = (Array.isArray(fields) ? fields : []).map(String).filter(function (x, i, a) { return LEAK_FIELDS.indexOf(x) >= 0 && a.indexOf(x) === i; }).slice(0, LEAK_FIELDS.length);
  return { kind: k, fields: f };
}
function failCode(code, detail) { return (String(code || '') === 'BAD_REQUEST' && CREDIT_RE.test(String(detail || ''))) ? 'CREDIT_LOW' : String(code || ''); }

function jobKey(id) { return `promoai:job:${id}`; }
function lockKey(promoId) { return `promoai:lock:${promoId}`; }
function kstDate(ts) { return new Date((ts || Date.now()) + 9 * 3600000).toISOString().slice(0, 10); }
function kstMonth(ts) { return kstDate(ts).slice(0, 7); }
function newJobId() { return 'pa_gen_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex'); }

function monthUsage(doc, month) {
  const m = (doc && doc.months && doc.months[month]) || {};
  const n = function (v) { const x = Number(v); return (Number.isFinite(x) && x >= 0) ? Math.floor(x) : 0; };
  return { month: month, calls: n(m.calls), total: n(m.total) };
}

function pickPhotoIds(rec) {
  const raw = (rec && Array.isArray(rec.photos)) ? rec.photos : [];
  const seen = Object.create(null);
  const ids = [];
  for (const p of raw) {
    const id = String((p && p.id) || '').trim();
    if (!RE_ATT.test(id) || seen[id]) continue;
    seen[id] = 1;
    ids.push(id);
  }
  return { total: ids.length, use: ids.slice(0, MAX_PHOTOS) };
}

// 기록의 자동 생성 상태 — 카드가 읽어 말로 보여준다. running은 시도 횟수를 올린다(재시도 간격·상한의 기준).
function setAiState(rec, st, extra, now) {
  const prev = (rec && rec.ai_st && typeof rec.ai_st === 'object') ? rec.ai_st : {};
  // C132(11/13 prmwe7mn02k90wz): 초안(ai)이 이미 실린 기록은 뒤늦은 시도의 실패·진행 상태로 덮지 않는다 — 상태는 그 초안을 만든 done 그대로(재생성 결과는 applyResult·화면 적용이 done으로 씀)
  if (rec && rec.ai && st !== 'done') return prev;
  const tries = Number(prev.tries) || 0;
  const o = { st: st, ts: now || Date.now(), tries: st === 'running' ? tries + 1 : tries };
  if (extra && extra.job) o.job = String(extra.job);
  if (extra && extra.code) o.code = failCode(extra.code, extra.detail).slice(0, 40);
  if (extra && extra.detail) o.detail = String(extra.detail).slice(0, 120);
  if (st === 'fail' && extra && extra.leak && typeof extra.leak === 'object') o.leak = leakInfo(extra.leak.kind, extra.leak.fields);   // v610 걸린 칸 열쇠·종류(값 없음)
  // 잔액 부족은 시도 횟수를 쓰지 않는다 — running 때 올린 1을 되돌린다(충전되면 크론이 이어서 만든다)
  if (st === 'fail' && o.code === 'CREDIT_LOW') o.tries = Math.max(0, tries - 1);
  rec.ai_st = o;
  return o;
}

// 워커 결과를 기록에 적용(순수 함수) — 앱 paApplyToRecord와 같은 필드 규칙. 이미 적용된(ai 있음) 기록은 건드리지 않는다(멱등).
function applyResult(doc, promoId, res, now) {
  const items = (doc && Array.isArray(doc.items)) ? doc.items : [];
  const rec = items.filter(function (it) { return it && it.id === promoId && it.del !== 1; })[0] || null;
  if (!rec) return { changed: false, why: 'NOT_FOUND' };
  if (rec.ai) return { changed: false, why: 'ALREADY', rec: rec };
  const title = String((res && res.title) || ''), body = String((res && res.body) || '');
  const tags = (Array.isArray(res && res.tags) ? res.tags : []).slice(0, 25).map(function (t) { return String(t).slice(0, 30); }).filter(Boolean);
  now = now || Date.now();
  const tk = res.tokens;
  const aiRec = { model: String((res && res.model) || ''), tokens: (tk && typeof tk === 'object') ? (Number(tk.total) || 0) : (Number(tk) || 0), ts: now, tt: String((res && res.tt) || ''), by: 'server' };
  if (res && res.pv) aiRec.pv = String(res.pv).slice(0, 20);   // 체크 10 2단계 — 프롬프트 판(품질 점수를 판별로 비교)
  // 게시 완료 기록은 글을 바꾸지 않는다 — 네이버에 이미 올라간 글이다. 태그만 채운다(PM 9/16: 9/7 용흥동 글이 태그 없이 게시됨 — 태그는 게시글 편집으로 넣을 수 있다).
  if (String(rec.status || '') === 'posted') {
    if (!tags.length) return { changed: false, why: 'EMPTY', rec: rec };
    rec.tags = tags;
    aiRec.tags_only = 1;
    rec.ai = aiRec;
    rec.updated = kstDate(now);
    rec.updated_ts = now;
    setAiState(rec, 'done', { job: res.job }, now);
    return { changed: true, rec: rec, tags_only: true };
  }
  if (!title || !body) return { changed: false, why: 'EMPTY', rec: rec };
  if (!rec.pre_ai) rec.pre_ai = { title: String(rec.title || ''), body: String(rec.body || '') };
  rec.title = title;
  rec.body = body;
  rec.ai = aiRec;
  if (tags.length) rec.tags = tags;
  rec.updated = kstDate(now);
  rec.updated_ts = now;   // 앱 mergePromo는 updated_ts가 큰 쪽을 이긴다 — 브라우저의 낡은 사본이 이 적용을 덮지 못하게
  setAiState(rec, 'done', { job: res.job }, now);
  return { changed: true, rec: rec };
}

// 서버가 다시 시작할 기록 고르기(순수 함수). 사진은 있는데 초안이 없고, 게시 전이며, 잠금·진행 중·재시도 간격·상한에 걸리지 않는 것.
function pickCandidates(items, now, locks) {
  now = now || Date.now();
  locks = locks || {};
  const out = [];
  // 잔액 부족(CREDIT_LOW) 기록은 전체에서 마지막 실패로부터 CREDIT_WAIT_MIN이 지나고 지금 도는 생성이 없을 때, 가장 오래된 한 건만 다시 시도한다
  //   (도는 생성이 있으면 기다린다 — 그 한 건이 다시 잔액 부족이면 한 시간 뒤, 성공하면 다음 회차에 다음 건)
  let lastCredit = 0, creditRunning = false, creditPicked = false;
  for (const r of (items || [])) {
    const s0 = r && r.ai_st;
    if (!r || r.del === 1 || !s0) continue;
    if (!r.ai && s0.st === 'fail' && s0.code === 'CREDIT_LOW') lastCredit = Math.max(lastCredit, Number(s0.ts) || 0);
    if (s0.st === 'running' && (now - (Number(s0.ts) || 0)) < RUNNING_STALE_MS) creditRunning = true;
  }
  const creditOpen = (now - lastCredit) >= CREDIT_WAIT_MIN * 60000 && !creditRunning;
  for (const rec of (items || []).slice().sort(function (a, b) { return (Number(a && a.ts) || 0) - (Number(b && b.ts) || 0); })) {
    if (!rec || rec.del === 1 || rec.ai) continue;
    const posted = String(rec.status || '') === 'posted';
    // 게시 완료라도 태그가 비어 있으면 대상(태그만 생성·적용 — applyResult가 글은 안 바꾼다). 태그가 있으면 손대지 않는다.
    if (posted) { if (Array.isArray(rec.tags) && rec.tags.length) continue; }
    else if (!AUTO_STATUSES[String(rec.status || 'review')]) continue;
    if (!pickPhotoIds(rec).total) continue;
    const lk = locks[rec.id];
    if (lk && lk.ts && (now - lk.ts) < LOCK_TTL_MS) continue;          // 지금 돌고 있음
    const s = (rec.ai_st && typeof rec.ai_st === 'object') ? rec.ai_st : null;
    let why = 'never';
    if (s) {
      const tries = Number(s.tries) || 0;
      if (s.st === 'running') {
        if ((now - (Number(s.ts) || 0)) < RUNNING_STALE_MS) continue;   // 워커 진행 중
        why = 'stale_running';
      } else if (s.st === 'fail' && s.code === 'CREDIT_LOW') {
        if (!creditOpen || creditPicked) continue;                        // 잔액 부족 — 한 시간에 한 건만(충전되면 그 한 건이 성공하고 다음 회차에 다음 건)
        creditPicked = true;
        why = 'credit_retry';
      } else if (s.st === 'fail') {
        if (tries >= MAX_TRIES) continue;                                 // 자동 재시도 끝 — 카드에 이유가 적혀 있다
        const waitMin = RETRY_MIN[Math.min(tries, RETRY_MIN.length - 1)];
        if ((now - (Number(s.ts) || 0)) < waitMin * 60000) continue;    // 재시도 간격
        why = 'retry_' + tries;
      } else if (s.st === 'done') {
        why = 'done_not_applied';   // 결과가 기록에 안 실렸다(옛 워커) — 크론이 job에서 적용을 먼저 시도한다
      }
    }
    out.push({ rec: rec, why: why });
  }
  out.sort(function (a, b) { return (Number(a.rec.ts) || 0) - (Number(b.rec.ts) || 0); });
  return out;
}

// col:promo 읽기-수정-쓰기(짧은 창). 바뀐 게 없으면 쓰지 않는다.
async function updatePromo(st, promoId, fn, now) {
  const pr = await blobGet(st, 'col:promo');
  if (!pr.ok) return { ok: false, code: pr.code || 'PROMO_READ_FAILED' };
  const doc = (pr.data && typeof pr.data === 'object') ? pr.data : { schema: 1, items: [] };
  if (!Array.isArray(doc.items)) doc.items = [];
  const rec = doc.items.filter(function (it) { return it && it.id === promoId && it.del !== 1; })[0] || null;
  if (!rec) return { ok: false, code: 'PROMO_NOT_FOUND' };
  const before = JSON.stringify(rec);
  const r = fn(rec, doc) || {};
  if (JSON.stringify(rec) === before) return { ok: true, changed: false, result: r };
  doc.updated_at = now || Date.now();
  const w = await blobSet(st, 'col:promo', doc);
  if (!w.ok) return { ok: false, code: w.code || 'PROMO_WRITE_FAILED' };
  return { ok: true, changed: true, result: r };
}

async function kickBackground(job, promoId, contractId, maxPhotos) {
  const s = issueSession({ id: '__promoai__', role: 'system' });
  if (!s.ok) return { ok: false, code: s.code || 'SERVER_CONFIG_MISSING' };
  const base = String(process.env.URL || '').replace(/\/$/, '');
  if (!base) return { ok: false, code: 'NO_SITE_URL' };
  try {
    const resp = await fetch(base + '/.netlify/functions/gw-promo-ai-run-background', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + s.token },
      body: JSON.stringify({ job: job, mode: 'draft', promo_id: promoId, contract_id: contractId || '', max_photos: maxPhotos }),
    });
    if (!resp.ok && resp.status !== 202) return { ok: false, code: 'KICKOFF_HTTP_' + resp.status };
    return { ok: true };
  } catch (e) {
    return { ok: false, code: 'KICKOFF_FAILED' };
  }
}

// 작업 시작 — 버튼(gw-promo-ai pa_generate)·크론 공용. 검증 → 월 상한 → 잠금 → job 선기록 → 워커 기동.
// 반환 {ok:true, job, photo_n, photo_total, photo_capped} | {ok:false, code, status(HTTP), ...}
async function startJob(st, opts) {
  const promoId = String((opts && opts.promoId) || '').trim();
  const contractId = String((opts && opts.contractId) || '').trim();
  const by = String((opts && opts.by) || '').slice(0, 40);
  if (!RE_REC_ID.test(promoId)) return { ok: false, status: 400, code: 'BAD_PROMO_ID' };
  if (contractId && !RE_REC_ID.test(contractId)) return { ok: false, status: 400, code: 'BAD_CONTRACT_ID' };
  let items = opts && Array.isArray(opts.promoItems) ? opts.promoItems : null;
  if (!items) {
    const pr = await blobGet(st, 'col:promo');
    if (!pr.ok) return { ok: false, status: 500, code: pr.code || 'PROMO_READ_FAILED' };
    items = (pr.data && Array.isArray(pr.data.items)) ? pr.data.items : [];
  }
  const rec = items.filter(function (it) { return it && it.id === promoId && it.del !== 1; })[0] || null;
  if (!rec) return { ok: false, status: 404, code: 'PROMO_NOT_FOUND' };
  const ph = pickPhotoIds(rec);
  if (!ph.use.length) return { ok: false, status: 400, code: 'NO_PHOTOS' };
  if (contractId) {
    const cr = await blobGet(st, 'col:contracts');
    if (!cr.ok) return { ok: false, status: 500, code: cr.code || 'CONTRACT_READ_FAILED' };
    const citems = (cr.data && Array.isArray(cr.data.items)) ? cr.data.items : [];
    if (!citems.some(function (it) { return it && it.id === contractId && it.del !== 1; })) return { ok: false, status: 404, code: 'CONTRACT_NOT_FOUND' };
  }
  const ur = await blobGet(st, USAGE_KEY);
  if (ur.ok) {
    const mu = monthUsage(ur.data, kstMonth());
    if (mu.calls >= MONTH_CALL_CAP) return { ok: false, status: 429, code: 'BUDGET_CAP', usage: mu, month_cap: MONTH_CALL_CAP };
  }
  const lk = await blobGet(st, lockKey(promoId));
  if (lk.ok && lk.data && lk.data.ts && (Date.now() - lk.data.ts) < LOCK_TTL_MS) {
    return { ok: false, status: 409, code: 'ALREADY_RUNNING', job: String(lk.data.job || '') };
  }
  const job = newJobId();
  await blobSet(st, lockKey(promoId), { ts: Date.now(), job: job });
  const base = { ts: Date.now(), mode: 'draft', by: by, promo_id: promoId, contract_id: contractId,
    photo_n: ph.use.length, photo_total: ph.total, photo_capped: ph.total > ph.use.length };
  await blobSet(st, jobKey(job), Object.assign({ status: 'queued' }, base));
  const k = await kickBackground(job, promoId, contractId, MAX_PHOTOS);
  if (!k.ok) {
    await blobSet(st, jobKey(job), Object.assign({ status: 'fail', code: k.code }, base));
    try { await blobSet(st, lockKey(promoId), { ts: 0, job: '' }); } catch (e) {}
    return { ok: false, status: 500, code: k.code, job: job };
  }
  return { ok: true, job: job, photo_n: ph.use.length, photo_total: ph.total, photo_capped: ph.total > ph.use.length };
}

// v389 자동 학습 — 생성 성공 때 초안을 보존한다(applyResult가 기록 본문을 덮고 검수에서 고치면 초안이 사라지므로). 기록당 최근 DRAFT_KEEP건.
const DRAFT_KEEP = 3;
function draftKey(promoId) { return `promoai:draft:${promoId}`; }
// extra(체크 10 2단계, 없어도 됨) = {scenes, pv} — 사진 판독표·프롬프트 판을 초안 곁에 남긴다(3단계 판정 재료·판별 점수 비교)
async function saveDraft(st, promoId, job, title, body, now, extra) {
  try {
    if (!RE_REC_ID.test(String(promoId || '')) || !body) return { ok: false, code: 'BAD_INPUT' };
    const r = await blobGet(st, draftKey(promoId));
    const items = (r.ok && r.data && Array.isArray(r.data.items)) ? r.data.items : [];
    if (items.some(function (x) { return x && job && x.job === job; })) return { ok: true, dup: true };
    const it = { job: String(job || ''), title: String(title || '').slice(0, 200), body: String(body || '').slice(0, 12000), ts: now || Date.now() };
    if (extra && Array.isArray(extra.scenes) && extra.scenes.length) it.scenes = extra.scenes.slice(0, 40);
    if (extra && extra.pv) it.pv = String(extra.pv).slice(0, 20);
    items.push(it);
    const w = await blobSet(st, draftKey(promoId), { schema: 1, items: items.slice(-DRAFT_KEEP), updated_at: now || Date.now() });
    return { ok: !!w.ok, code: w.code };
  } catch (e) { return { ok: false, code: 'DRAFT_THREW' }; }
}

module.exports = {
  USAGE_KEY, MAX_PHOTOS, LOCK_TTL_MS, MONTH_CALL_CAP, RE_REC_ID, RE_ATT, RETRY_MIN, MAX_TRIES, RUNNING_STALE_MS, DRAFT_KEEP, CREDIT_RE, CREDIT_WAIT_MIN,
  LEAK_LABEL, LEAK_FIELDS, LEAK_KINDS, leakFields, leakKind, leakInfo,
  jobKey, lockKey, draftKey, kstDate, kstMonth, newJobId, monthUsage, pickPhotoIds, failCode, setAiState, applyResult, pickCandidates, updatePromo, kickBackground, startJob, saveDraft,
};
