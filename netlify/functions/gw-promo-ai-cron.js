'use strict';
// 사진AI(블로그 초안·태그) 자동 생성 감독 크론 — netlify.toml schedule = "*/10 * * * *" (10분마다). v360(PM 2026-09-16 "근본적으로").
// 하는 일(모두 서버, 브라우저 없이):
//   ① 끝났는데 기록에 안 실린 작업(옛 워커·브라우저 닫힘)을 job blob에서 찾아 기록에 적용
//   ② 사진은 있는데 초안이 없는 게시 전 기록을 골라 다시 시작(잠금·진행 중·재시도 간격 10/30/120분·상한 4회 준수, 회차당 최대 3건)
// 상태는 기록의 ai_st(running/fail/done, tries, code)로 남겨 카드가 말로 보여준다. 게시 완료 기록은 손대지 않는다.
const { setupBlobContext, store, blobGet, blobList } = require('./_lib/blobs');
const { stamp } = require('./_lib/cronstamp');   // v398 실행 흔적 it:cron:<fn>:last(시작만 — 반환 경로가 많아 끝 스탬프는 생략)
const PJ = require('./_lib/promoai_job');

const DATA = 'gw_data';
const MAX_KICKS = 3;          // 회차당 시작 상한(비용·동시성)
const MAX_JOB_SCAN = 80;      // job blob 훑기 상한

async function applyDoneJobs(st, doc, now) {
  // 기록별 최신 done job을 찾아 적용(ai 없는 기록만). job blob은 promoai:job:pa_gen_<base36 ts>_<hex> — 키의 ts로 최신순.
  const items = Array.isArray(doc.items) ? doc.items : [];
  const need = Object.create(null);
  for (const r of items) { if (r && r.del !== 1 && !r.ai && PJ.pickPhotoIds(r).total) need[r.id] = 1; }
  if (!Object.keys(need).length) return { applied: 0, scanned: 0 };
  const l = await blobList(st, 'promoai:job:');
  if (!l.ok) return { applied: 0, scanned: 0, error: l.code || 'LIST_FAILED' };
  const keys = (l.keys || []).filter(function (k) { return k.indexOf('promoai:job:') === 0; }).sort().reverse().slice(0, MAX_JOB_SCAN);
  let applied = 0, scanned = 0;
  const seen = Object.create(null);
  for (const k of keys) {
    const r = await blobGet(st, k);
    scanned++;
    if (!r.ok || !r.data) continue;
    const j = r.data;
    const pid = String(j.promo_id || '');
    if (!need[pid] || seen[pid]) continue;
    if (j.status !== 'done' || !j.title || !j.body) continue;
    seen[pid] = 1;
    const a = PJ.applyResult(doc, pid, { title: j.title, body: j.body, tags: j.tags, model: j.model, tokens: j.used_tokens, tt: j.title_type, job: k.slice('promoai:job:'.length), pv: j.prompt_ver }, now);
    if (a.changed) { applied++; try { await PJ.saveDraft(st, pid, k.slice('promoai:job:'.length), j.title, j.body, now, { scenes: j.scenes, pv: j.prompt_ver }); } catch (e) {} }   // v389 초안 보존(옛 워커 결과도) · 체크 10 2단계 판독표·프롬프트 판
  }
  return { applied: applied, scanned: scanned };
}

// C259: 판 없는 사진(maskmeta 없음 — 작업 기록 없음·실패·시간 초과)은 게시 완료 기록까지 처음 감지와 같게 다시 건다(먼저 · 회차당 1건 공유 · 아래 MISS_* 규칙).
// 옛 판 재감지(v364 → v371): 게시 전 기록의 사진 중 maskmeta.model에 'platedet'가 없는(=번호판 전용 경로 이전) 자동 판만 골라 그 사진들만 mask_start(force). 회차당 1건.
//   적대 검증(9/16) 반영: 사람 판(human)은 제외 · 옛 판 사진 id만 워커에(새 판·시간 초과 꼬리 재감지 낭비 없음) · 시도 수는 실제 기동 때만(REMASK_MAX회, 잠금·예산·기동 실패는 안 셈)
//   · 크론은 월 상한의 70%까지만(사람 몫 보호) · 옛 판이 없거나 상한에 닿은 기록은 promomask:remask:<id>.done 표식 → 기록이 바뀌기 전엔 maskmeta를 다시 안 읽는다(10분마다 전수 읽기 방지, 30초 제한)
const REMASK_MAX = 2, REMASK_CAP_RATIO = 0.7, REMASK_PHOTOS = 40;
const PLATE_ONLY_MAX = 1;   // T048: 게시 완료 글 옛 판 '번호판만 바꾸기'는 기록당 1회(못 잡은 사진은 옛 판 그대로 남으므로 되풀이하지 않는다)
const REMASK_PAUSE_MS = 6 * 3600000;   // 검출기 장애(det_down)·전역 거부(예산·설정·기동 실패) 뒤 쉬는 시간 — 검증 #6·#8·#12
const REMASK_GLOBAL_KEY = 'promomask:remask';   // 전역 중단 표식 {until, code}
const GLOBAL_CODES = { BUDGET_CAP: 1, ENV_MISSING: 1, NO_SITE_URL: 1, SERVER_CONFIG_MISSING: 1, KICKOFF_FAILED: 1 };
const LOCK_TTL_MS = 15 * 60 * 1000;
const RE_PROMO_ID = /^[A-Za-z0-9_-]{2,48}$/;
// C259 판 없는 사진(작업 기록 없음·실패·시간 초과) 가리기 — 표식 promomask:remask:<id>의 mtries·mts(옛 판 tries와 따로 센다)
const RE_ATT = /^att_[a-f0-9]{16}$/i;
const MISS_MAX = PJ.MAX_TRIES;              // 사진당이 아니라 기록당 시도 상한(4) — 영원히 실패하는 사진이 크론을 막지 않게
const MISS_GRACE_MS = 10 * 60 * 1000;      // 첫 시도는 기록이 바뀌고 10분 뒤(앱이 저장 직후 거는 자동 감지에 맡김)
const REMASK_SCAN_MS = 12000;            // ③ 훑기 시간 상한(크론 함수 30초 안 — ①②④⑤⑥ 몫 남김)
const REMASK_DONE_V = 2;                   // done 표식 판 — 판 없는 사진 규칙 전에 쓴 표식은 한 번 다시 본다
const { absent } = require('./_lib/maskgate');
async function remaskOld(st, doc, now) {
  const { blobSet } = require('./_lib/blobs');
  const MK = require('./gw-promo-mask');
  if (!MK || typeof MK.startForCron !== 'function') return { skipped: 'no_start' };
  const g = await blobGet(st, REMASK_GLOBAL_KEY);
  if (g.ok && g.data && Number(g.data.until) > now) return { skipped: 'global', code: String(g.data.code || ''), until: Number(g.data.until) };   // 전역 거부 뒤 6시간은 ③ 전체를 쉰다(고아 job·읽기 낭비 방지)
  const fst = store('gw_files');
  // C259: 게시 완료 기록도 본다(공개 길은 가린 판이 확인된 사진만 내므로 판 없는 사진은 블로그·갤러리에서 빠진다 — 판을 만들어 채운다).
  //   게시 완료 기록은 '판 없는 사진'만(옛 판 재감지는 종전대로 게시 전 기록만).
  const items = (doc.items || []).filter(function (r) { return r && r.del !== 1 && Array.isArray(r.photos) && r.photos.length && RE_PROMO_ID.test(String(r.id || '')); });
  let capped = 0, scanned = 0, mcapped = 0;
  for (const r of items) {
    if (Date.now() - now > REMASK_SCAN_MS) return { promo: '', old: 0, capped: capped, mcapped: mcapped, scanned: scanned, partial: true };   // C259: 게시 완료 기록까지 넓혀 첫 회차들은 읽을 것이 많다 — 함수 시간 안에서 끊고 다음 회차에 이어 본다(done 표식이 쌓여 줄어든다)
    const posted = r.status === 'posted';
    const tk = 'promomask:remask:' + r.id;
    const tr = await blobGet(st, tk);
    const td = (tr.ok && tr.data && typeof tr.data === 'object') ? tr.data : {};
    const upd = Math.max(Number(r.updated_ts) || 0, Number(r.updated) || 0, Number(r.ts) || 0);
    if (td.done && td.v === REMASK_DONE_V && upd <= Number(td.done) && (!posted || td.pchk === 1)) continue;   // T048(검토 ①): 게시 완료 글은 번호판만 바꾸기 판정(pchk)을 거친 done만 건너뜀 — 그 전 done은 한 번 다시 본다   // 이미 새 판만(또는 상한) — 기록이 바뀌면 다시 본다 · C259: 판 없는 사진 규칙 전에 쓴 done(v 없음)은 한 번 다시 본다
    if (td.det_down && now - Number(td.det_down) < REMASK_PAUSE_MS) continue;   // 검출기 장애 직후 — 6시간 뒤 다시(시도 수는 워커가 되돌려 둠)
    if ((Number(td.fails) || 0) >= REMASK_MAX) continue;   // 기동 실패 상한(기록별) — 기록이 바뀌어도 사람이 [자동 감지 실행]으로 푼다
    const lk = await blobGet(st, 'promomask:lock:' + r.id);
    if (lk.ok && lk.data && Number(lk.data.ts) && now - Number(lk.data.ts) < LOCK_TTL_MS) continue;   // 가리기 작업이 도는 중 — 판이 생기는 중이라 done 표식을 쓰면 안 된다(검증 #1)
    scanned++;
    const old = [], miss = [], pold = []; let seen = 0, readFail = 0;
    for (const p of r.photos.slice(0, REMASK_PHOTOS)) {
      const id = String((p && p.id) || '');
      if (!RE_ATT.test(id)) continue;   // C259: 첨부 id 꼴만(다른 꼴은 판이 생기지 않는다 — 읽지도 세지도 않는다)
      const m = await blobGet(fst, 'maskmeta:' + id);
      if (absent(m)) { miss.push(id); continue; }   // C259: 판 없음(작업 기록 없음·실패·시간 초과) — 판 없는 사진 가리기 대상
      if (!m.ok) { readFail++; continue; }   // 읽기 실패는 '판 없음'이 아니다 — 이번 회차는 판단하지 않는다(done도 안 씀)
      seen++;
      if (m.data.human === true) continue;   // 사람 판은 그대로
      if (!posted && !/platedet2/.test(String(m.data.model || ''))) old.push(id);   // v372: 번호판 전용 경로 2판(platedet2)을 거치지 않은 판은 전부 옛 판(v364 facedet+claude 판·v371 platedet 1판 포함)
      else if (posted && m.data.auto === true && !/platedet2/.test(String(m.data.model || ''))) pold.push(id);   // T048: 게시 완료 글의 자동 옛 판 — 번호판만 바꾸기 1회(아래 PLATE_ONLY_MAX)
    }
    const tries = Number(td.tries) || 0;
    const want = r.photos.slice(0, REMASK_PHOTOS).filter(function (p) { return p && RE_ATT.test(String(p.id || '')); }).length;   // C259: 첨부 id 꼴만 센다(다른 꼴이 섞인 기록이 done을 영영 못 받던 것)
    // C259 판 없는 사진: 시도 상한 MISS_MAX(=사진AI 재시도 상한) · 간격 RETRY_MIN(즉시→10분→30분→2시간, 첫 시도는 기록 저장 뒤 MISS_GRACE_MS — 저장 직후 앱이 거는 자동 감지와 겹치지 않게)
    const mtries = Number(td.mtries) || 0;
    const mwait = mtries ? PJ.RETRY_MIN[Math.min(mtries, PJ.RETRY_MIN.length - 1)] * 60000 : MISS_GRACE_MS;
    const mfrom = mtries ? (Number(td.mts) || 0) : upd;
    if (miss.length && mtries < MISS_MAX && now - mfrom >= mwait) {
      const s = await MK.startForCron(st, { promoId: r.id, ids: miss, missing: true, by: '자동(판 없는 사진 가리기)', capRatio: REMASK_CAP_RATIO });
      if (s.ok) await blobSet(st, tk, Object.assign({}, td, { mts: now, mtries: mtries + 1, mjob: s.job, miss: miss.length }));
      else if (s.code !== 'ALREADY_RUNNING') {
        if (GLOBAL_CODES[s.code] || /^KICKOFF_/.test(String(s.code))) await blobSet(st, REMASK_GLOBAL_KEY, { until: now + REMASK_PAUSE_MS, code: String(s.code), promo: r.id, ts: now });
        else await blobSet(st, tk, Object.assign({}, td, { fails: (Number(td.fails) || 0) + 1, code: String(s.code), ts: now }));
      }
      return { promo: r.id, mode: 'missing', miss: miss.length, old: old.length, seen: seen, ok: !!s.ok, code: s.code || '', job: s.job || '', mtries: s.ok ? mtries + 1 : mtries, capped: capped, mcapped: mcapped, scanned: scanned };
    }
    if (miss.length && mtries >= MISS_MAX) mcapped++;
    // T048(PM 11/29 '전부 추천대로'): 게시 완료 글 옛 판 → 새 번호판 경로가 번호판을 잡은 사진만 바꾼다(워커 plate_only — 못 잡은 사진·사람 판은 그대로 · 바꾸기 전 maskbak 보관). 기록당 1회.
    const ptries = Number(td.ptries) || 0;
    if (pold.length && ptries < PLATE_ONLY_MAX && !readFail && (!miss.length || mtries >= MISS_MAX)) {   // 검토 ②: 판 없는 사진이 먼저 · 그쪽이 시도 상한에 닿았으면 옛 판은 진행
      const s = await MK.startForCron(st, { promoId: r.id, ids: pold, force: true, plateOnly: true, by: '자동(게시 글 옛 판 번호판만)', capRatio: REMASK_CAP_RATIO });
      if (s.ok) await blobSet(st, tk, Object.assign({}, td, { pts: now, ptries: ptries + 1, pjob: s.job, pold: pold.length }));
      else if (s.code !== 'ALREADY_RUNNING') {
        if (GLOBAL_CODES[s.code] || /^KICKOFF_/.test(String(s.code))) await blobSet(st, REMASK_GLOBAL_KEY, { until: now + REMASK_PAUSE_MS, code: String(s.code), promo: r.id, ts: now });
        else await blobSet(st, tk, Object.assign({}, td, { fails: (Number(td.fails) || 0) + 1, code: String(s.code), ts: now }));
      }
      return { promo: r.id, mode: 'plate_only', pold: pold.length, seen: seen, ok: !!s.ok, code: s.code || '', job: s.job || '', ptries: s.ok ? ptries + 1 : ptries, capped: capped, mcapped: mcapped, scanned: scanned };
    }
    if (!old.length || tries >= REMASK_MAX) {
      if (old.length) capped++;
      // done 표식은 사진마다 판이 다 있을 때(또는 상한)만 — 판이 아직 없는 사진은 다음 회차에 다시 본다(검증 #1: 첫 감지 전 회차에 done을 쓰면 폴백 판이 영영 안 걸린다)
      //   C259: 판 없는 사진이 남아 있으면 그 시도 상한에 닿았을 때만 · 읽기 실패가 있던 회차는 쓰지 않는다
      const doneOk = !readFail && (miss.length ? mtries >= MISS_MAX : (seen === want || tries >= REMASK_MAX));
      if (doneOk) await blobSet(st, tk, Object.assign({}, td, { done: now, v: REMASK_DONE_V, old: old.length, miss: miss.length }, posted ? { pchk: 1 } : {}));   // T048: 게시 글은 여기까지 왔으면 번호판만 판정을 거친 것
      continue;
    }
    const s = await MK.startForCron(st, { promoId: r.id, ids: old, force: true, by: '자동(검출기 교체 재감지)', capRatio: REMASK_CAP_RATIO });
    if (s.ok) await blobSet(st, tk, Object.assign({}, td, { ts: now, tries: tries + 1, job: s.job, old: old.length }));
    else if (s.code !== 'ALREADY_RUNNING') {
      if (GLOBAL_CODES[s.code] || /^KICKOFF_/.test(String(s.code))) await blobSet(st, REMASK_GLOBAL_KEY, { until: now + REMASK_PAUSE_MS, code: String(s.code), promo: r.id, ts: now });   // 전역 원인 — ③ 전체 6시간 중단(검증 #6·#12)
      else await blobSet(st, tk, Object.assign({}, td, { fails: (Number(td.fails) || 0) + 1, code: String(s.code), ts: now }));   // 기록 원인(사진 없음 등) — 기록별 상한
    }
    return { promo: r.id, old: old.length, seen: seen, ok: !!s.ok, code: s.code || '', job: s.job || '', tries: s.ok ? tries + 1 : tries, capped: capped, mcapped: mcapped, scanned: scanned };
  }
  return { promo: '', old: 0, capped: capped, mcapped: mcapped, scanned: scanned };
}

exports.handler = async function (event) {
  const now = Date.now();
  let st;
  try { setupBlobContext(event); st = store(DATA); } catch (e) { return { statusCode: 500, body: JSON.stringify({ ok: false, code: 'NO_BLOB_CONTEXT' }) }; }
  await stamp('gw-promo-ai-cron', { state: 'start' });
  const pr = await blobGet(st, 'col:promo');
  if (!pr.ok) return { statusCode: 500, body: JSON.stringify({ ok: false, code: pr.code || 'PROMO_READ_FAILED' }) };
  const doc = (pr.data && typeof pr.data === 'object') ? pr.data : { schema: 1, items: [] };
  if (!Array.isArray(doc.items)) doc.items = [];

  // ① 끝났는데 안 실린 결과 적용 — 바뀐 게 있으면 한 번에 저장
  const ap = await applyDoneJobs(st, doc, now);
  if (ap.applied) {
    doc.updated_at = now;
    const { blobSet } = require('./_lib/blobs');
    const w = await blobSet(st, 'col:promo', doc);
    if (!w.ok) return { statusCode: 500, body: JSON.stringify({ ok: false, code: w.code || 'PROMO_WRITE_FAILED', applied: ap.applied }) };
  }

  // ② 다시 시작할 기록 — 잠금은 기록마다 읽는다(후보만)
  const cand0 = PJ.pickCandidates(doc.items, now, {});
  const locks = {};
  for (const c of cand0) {
    const lk = await blobGet(st, PJ.lockKey(c.rec.id));
    if (lk.ok && lk.data) locks[c.rec.id] = lk.data;
  }
  const cands = PJ.pickCandidates(doc.items, now, locks).slice(0, MAX_KICKS);
  const started = [], failed = [];
  for (const c of cands) {
    const s = await PJ.startJob(st, { promoId: c.rec.id, contractId: c.rec.contract_id || '', by: '자동(서버 재시도 ' + c.why + ')', promoItems: doc.items });
    if (s.ok) started.push({ id: c.rec.id, job: s.job, why: c.why });
    else {
      failed.push({ id: c.rec.id, code: s.code, why: c.why });
      // 기동 자체가 실패하면(사이트 URL·세션 설정·월 상한) 기록에 남겨 카드가 이유를 보이게 — 재시도 간격도 이 ts부터 센다
      try { await PJ.updatePromo(st, c.rec.id, function (r) { PJ.setAiState(r, 'fail', { code: s.code }, now); return {}; }, now); } catch (e) {}
      if (s.code === 'BUDGET_CAP') break;   // 상한이면 더 볼 것 없다
    }
  }
  // ③ v364: 사진 가리기 재감지 — 옛 검출기(Claude 비전 단독) 판이 남은 게시 전 기록을 회차당 1건씩 다시 감지(force=자동 판만, 사람 판 유지). 완료·표시는 maskmeta model에 남는다.
  let remask = null;
  try { remask = await remaskOld(st, doc, now); } catch (e) { remask = { error: (e && e.message) || 'ERR' }; }
  // ④ v389 자동 학습 — 로컬 수집기·카드가 올린 짝(직원 최종본)을 1건씩 학습 워커에 넘긴다(전역 잠금 5분, 실패 10분 뒤 재시도 3회). 모자이크(③)·생성(②)과 독립.
  let learn = null;
  try { learn = await kickLearn(st, now); } catch (e) { learn = { error: (e && e.message) || 'ERR' }; }
  // v411 계약 D4 — 블로그 짝을 기동하지 않은 회차에만 계약 서류 짝을 교대로 1건(10분 크론 신설 금지 규칙, netlify.toml). 잠금·재시도 규칙은 블로그와 같다.
  if (!learn || !learn.started) { try { learn = Object.assign({}, learn || {}, { contract: await kickLearnContract(st, now) }); } catch (e) { learn = Object.assign({}, learn || {}, { contract: { error: (e && e.message) || 'ERR' } }); } }
  // ⑤ 체크 10 품질 고리 1단계(측정만, PM 11/10 '10. ㄱ') — 기록이 바뀌었거나 날·채점 판이 바뀌면 앱 출력(복사 창 모양)·모델 초안을 16항목으로 재서 promoai:quality에 둔다.
  //    생성·복사·게시는 그대로(이 단계는 읽고 새 키 하나만 쓴다). 모듈은 여기서만 늦게 부른다 — 읽기·채점이 실패해도 ①~④ 결과는 그대로.
  let quality = null;
  try { quality = await require('./_lib/promoqual').sweep(st, doc, now); } catch (e) { quality = { error: (e && e.message) || 'ERR' }; }
  // ⑥ 체크 10 품질 고리 3단계(원천, PM 11/13 '원천 3단계 ㄱ') — ⑤가 잰 새 초안 점수가 생기면 그날 한 번(첫 학습은 바로) 품질 학습 워커를 기동한다.
  //    본보기 대비 모자란 항목 → 모델이 쓴 품질 규칙(promoai:qlearn) → 다음 생성. 골격(④ 편집 간극 학습)과 키·워커가 따로이고 골격 키는 읽기만 한다.
  //    모듈은 여기서만 늦게 부른다 — 실패해도 ①~⑤ 결과는 그대로.
  let qlearn = null;
  try { qlearn = await require('./_lib/promoqlearn').kick(st, now); } catch (e) { qlearn = { error: (e && e.message) || 'ERR' }; }
  const out = { ok: true, at: new Date(now).toISOString(), applied: ap.applied, scanned: ap.scanned, candidates: cand0.length, started: started, failed: failed, remask: remask, learn: learn, quality: quality };
  out.qlearn = qlearn;   // ⑥ 결과도 같은 로그 줄에(①~⑤ 칸은 그대로)
  console.log('[사진AI 크론] ' + JSON.stringify(out));
  return { statusCode: 200, body: JSON.stringify(out) };
};

const LEARN_SCAN = 40;
async function kickLearn(st, now) {
  const { blobSet } = require('./_lib/blobs');
  const PL = require('./_lib/promolearn');
  const lk = await blobGet(st, PL.LOCK_KEY);
  if (lk.ok && lk.data && Number(lk.data.ts) && now - Number(lk.data.ts) < PL.LOCK_TTL_MS) return { skipped: 'running', pair: String(lk.data.pair || '') };
  const l = await blobList(st, PL.PAIR_PREFIX);
  if (!l.ok) return { error: l.code || 'LIST_FAILED' };
  const keys = (l.keys || []).filter(function (k) { return k.indexOf(PL.PAIR_PREFIX) === 0; }).sort().slice(-LEARN_SCAN);
  const pairs = [];
  for (const k of keys) { const r = await blobGet(st, k); if (r.ok && r.data && typeof r.data === 'object') pairs.push(r.data); }
  const cand = PL.pickPending(pairs, now);
  if (!cand.length) return { pending: 0, scanned: pairs.length };
  const p = cand[0];
  p.status = 'running'; p.tries = (Number(p.tries) || 0) + 1; p.ts = now;
  await blobSet(st, PL.pairKey(p.id), p);
  const k = await PL.kickLearnWorker(p.id);
  if (!k.ok) { p.status = 'fail'; p.code = String(k.code || 'KICKOFF_FAILED'); await blobSet(st, PL.pairKey(p.id), p); }
  return { pending: cand.length, scanned: pairs.length, started: k.ok ? p.id : '', code: k.ok ? '' : String(k.code || '') };
}
exports.kickLearn = kickLearn;
// v411 계약 서류 짝 기동 — learn:contract:in:* 중 pending(허용 사전 있는 양식만 pending이 된다)·죽은 running·재시도 fail 1건 → gw-learn-background
async function kickLearnContract(st, now) {
  const { blobSet } = require('./_lib/blobs');
  const LN = require('./_lib/learn'); const T = LN.TYPES.contract;
  const lk = await blobGet(st, T.lock_key);
  if (lk.ok && lk.data && Number(lk.data.ts) && now - Number(lk.data.ts) < LN.LOCK_TTL_MS) return { skipped: 'running', pair: String(lk.data.pair || '') };
  const l = await blobList(st, T.pair_prefix);
  if (!l.ok) return { error: l.code || 'LIST_FAILED' };
  const keys = (l.keys || []).filter(function (k) { return k.indexOf(T.pair_prefix) === 0; }).sort().slice(-LEARN_SCAN);
  const pairs = [];
  for (const k of keys) { const r = await blobGet(st, k); if (r.ok && r.data && typeof r.data === 'object') pairs.push(r.data); }
  // v412 일몰 훑기 — 하루 1회(learn:contract:sunset {day}). 짝 기동과 독립.
  let sunset = null; try { sunset = await sunsetSweep(st, now, pairs); } catch (e) { sunset = { error: (e && e.message) || 'ERR' }; }
  const cand = LN.pickPending(pairs, now, T.pair_re, 'cid');
  if (!cand.length) return { pending: 0, scanned: pairs.length, sunset: sunset };
  const p = cand[0];
  p.status = 'running'; p.tries = (Number(p.tries) || 0) + 1; p.ts = now;
  await blobSet(st, LN.pairKey('contract', p.id), p);
  const k = await LN.kickWorker('gw-learn-background', { pair_id: p.id });
  if (!k.ok) { p.status = 'fail'; p.code = String(k.code || 'KICKOFF_FAILED'); await blobSet(st, LN.pairKey('contract', p.id), p); }
  return { pending: cand.length, scanned: pairs.length, started: k.ok ? p.id : '', code: k.ok ? '' : String(k.code || ''), sunset: sunset };
}
exports.kickLearnContract = kickLearnContract;
// v412 일몰(설계 §5 "4주 뒤 양식별 간극이 기준선(첫 10건) 대비 줄지 않으면 그 양식 lessons.off 자동 + 카드") — 양식은 훑은 짝의 tpl에서, 판정은 learn.sunsetCheck(순수), 하루 1회.
// off가 되면 모델 호출·생성 주입만 멈추고 짝·간극은 계속 쌓인다. 되돌리기(켜기=기준선 재시작)는 권한관리 카드의 learn_tpl_set. 규칙은 지우지 않는다.
const SUNSET_STAMP = 'learn:contract:sunset';
async function sunsetSweep(st, now, pairs) {
  const { blobSet } = require('./_lib/blobs');
  const LN = require('./_lib/learn'); const T = LN.TYPES.contract;
  const day = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  const sr = await blobGet(st, SUNSET_STAMP);
  if (sr.ok && sr.data && sr.data.day === day) return { skipped: 'done_today' };
  const tpls = {}; (pairs || []).forEach(function (p) { if (p && typeof p.tpl === 'string' && p.tpl) tpls[p.tpl] = 1; });
  const off = [], checked = [];
  for (const t of Object.keys(tpls)) {
    const lk = T.lessons_key(t); const lr = await blobGet(st, lk); const L = LN.normLessons(lr.ok ? lr.data : null);
    const c = LN.sunsetCheck(L, now); checked.push({ tpl: t, why: c.why });
    if (!c.due) continue;
    L.off = true; L.sunset = { ts: now, by: 'auto', base_avg: c.base_avg, recent_avg: c.recent_avg, n_base: c.n_base, n_recent: c.n_recent }; L.updated_at = now;
    const w = await blobSet(st, lk, L); if (w.ok) off.push(t);
  }
  await blobSet(st, SUNSET_STAMP, { day: day, ts: now, off: off, checked: checked.length });
  return { day: day, checked: checked, off: off };
}
exports.sunsetSweep = sunsetSweep;
