// 블로그 품질 고리 2단계(생성 개선) 게이트 — 체크 10 · PM 11/10 18:26 '2단계 ㄱ'(기존 글은 그대로). 근거 work/09_조사_문서/10_블로그완성도_자료_20261110/03_학습설계안 §5 A~E.
//   E(C061) 실패 경로: 잔액 부족 판정·시도 횟수 미소진·한 시간에 한 건 재시도 · 옛 기록(이미 게시된 BAD_REQUEST)은 다시 해석 안 함 · 앱: 사진AI 초안 없는 예비 글 승인·완성본 막기
//   (B·C·D·A는 아래 절 — 프롬프트 개정·계절 규칙·사진 판독표·현장 사실 자동 채움)
// 실행: node tools/promogen_check.mjs
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import fs from 'fs';
const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FN = join(ROOT, 'netlify', 'functions');
process.env.GW_SESSION_SECRET = 'promogen-check-secret';
const mem = {};
const blobsMock = {
  setupBlobContext() {}, store(n) { mem[n] = mem[n] || {}; return n; },
  async blobGet(st, k) { const s = mem[st] || {}; return (k in s) ? { ok: true, data: JSON.parse(JSON.stringify(s[k])) } : { ok: false, code: 'NOT_FOUND' }; },
  async blobSet(st, k, v) { mem[st] = mem[st] || {}; if (v === null) delete mem[st][k]; else mem[st][k] = JSON.parse(JSON.stringify(v)); return { ok: true }; },
  async blobList(st, pre) { return { ok: true, keys: Object.keys(mem[st] || {}).filter((k) => !pre || k.indexOf(pre) === 0) }; },
};
{ const rp = require.resolve(join(FN, '_lib/blobs.js')); require.cache[rp] = { id: rp, filename: rp, loaded: true, exports: blobsMock }; }
const PJ = require(join(FN, '_lib/promoai_job.js'));
const idx = fs.readFileSync(join(ROOT, 'index.html'), 'utf8');
let fails = 0, pass = 0;
const T = (name, ok, detail) => { if (ok) pass++; else fails++; console.log((ok ? '  ✓ ' : '  ✗ ') + name + (ok || !detail ? '' : ' — ' + String(detail).slice(0, 400))); };
const MIN = 60000, NOW = Date.UTC(2026, 10, 10, 10, 0, 0);
const CREDIT_MSG = 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.';

// ---- E(C061) 서버: 잔액 부족 판정·횟수·재시도 ----
{
  T('E 판정: BAD_REQUEST + 잔액 문구 → CREDIT_LOW · 다른 400 문구·다른 코드는 그대로', PJ.failCode('BAD_REQUEST', CREDIT_MSG) === 'CREDIT_LOW' && PJ.failCode('BAD_REQUEST', 'messages: too many images') === 'BAD_REQUEST' && PJ.failCode('NETWORK', CREDIT_MSG) === 'NETWORK');
  const r = { id: 'e1' };
  PJ.setAiState(r, 'running', { job: 'pa_1' }, NOW); PJ.setAiState(r, 'fail', { code: 'BAD_REQUEST', detail: CREDIT_MSG, job: 'pa_1' }, NOW + 1);
  PJ.setAiState(r, 'running', { job: 'pa_2' }, NOW + 2); PJ.setAiState(r, 'fail', { code: 'BAD_REQUEST', detail: CREDIT_MSG, job: 'pa_2' }, NOW + 3);
  T('E 잔액 부족 두 번 → code CREDIT_LOW · 시도 횟수 0(running 때 올린 1을 되돌림)', r.ai_st.code === 'CREDIT_LOW' && r.ai_st.tries === 0, JSON.stringify(r.ai_st));
  PJ.setAiState(r, 'running', { job: 'pa_3' }, NOW + 4); PJ.setAiState(r, 'fail', { code: 'NETWORK', detail: 'fetch failed', job: 'pa_3' }, NOW + 5);
  T('E 다른 실패는 종전대로 횟수 1', r.ai_st.code === 'NETWORK' && r.ai_st.tries === 1, JSON.stringify(r.ai_st));
  const P = (id, ts, st) => ({ id, ts, status: 'review', photos: [{ id: 'att_0123456789abcdef' }], ai_st: st });
  const old = { st: 'fail', code: 'CREDIT_LOW', tries: 0 };
  let c = PJ.pickCandidates([P('a', 200, Object.assign({}, old, { ts: NOW - 70 * MIN })), P('b', 100, Object.assign({}, old, { ts: NOW - 80 * MIN })), P('n', 300, { st: 'fail', code: 'NETWORK', tries: 1, ts: NOW - 15 * MIN })], NOW, {});
  T('E 잔액 부족 두 건(마지막 실패 70분 전) → 가장 오래된 기록 한 건만(credit_retry) · 다른 실패(NETWORK 1회·15분 전)는 종전대로', c.length === 2 && c.filter((x) => x.why === 'credit_retry').length === 1 && c.some((x) => x.rec.id === 'b' && x.why === 'credit_retry') && c.some((x) => x.rec.id === 'n' && x.why === 'retry_1'), JSON.stringify(c.map((x) => [x.rec.id, x.why])));
  c = PJ.pickCandidates([P('a', 200, Object.assign({}, old, { ts: NOW - 30 * MIN })), P('b', 100, Object.assign({}, old, { ts: NOW - 80 * MIN }))], NOW, {});
  T('E 마지막 잔액 부족이 30분 전이면 아무것도 안 함(한 시간 간격)', c.length === 0, JSON.stringify(c.map((x) => [x.rec.id, x.why])));
  c = PJ.pickCandidates([P('a', 200, Object.assign({}, old, { ts: NOW - 90 * MIN })), P('r', 300, { st: 'running', ts: NOW - 5 * MIN, tries: 1 })], NOW, {});
  T('E 도는 생성이 있으면(5분 전 running) 잔액 부족 재시도는 기다림', c.length === 0, JSON.stringify(c.map((x) => [x.rec.id, x.why])));
  const posted = { id: 'p', ts: 50, status: 'posted', tags: ['포항'], photos: [{ id: 'att_0123456789abcdef' }], ai_st: { st: 'fail', code: 'BAD_REQUEST', detail: CREDIT_MSG, tries: 4, ts: NOW - 10 * 24 * 60 * MIN } };
  const postedNoTag = Object.assign({}, posted, { id: 'q', tags: [] });
  c = PJ.pickCandidates([posted, postedNoTag], NOW, {});
  T('E 옛 기록(이미 게시·code BAD_REQUEST·4회)은 다시 해석하지 않음 — 후보 0(기존 글 그대로)', c.length === 0, JSON.stringify(c.map((x) => [x.rec.id, x.why])));
}

// ---- E(C061) 앱: 예비 글 승인·완성본 막기(정적 + 함수 실행) ----
{
  const grab = (re) => (idx.match(re) || [''])[0];
  // v610: paFailShort가 여러 줄이 됨 — 괄호 짝으로 떼어 낸다(보안 검사 안내 함수·표도 같이)
  const fnSrc = (name) => { const i = idx.indexOf('function ' + name + '('); if (i < 0) return ''; let d = 0, st = false; for (let j = i; j < idx.length; j++) { const ch = idx[j]; if (ch === '{') { d++; st = true; } else if (ch === '}') { d--; if (st && d === 0) return idx.slice(i, j + 1) + '\n'; } } return ''; };
  const src = grab(/var PA_LEAK_LABEL=\{[^\n]*\n/) + grab(/var PA_LEAK_EDITABLE=\{[^\n]*\n/) + grab(/var PA_LEAK_KIND_TEXT=\{[^\n]*\n/)
    + ['paFailShort', 'paLeakKindText', 'paLeakJ', 'paLeakOf', 'paLeakFix', 'paLeakGuide', 'promoNoAiDraft', 'promoNoAiText', 'paFailText'].map(fnSrc).join('');
  const F = new Function(src + '\nreturn { paFailShort: paFailShort, promoNoAiDraft: promoNoAiDraft, promoNoAiText: promoNoAiText, paLeakGuide: paLeakGuide, paFailText: paFailText, PA_LEAK_LABEL: PA_LEAK_LABEL };')();
  // ---- v610(10-C392) 화면 한글: 잘림·보안 검사 — 영문 코드가 화면에 나오지 않고, 칸 이름·단추 이름이 실제 화면 것 ----
  {
    const hasEng = (t) => /\b(LEAK_BLOCKED|TRUNCATED)\b/.test(t);
    const pg = { photos: [{ id: 'x' }] };
    const sNew = { st: 'fail', code: 'LEAK_BLOCKED', tries: 1, detail: '금액 문자열이 시설·대상에 있어 생성을 중단했습니다', leak: { kind: '금액', fields: ['facility'] } };
    const sOld = { st: 'fail', code: 'LEAK_BLOCKED', tries: 4, detail: '금액 문자열이 전송 대상에 있어 생성을 중단했습니다' };
    const sTr = { st: 'fail', code: 'TRUNCATED', tries: 1, detail: '응답이 길이 제한에서 잘렸습니다.' };
    const gNew = F.promoNoAiText(Object.assign({ ai_st: sNew }, pg)), gOld = F.promoNoAiText(Object.assign({ ai_st: sOld }, pg)), gTr = F.promoNoAiText(Object.assign({ ai_st: sTr }, pg));
    const short = [F.paFailShort('LEAK_BLOCKED', sNew), F.paFailShort('LEAK_BLOCKED', sOld), F.paFailShort('TRUNCATED', sTr), F.paFailShort('LEAK_BLOCKED')];
    const mix = F.paLeakGuide({ leak: { kind: '금액', fields: ['facility', 'note', 'contract'] } });
    const con = F.paLeakGuide({ leak: { kind: '금액', fields: ['contract'] } });
    const pr = F.paLeakGuide({ leak: { kind: '금액', fields: ['prompt'] } });
    const ft = F.paFailText('LEAK_BLOCKED', '금액 문자열이 시설·대상에 있어 생성을 중단했습니다', { kind: '금액', fields: ['facility'] });
    const all = [gNew, gOld, gTr, mix, con, pr, ft].concat(short);
    T('v610 화면 한글: 잘림·보안 검사 문구에 영문 코드 없음(새 기록·옛 기록·카드 짧은 말·검수 창·사진으로 다시 쓰기 결과)', all.every((t) => !hasEng(t) && /[가-힣]/.test(t)), JSON.stringify(all).slice(0, 400));
    // v611(10-C396): 고칠 칸만 걸렸으면 새 등록 대신 이 창에서 고쳐 저장 → [사진으로 다시 쓰기](칸 이름·단추 이름은 실제 화면 것)
    T('v611 고칠 칸만 걸린 기록 안내 한 문장: \'시설·대상\' 칸 · 계약 금액 · 이 창의 \'기록 칸 고치기\' · [칸 저장] 뒤 [사진으로 다시 쓰기] · 새 등록·[기록 삭제] 말 없음 · 승인·게시 안 함 · 재시도 기다리라는 말 없음 · 화면에 그 이름·단추가 있음',
      /'시설·대상' 칸에 관련 계약의 계약 금액이 들어 있어/.test(gNew) && /이 창의 '기록 칸 고치기'에서 '시설·대상' 칸의 계약 금액을 빼고 \[칸 저장\]을 누른 뒤 \[사진으로 다시 쓰기\]를 눌러 주세요/.test(gNew)
      && !/\[\+ 현장 기록\]|\[기록 삭제\]|고칠 수 없/.test(gNew) && /승인·게시하지 않습니다/.test(gNew) && !/서버 재시도를 기다리/.test(gNew) && ft === F.paLeakGuide({ leak: { kind: '금액', fields: ['facility'] } })
      && /id="promoDetEditSave"[^>]*>칸 저장</.test(idx) && /\(ed\? "기록 칸 고치기" : "기록 칸"\)/.test(idx), gNew + ' | ' + ft);
    const gMemo = F.paLeakGuide({ leak: { kind: '금액', fields: ['note'] } }), gRej = F.paLeakGuide({ leak: { kind: '금액', fields: ['facility', 'reject_note'] } }), gRej1 = F.paLeakGuide({ leak: { kind: '금액', fields: ['reject_note'] } });
    T('v611 현장 메모·반려 사유 따로: 현장 메모만 = 이 창에서 고침 · 시설 + 반려 사유 = 시설은 이 창 + "\'반려 사유\'에도 걸려 관리자 확인" · 반려 사유만 = 관리자(고칠 칸 아님)',
      /'현장 메모' 칸에 관련 계약의 계약 금액이.*이 창의 '기록 칸 고치기'에서 '현장 메모' 칸의/.test(gMemo) && /이 창의 '기록 칸 고치기'에서 '시설·대상' 칸의.*\('반려 사유'에도 걸려 관리자 확인이 필요합니다\.\)/.test(gRej)
      && /'반려 사유'에 계약 금액이 들어 있어.*관리자에게 알려 주세요/.test(gRej1) && !/기록 칸 고치기/.test(gRej1), [gMemo, gRej, gRej1].join(' | '));
    T('v610 옛 기록(leak 없음): 분류명만 꺼내 "계약 금액" · [사진으로 다시 쓰기]로 칸 확인 안내 · 카드 짧은 말 한글',
      /계약 금액이 섞여 보안 검사가/.test(gOld) && /\[사진으로 다시 쓰기\]를 누르면 걸린 칸을/.test(gOld) && short[1] === '보안 검사에 걸림(계약 정보가 입력에 섞임)' && short[0] === "보안 검사에 걸림 — '시설·대상'에 계약 금액", JSON.stringify([gOld, short]));
    T('v610 잘림 한글: "글이 길어 길이 상한에서 잘림"', short[2] === '글이 길어 길이 상한에서 잘림' && /글이 길어 길이 상한에서 잘림/.test(gTr), short[2]);
    T('v610 섞인 자리: 고칠 칸 + 관련 계약 \'선택 안 함\' + 고칠 수 없는 자리는 관리자 · 계약만 = 선택 안 함으로 새 등록 · 조립 문구만 = 관리자(지어낸 칸 없음) · 조사(을/를·이/가)',
      /'시설·대상'·'현장 메모' 칸에 관련 계약의 계약 금액이 들어 있어/.test(mix) && /\[관련 계약\]은 저장된 기록에서 고칠 수 없으니, \[\+ 현장 기록\]으로/.test(mix) && /계약 금액을 빼고 \[관련 계약\]은 '선택 안 함'으로 두어/.test(mix) && /\[기록 삭제\]/.test(mix)   // v611: [관련 계약]이 걸리면 종전 안내(새 등록) 그대로 · 현장 메모는 고칠 칸
      && /사진을 다시 올리고 \[관련 계약\]을 '선택 안 함'으로 두어 새로 등록/.test(con) && /\[기록 삭제\]/.test(con) && /'자동으로 붙는 안내문'에 계약 금액이 들어 있어.*관리자에게 알려 주세요/.test(pr) && !/칸에서/.test(pr), [mix, con, pr].join(' | '));
    T('v610 화면 칸 이름이 실제 입력 칸 라벨과 같음(지역 (동 단위)·시설·대상·문제·상황·수치 (선택)) · 단추 이름이 실제 단추(+ 현장 기록·저장 → 초안 생성·사진으로 다시 쓰기·관련 계약 선택 안 함)',
      /<span class="fld-label">지역 \(동 단위\)<\/span>/.test(idx) && /<span class="fld-label">시설·대상<\/span>/.test(idx) && /<span class="fld-label">문제·상황<\/span>/.test(idx) && /<span class="fld-label">수치 \(선택\)<\/span>/.test(idx)
      && F.PA_LEAK_LABEL.region === '지역' && F.PA_LEAK_LABEL.facility === '시설·대상' && F.PA_LEAK_LABEL.problem === '문제·상황' && F.PA_LEAK_LABEL.metric === '수치'
      && /id="promoNewBtn">\+ 현장 기록</.test(idx) && /id="promoSave">저장 → 초안 생성</.test(idx) && /✍ 사진으로 다시 쓰기/.test(idx) && /<span class="fld-label">관련 계약 \(선택\)<\/span>\s*<select id="promoContract"><option value="">선택 안 함<\/option>/.test(idx), '');
    // v611(10-C396): 종전 "고치는 화면 없음" → 새 사실: 기록 창에 지역·시설·문제·수치·현장 메모 칸(등록 창과 같은 칸 이름) · 승인·반려·재검수 요청의 화면 반영(promoDetApplyEdits)은 여전히 제목·본문만(칸은 [칸 저장]으로만)
    T('v611 저장 뒤 고치는 화면 있음: 기록 창 칸 5개(지역 (동 단위)·시설·대상·문제·상황·수치 (선택)·현장 메모 — 등록 창과 같은 이름) · 칸 표 PROMO_DET_FIELDS · promoDetApplyEdits는 제목·본문만 · 칸을 쓰는 곳은 promoFieldsApply 한 곳',
      /<details id="promoDetEdit"[\s\S]*?<span class="fld-label">지역 \(동 단위\)<\/span>\s*<input type="text" id="promoDetRegion"[\s\S]*?<span class="fld-label">시설·대상<\/span>\s*<input type="text" id="promoDetFacility"[\s\S]*?<span class="fld-label">문제·상황<\/span>\s*<input type="text" id="promoDetProblem"[\s\S]*?<span class="fld-label">수치 \(선택\)<\/span>\s*<input type="text" id="promoDetMetric"[\s\S]*?<span class="fld-label">현장 메모<\/span>\s*<textarea id="promoDetMemo"[\s\S]*?<\/details>/.test(idx)
      && /var PROMO_DET_FIELDS=\[\["region","promoDetRegion"\],\["facility","promoDetFacility"\],\["problem","promoDetProblem"\],\["metric","promoDetMetric"\],\["memo","promoDetMemo"\]\];/.test(idx)
      && /function promoDetApplyEdits\(p\)\{[\s\S]*?p\.title=nt;\s*p\.body=document\.getElementById\("promoDetBody"\)\.value;\s*paClear\(p\.id\);[^\n]*\n  \}/.test(idx)
      && !/\.(facility|problem|metric)\s*=[^=]|\bp\.(region|memo)\s*=[^=]/.test(idx), '');
    // 검토 1·3·4(12/16)
    const card = new Function(src + ['pad', 'esc', 'promoAiLine'].map(fnSrc).join('') + '\nreturn promoAiLine;')();
    const cNew = card(Object.assign({ ai_st: Object.assign({}, sNew, { ts: Date.now() }) }, pg)), cOld4 = card(Object.assign({ ai_st: Object.assign({}, sOld, { ts: Date.now() }) }, pg));
    const sNo = { st: 'fail', code: 'LEAK_BLOCKED', tries: 1, ts: Date.now(), detail: '검사 불능 문자열이 자동으로 붙는 안내문에 있어 생성을 중단했습니다', leak: { kind: '검사 불능', fields: ['prompt'] } };
    const cNo = card(Object.assign({ ai_st: sNo }, pg)), gNo = F.paLeakGuide(sNo), shNo = F.paFailShort('LEAK_BLOCKED', sNo), gNoOld = F.paLeakGuide({ detail: '검사 불능 문자열이 전송 대상에 있어 생성을 중단했습니다' });
    const cNet = card(Object.assign({ ai_st: { st: 'fail', code: 'NETWORK', tries: 1, ts: Date.now() } }, pg));
    T('검토 1 카드: 보안 검사 실패에는 "서버가 잠시 뒤 다시 시도"·"[사진으로 다시 쓰기]" 없음 → "카드를 열면 고칠 칸이 나옵니다"(4회째도) · 횟수 표시 그대로 · 다른 실패는 종전 문구',
      /자동 생성 실패 1회\(보안 검사에 걸림 — &#39;시설·대상&#39;에 계약 금액/.test(cNew) && /카드를 열면 고칠 칸이 나옵니다/.test(cNew) && !/잠시 뒤 다시 시도|사진으로 다시 쓰기|재시도 끝/.test(cNew + cOld4)
      && /자동 생성 실패 4회/.test(cOld4) && /카드를 열면 고칠 칸이 나옵니다/.test(cOld4) && /서버가 잠시 뒤 다시 시도/.test(cNet), [cNew, cOld4].join(' | '));
    T('검토 4 검사 불능: "보안 검사가 돌지 못해 생성을 멈췄습니다. 관리자에게 알려 주세요." · 카드 짧은 글 "보안 검사가 돌지 못함(관리자 확인 필요)" · 계약 정보가 들어 있다는 말 없음(옛 기록 detail도)',
      gNo === '보안 검사가 돌지 못해 생성을 멈췄습니다. 관리자에게 알려 주세요.' && gNoOld === gNo && shNo === '보안 검사가 돌지 못함(관리자 확인 필요)' && /관리자에게 알려 주세요/.test(cNo) && !/들어 있어|섞여|고칠 칸/.test(gNo + shNo + cNo), [gNo, shNo, cNo].join(' | '));
    const combos = [['facility', 'shot_at'], ['facility', 'contract', 'photo_names'], ['contract', 'history'], ['region', 'problem', 'prompt'], ['note', 'contract']];
    const lost = combos.filter((fs) => { const t = F.paLeakGuide({ leak: { kind: '금액', fields: fs } }); return !fs.every((k) => t.indexOf("'" + F.PA_LEAK_LABEL[k] + "'") >= 0 || (k === 'contract' && /\[관련 계약\]/.test(t))); });
    T('검토 3 섞인 자리: 고칠 칸 + 다른 자리 조합 5가지에서 걸린 자리를 하나도 빠뜨리지 않음', lost.length === 0, JSON.stringify(lost));
    const PJl = require(join(FN, '_lib/promoai_job.js'));
    T('v610 칸 열쇠·이름: 앱 PA_LEAK_LABEL = 서버 LEAK_LABEL(열쇠·이름 모두)', JSON.stringify(F.PA_LEAK_LABEL) === JSON.stringify(PJl.LEAK_LABEL), JSON.stringify([F.PA_LEAK_LABEL, PJl.LEAK_LABEL]));
    // v611(운영책임자 12/16 "발주처 이름 들어가도 블로그글은 생성되게"): 종류 '발주처'로 막혔던 기록(leak 있는 것·옛 것) = 칸 고치라는 말 없이 [사진으로 다시 쓰기] · 카드 짧은 글·카드 줄 같은 뜻 · 다른 종류(금액)는 종전 안내
    const run611c = (H) => {
      const fs2 = (name) => { const i = H.indexOf('function ' + name + '('); if (i < 0) return ''; let d = 0, st = false; for (let j = i; j < H.length; j++) { const ch = H[j]; if (ch === '{') { d++; st = true; } else if (ch === '}') { d--; if (st && d === 0) return H.slice(i, j + 1) + '\n'; } } return ''; };
      const s2 = (H.match(/var PA_LEAK_LABEL=\{[^\n]*\n/) || [''])[0] + (H.match(/var PA_LEAK_EDITABLE=\{[^\n]*\n/) || [''])[0] + (H.match(/var PA_LEAK_KIND_TEXT=\{[^\n]*\n/) || [''])[0]
        + ['paFailShort', 'paLeakKindText', 'paLeakJ', 'paLeakOf', 'paLeakFix', 'paLeakGuide', 'promoNoAiDraft', 'promoNoAiText', 'pad', 'esc', 'promoAiLine'].map(fs2).join('');
      let G; try { G = new Function(s2 + '\nreturn { g: paLeakGuide, sh: paFailShort, nt: promoNoAiText, card: promoAiLine };')(); } catch (e) { return 'ERR ' + e.message; }
      const sN = { st: 'fail', code: 'LEAK_BLOCKED', tries: 4, ts: Date.now(), detail: '발주처 문자열이 시설·대상에 있어 생성을 중단했습니다', leak: { kind: '발주처', fields: ['facility', 'contract'] } };
      const sO = { st: 'fail', code: 'LEAK_BLOCKED', tries: 4, ts: Date.now(), detail: '발주처 문자열이 전송 대상에 있어 생성을 중단했습니다' };
      const sA = { st: 'fail', code: 'LEAK_BLOCKED', tries: 1, ts: Date.now(), leak: { kind: '금액', fields: ['facility'] } };
      const want = '이제 발주처 이름으로는 생성을 막지 않습니다. [사진으로 다시 쓰기]를 눌러 주세요.';
      const cN = G.card({ photos: [{ id: 'x' }], ai_st: sN }), cA = G.card({ photos: [{ id: 'x' }], ai_st: sA });
      return [G.g(sN) === want, G.g(sO) === want, G.sh('LEAK_BLOCKED', sN) === '발주처 이름으로 막혔던 기록 — 이제 막지 않음', G.sh('LEAK_BLOCKED', sO) === G.sh('LEAK_BLOCKED', sN),
        /이제 발주처 이름으로는 생성을 막지 않습니다/.test(G.nt({ photos: [{ id: 'x' }], ai_st: sO })), /카드를 열어 \[사진으로 다시 쓰기\]/.test(cN) && !/고칠 칸/.test(cN),
        /기록 칸 고치기/.test(G.g(sA)) && /카드를 열면 고칠 칸이 나옵니다/.test(cA), !/칸|새로 등록|\[\+ 현장 기록\]/.test(G.g(sN)),
        // 검토 5: memo 칸 없는 기록(v611 전)의 'note' = 반려 사유 · memo 칸 있는 기록의 'note' = 현장 메모
        (function () { const sv = { st: 'fail', code: 'LEAK_BLOCKED', tries: 4, ts: 1, leak: { kind: '금액', fields: ['note'] } }; const t0 = G.nt({ photos: [{ id: 'x' }], note: '사유', ai_st: sv }), t1 = G.nt({ photos: [{ id: 'x' }], memo: 'm', ai_st: sv }), c0 = G.card({ photos: [{ id: 'x' }], note: '사유', ai_st: sv });
          return /'반려 사유'에 계약 금액이/.test(t0) && !/현장 메모/.test(t0) && /'현장 메모' 칸에/.test(t1) && /반려 사유/.test(c0) && !/현장 메모/.test(c0); })()].join();
    };
    const r611c = run611c(idx), ok611c = 'true,true,true,true,true,true,true,true,true';
    const mutc = [['if(lk.kind==="발주처") return "이제 발주처', 'if(false) return "이제 발주처'], ['if(lk.kind==="발주처") return "발주처 이름으로 막혔던', 'if(false) return "발주처 이름으로 막혔던'], [': paLeakOf(s).kind==="발주처"? \'카드를 열어', ': false? \'카드를 열어'], ['var s=paLeakFix((p&&p.ai_st)||{}, p);', 'var s=(p&&p.ai_st)||{};']]
      .map((m) => { const i = idx.indexOf(m[0]); return i < 0 ? 'NOPLACE' : run611c(idx.slice(0, i) + m[1] + idx.slice(i + m[0].length)); });
    T('v611 발주처로 막혔던 기록 안내 · 검토 5 v610 "note"(반려 사유) 바로 읽기: 새 기록(leak)·옛 기록(detail) 모두 "이제 발주처 이름으로는 생성을 막지 않습니다. [사진으로 다시 쓰기]…" · 칸 고치라는 말·새 등록 없음 · 카드 짧은 글·카드 줄 같은 뜻 · 금액은 종전(이 창에서 고침) · memo 없는 기록의 note = 반려 사유 · 결함 사본 4 = ✗',
      r611c === ok611c && mutc.every((x) => x !== ok611c && x !== 'NOPLACE'), JSON.stringify([r611c, mutc]));
    T('v611 화면 문구 사실대로: "금액·발주처는 전송되지 않습니다" 0곳 · 관련 계약 안내 두 곳 "계약 금액은 전송되지 않습니다(직접 적은 칸의 발주처 이름은 막지 않습니다)"',
      idx.indexOf('금액·발주처는 전송되지 않습니다') < 0 && idx.split('계약 금액은 전송되지 않습니다(직접 적은 칸의 발주처 이름은 막지 않습니다)').length === 3, '');
  }
  // ---- v611(10-C396) 기록 칸 고치기 — 실제 함수(권한·상태 잠금 · 칸 싣기 · regionSrc · 저장 전 [사진으로 다시 쓰기] 막기 · 화면 잠금) + 등록 메모 저장 · 결함 사본 ----
  {
    const run611 = (H) => {
      const fs1 = (name) => { const i = H.indexOf('function ' + name + '('); if (i < 0) return ''; let d = 0, st = false; for (let j = i; j < H.length; j++) { const ch = H[j]; if (ch === '{') { d++; st = true; } else if (ch === '}') { d--; if (st && d === 0) return H.slice(i, j + 1) + '\n'; } } return ''; };
      const g1 = (re) => (H.match(re) || [''])[0];
      const R = {};
      const els = {}; const el = (id) => (els[id] = els[id] || { id: id, value: '', readOnly: false, open: false, textContent: '', style: { display: '' } });
      const S = { can: true, det: null, items: [], stat: [], kicks: [], stamps: 0, wait: {} };
      let lib = null;
      try {
        lib = new Function('S', 'document', g1(/var PROMO_DET_FIELDS=[^\n]*\n/) + g1(/var PA_LEAK_EDITABLE=\{[^\n]*\n/)
          + 'var PA_MAX_PHOTOS=30, paJob={ polling:false };\n'
          + 'function canDo(){ return S.can; } function promoStamp(p){ S.stamps++; p.updated_ts=S.stamps; } function promoFind(id){ return S.items.filter(function(x){ return x.id===id; })[0]||null; }\n'
          + 'function renderPromo(){ S.renders = (S.renders || 0) + 1; } function promoDetMetaSet(){} function paStat(m, e){ S.stat.push([m, !!e]); } function paKick(id){ S.kicks.push(id); } function confirm(){ return true; } function paLeakOf(s){ return { kind: "", fields: ((s||{}).leak||{}).fields||[] }; } function paLeakFix(s){ return s; }\n'
          + ['promoDetEditable', 'promoDetFieldsFill', 'promoDetFieldsRead', 'promoFieldsOf', 'promoFieldsBaseOf', 'promoFieldsDirty', 'promoFieldsApply', 'promoFieldsHold', 'promoFieldsDenied', 'paGenerate'].map(fs1).join('')
          + '\nreturn { setDet: function(id){ promoDetId=id; }, wait: function(){ return promoFieldWait; }, old: function(){ return promoFieldOld; }, ed: promoDetEditable, fill: promoDetFieldsFill, dirty: promoFieldsDirty, apply: promoFieldsApply, hold: promoFieldsHold, denied: promoFieldsDenied, gen: paGenerate };'
          .replace(/^/, 'var promoDetId=null, promoFieldWait=S.wait, promoFieldBase={ id:null, v:{} }, promoFieldOld={};\n'))(S, { getElementById: el });
      } catch (e) { R.err = e.message; return R; }
      // 권한·상태: 수행 ∧ 검수 대기·반려만
      const mk = (st) => ({ id: 'r_' + st, status: st, region: '포항 가동', regionSrc: 'gps', gps: { lat: 1, lon: 1 }, facility: '상가 하수구', problem: '역류', metric: '', photos: [{ id: 'a' }] });
      R.lock = ['review', 'rejected', 'approved', 'posted'].map((st) => lib.ed(mk(st))).join() + '|' + (S.can = false, lib.ed(mk('review'))) + '|' + (S.can = true, lib.ed(null));
      // 화면 잠금: 승인 글 = 읽기만·단추 숨김 · 검수 대기 = 열림·단추
      const ap = mk('approved'); ap.memo = 'M'; lib.fill(ap);
      R.fillRo = [els.promoDetRegion.readOnly, els.promoDetMemo.readOnly, els.promoDetMemo.value, els.promoDetEditSave.style.display, /읽기만/.test(els.promoDetEditNote.textContent)].join();
      const rv = mk('review'); lib.fill(rv);
      R.fillEd = [els.promoDetRegion.readOnly, els.promoDetEditSave.style.display, els.promoDetMemo.value, /\[사진으로 다시 쓰기\]를 눌러야 글에 반영/.test(els.promoDetEditNote.textContent), els.promoDetEditSum.textContent.indexOf('기록 칸 고치기') === 0].join();
      // 칸 싣기: 필수 빈 값 = null·안 바뀜 · 지역 바꾸면 regionSrc manual · 같은 지역이면 그대로 · 옛 기록 메모 빈 값은 칸을 만들지 않음 · 메모 쓰면 memo
      const a1 = mk('review'), n0 = S.stamps; const rNull = lib.apply(a1, { region: '', facility: 'F', problem: 'P', metric: '', memo: '' });
      R.req = [rNull === null, a1.facility, S.stamps === n0].join();
      const a2 = mk('review'); const r2 = lib.apply(a2, { region: '포항 가동', facility: '공장 배수로', problem: '역류', metric: '3톤', memo: '' });
      R.same = [r2.join('+'), a2.regionSrc, 'memo' in a2, a2.metric].join();
      const a3 = mk('rejected'); a3.note = '사유'; const r3 = lib.apply(a3, { region: '포항 나동', facility: '상가 하수구', problem: '역류', metric: '', memo: '메모' });
      R.reg = [r3.join('+'), a3.regionSrc, a3.memo, a3.note, a3.status].join();
      // 저장 전 [사진으로 다시 쓰기]: 화면 칸이 기록과 다르면 멈춤(생성 0) · 저장이 서버에 안 실렸으면 멈춤 · 둘 다 아니면 생성
      const g = mk('review'); g.id = 'g1'; S.items = [g]; lib.setDet('g1'); lib.fill(g);
      els.promoDetFacility.value = '공장 배수로'; S.stat = []; lib.gen();
      R.genDirty = [S.kicks.length, /\[칸 저장\]을 먼저/.test((S.stat[0] || [''])[0]), els.promoDetEdit.open, lib.dirty(g)].join();
      lib.apply(g, lib.dirty(g) ? { region: g.region, facility: '공장 배수로', problem: g.problem, metric: g.metric, memo: '' } : {}); lib.wait().g1 = 0; S.stat = []; lib.gen();
      R.genWait = [S.kicks.length, /저장하는 중/.test((S.stat[0] || [''])[0]), lib.dirty(g)].join();
      delete lib.wait().g1; S.stat = []; lib.gen();
      R.genGo = S.kicks.join();
      // 검토 2: 창을 연 뒤 다른 사람이 고친 칸(시설)은 화면 옛 값으로 되돌리지 않음 · 내가 고친 칸(문제)만 실림 · 화면을 안 고쳤으면 '저장 안 한 고침' 아님
      const o2 = mk('review'); o2.id = 'o2'; S.items = [o2]; lib.setDet('o2'); lib.fill(o2);
      o2.facility = '남이 고친 시설'; const dirty0 = lib.dirty(o2);
      els.promoDetProblem.value = '내가 고친 문제'; const ch2 = lib.apply(o2, { region: els.promoDetRegion.value, facility: els.promoDetFacility.value, problem: els.promoDetProblem.value, metric: els.promoDetMetric.value, memo: els.promoDetMemo.value });
      R.base = [dirty0, (ch2 || []).join('+'), o2.facility, o2.problem, lib.dirty(o2)].join();
      // 검토 1: 저장 안 한 칸 → hold = 멈춤·안내·칸 펼침 · 고침 없으면 통과
      const h1 = mk('review'); h1.id = 'h1'; S.items = [h1]; lib.setDet('h1'); lib.fill(h1); els.promoDetEdit.open = false;
      const hold0 = lib.hold(h1); els.promoDetMetric.value = '5톤'; S.stat = []; const hold1 = lib.hold(h1);
      R.hold = [hold0, hold1, /\[칸 저장\]을 먼저/.test((S.stat[0] || [''])[0]), els.promoDetEdit.open].join();
      // 검토 3: 쓰기 거절 = 기다림 풀림 · 기록은 바꾸기 전 값(지역 출처 포함) · 화면 칸은 그대로라 '저장 안 한 고침' · 안내 · 그 뒤에 나간 저장의 거절은 앞 고침에 안 닿음
      const d3 = mk('review'); d3.id = 'd3'; S.items = [d3]; lib.setDet('d3'); lib.fill(d3);
      els.promoDetRegion.value = '포항 다동'; els.promoDetMemo.value = '새 메모';
      lib.apply(d3, { region: '포항 다동', facility: d3.facility, problem: d3.problem, metric: '', memo: '새 메모' }); lib.wait().d3 = 3; S.stat = [];
      lib.denied(3); const kept = lib.wait().d3 === 3; lib.denied(4);
      R.deny = [kept, lib.wait().d3 === undefined, d3.region, d3.regionSrc, 'memo' in d3, lib.dirty(d3), /거절되어 서버에 저장되지 않았습니다/.test((S.stat[0] || [''])[0]), !('d3' in lib.old())].join();
      // 등록: 메모 = memo(반려 사유 note는 빈 값) · 카드 '반려'는 note만 · 새 기록 열 때 메모 칸도 비움 · 승인·반려·재검수 요청은 note만 만짐
      R.reg0 = /memo:note, contract_id:conId,/.test(H) && !/metric:metric, note:note/.test(H) && /status:"review", note:"" \};/.test(H)
        && /\(p\.note\?' · 반려: '\+esc\(p\.note\):''\)/.test(H) && /\["promoRegion","promoFacility","promoProblem","promoMetric","promoNote"\]\.forEach/.test(H)
        && (H.match(/p\.status="(approved|rejected|review)"; p\.note=[^;]*;/g) || []).length === 3 && !/\bp\.memo\s*=[^=]/.test(H);
      // 저장 길: 칸 단위 병합 이름표에 현장 메모 · 저장 200 뒤 기다림 풀기(그 뒤에 나간 저장만)
      R.path = /memo: "현장 메모"/.test(H) && /if\(promoFieldWait\[k\]<svN\)\{ delete promoFieldWait\[k\]; if\(typeof promoFieldOld!=="undefined"\) delete promoFieldOld\[k\]; \}/.test(H)
        && /saveDeniedToast\("홍보 기록", json\.deny\); if\(typeof promoFieldsDenied==="function"\) promoFieldsDenied\(svN\); return; \}/.test(H)
        && ['promoApproveBtn', 'promoRejectBtn', 'promoResubmitBtn'].every((b) => new RegExp('getElementById\\("' + b + '"\\)\\.addEventListener\\("click",function\\(\\)\\{\\n[^\\n]*\\n(?:[^\\n]*\\n)?    if\\(promoFieldsHold\\(p\\)\\) return;').test(H)) && /var svN=\(typeof promoSaveN!=="undefined"\)\? \+\+promoSaveN : 0;/.test(H)
        && /if\(ch\.length\) promoFieldWait\[p\.id\]=promoSaveN;\s*[^\n]*\n\s*schedulePromoSave\(\); renderPromo\(\); promoDetMetaSet\(p\);/.test(H);
      return R;
    };
    const want = { lock: 'true,true,false,false|false|false', fillRo: 'true,true,M,none,true', fillEd: 'false,,,true,true', req: 'true,상가 하수구,true', same: 'facility+metric,gps,false,3톤', reg: 'region+memo,manual,메모,사유,rejected', genDirty: '0,true,true,true', genWait: '0,true,false', genGo: 'g1', base: 'false,problem,남이 고친 시설,내가 고친 문제,false', hold: 'false,true,true,true', deny: 'true,true,포항 가동,gps,false,true,true,true', reg0: true, path: true };
    const ok611 = (R) => Object.keys(want).every((k) => R[k] === want[k]);
    const R611 = run611(idx);
    T('v611 기록 칸 고치기(실제 함수): 잠금 = 수행 ∧ 검수 대기·반려만(승인·게시·권한 없음 = 읽기만·단추 숨김) · 필수 빈 값 거절 · 지역 바꾸면 regionSrc manual(같으면 그대로) · 옛 기록 빈 메모는 칸 안 만듦 · 반려 사유·상태 그대로 · 저장 안 한 칸·서버에 안 실린 저장이면 [사진으로 다시 쓰기] 멈춤(생성 0) · 실린 뒤 생성 · 등록 메모 = memo·카드 반려는 note만·승인·반려·재검수는 note만 · 병합 이름표·저장 200 뒤 기다림 풀기 · 검토 2 창 연 때 값 기준(남의 고침 안 되돌림) · 검토 1 승인·반려·재검수 요청 전 저장 안 한 칸이면 멈춤 · 검토 3 쓰기 거절 = 풀고 되돌리고 안내',
      ok611(R611), JSON.stringify(R611));
    const once = (s, a, b) => { const i = s.indexOf(a); if (i < 0) throw new Error('결함 자리 없음: ' + a.slice(0, 40)); return s.slice(0, i) + b + s.slice(i + a.length); };
    const MUT = [
      ['memo:note, contract_id:conId,', 'note:note, contract_id:conId,'],                                       // 종전 결함(메모 버림)
      ['(st==="review"||st==="rejected")); }\n  function promoDetMetaSet', '(st==="review"||st==="rejected"||st==="approved")); }\n  function promoDetMetaSet'],   // 승인 글도 고침
      ['old.regionSrc=p.regionSrc; p.regionSrc="manual"; }', 'old.regionSrc=p.regionSrc; }'],                                             // 지역 출처 안 고침
      ['if(!v.region || !v.facility || !v.problem) return null;', ''],                                          // 필수 빈 값 허용
      ['if(promoFieldsDirty(p)){', 'if(false){'],                                                               // 저장 안 한 칸으로 생성
      ['if(promoFieldWait[p.id]!==undefined){ paStat(', 'if(false){ paStat('],                                   // 안 실린 저장으로 생성
      ['if(typeof promoFieldWait!=="undefined") Object.keys(promoFieldWait).forEach(function(k){ if(promoFieldWait[k]<svN)', 'if(typeof promoFieldWait!=="undefined") Object.keys(promoFieldWait).forEach(function(k){ if(promoFieldWait[k]<=svN)'],
      ['function promoFieldsBaseOf(p){ return (promoFieldBase && promoFieldBase.id===p.id)? promoFieldBase.v : promoFieldsOf(p); }', 'function promoFieldsBaseOf(p){ return promoFieldsOf(p); }'],   // 검토 2: 지금 기록과 비교(남의 고침 되돌림)
      ['    if(promoFieldsHold(p)) return;   // v611 검토 1: 저장 안 한 기록 칸\n    promoDetApplyEdits(p); p.status="approved";', '    promoDetApplyEdits(p); p.status="approved";'],   // 검토 1: 승인이 고친 칸을 버림
      ['if(typeof promoFieldsDenied==="function") promoFieldsDenied(svN); return; }', 'return; }'],   // 검토 3: 거절이면 '저장하는 중'에 갇힘
      ['Object.keys(old).forEach(function(k){ if(old[k]===undefined) delete p[k]; else p[k]=old[k]; });', ''],   // 검토 3: 거절된 고침이 기록에 남음   // 앞서 나간 저장으로 풀림
      ['"promoMetric","promoNote"].forEach', '"promoMetric"].forEach'],                                         // 앞 기록 메모가 따라감
    ];
    const mres = MUT.map((m) => ok611(run611(once(idx, m[0], m[1]))));
    T('v611 결함 사본 ' + MUT.length + '(메모 버림·승인 글 고침·지역 출처·필수 빈 값·저장 안 한 칸 생성·안 실린 저장 생성·앞 저장으로 풀림·메모 따라감 · 검토 2 남의 고침 되돌림 · 검토 1 승인이 칸 버림 · 검토 3 거절 갇힘·거절 고침 남음) = 모두 ✗', mres.every((v) => v === false), JSON.stringify(mres));
  }
  const rec = { photos: [{ id: 'x' }], ai_st: { st: 'fail', code: 'CREDIT_LOW' } };
  T('E 앱 판정: 사진 있고 ai 없음 = 예비 글(막음) · ai 있음·사진 없음은 아님 · 문구에 잔액 부족·승인·게시 안 함', F.promoNoAiDraft(rec) && !F.promoNoAiDraft({ photos: [{ id: 'x' }], ai: { ts: 1 } }) && !F.promoNoAiDraft({ photos: [] }) && /API 잔액 부족/.test(F.promoNoAiText(rec)) && /승인·게시하지 않습니다/.test(F.promoNoAiText(rec)) && F.paFailShort('CREDIT_LOW') === 'API 잔액 부족', F.promoNoAiText(rec));
  T('E 앱 배선: 승인 버튼 표시 조건에 !promoNoAiDraft · 승인 누름 첫 줄 가드(alert) · 완성본 만들기 가드(게시 완료는 열림) · 검수 창 상태 줄 · 카드 잔액 부족 문구 · 탭 경고 줄',
    /promoApproveBtn"\)\.style\.display=\(isAdmin\(\)&&st==="review"&&!promoNoAiDraft\(p\)\)/.test(idx)
    && /if\(!p\|\|!isAdmin\(\)\) return;\n    if\(promoNoAiDraft\(p\)\)\{ alert\(promoNoAiText\(p\)\); return; \}/.test(idx)
    && /if\(promoNoAiDraft\(p\) && p\.status!=="posted"\)\{ alert\(promoNoAiText\(p\)\); return; \}/.test(idx)
    && /if\(promoNoAiDraft\(p\) && st!=="posted"\) paStat\(promoNoAiText\(p\), true\);/.test(idx)
    && /s\.st==="fail" && s\.code==="CREDIT_LOW"\) return ' · <span/.test(idx)
    && /var credN=livePromo\(\)\.filter/.test(idx));
}

// ---- B 프롬프트 개정 · C 게시 시점 계절 · D 사진 판독표 · A 현장 사실 자동 채움 · B⑤ 최근 소제목 ----
const L = require(join(FN, '_lib/promoai.js'));
{
  const sp = L.SYSTEM_PROMPT;
  const forb = L.contractForbidden({ contract_info: { amount: 20000000, guarantee: 2600000 }, client: '포항시 맑은물사업소', bid_id: 'R26BK01752009', id: 'cmabcdef', lic_id: 'lseed13' });
  T('B 프롬프트 판 p2 · 시스템 프롬프트에 네 자리 이상 숫자 0 · 계약 금지 문자열 검사 통과(금액·발주처·입찰번호)', /^p2-/.test(L.PROMPT_VER) && !(sp.match(/[0-9]{4,}/g) || []).length && L.scrubPayload({ system: sp }, forb).ok === true);
  T('B 개정 문구: 현장 근거·장비 정확한 이름·셀 수 있는 대수·판독표 근거·무엇을·무엇으로·어떻게·왜·문장 길이 섞기(육십 자·절 넷 금지)·현장 사례형 틀 5·회사 절차 블록(등록·허가 이름·번호는 안 씀)·최근 소제목 회피·출력 다섯 값', [
    '독자가 가장 믿는 근거는 이 현장에서 실제로 한 일입니다', '정확한 이름으로 부릅니다', '셀 수 있는 대수·인원·지점 수는 세어서 한글 수사로', '판독표에 없는 장비·대수·인원은 본문에 쓰지 않고',
    '무엇을·무엇으로·어떻게 했는지와 그 이유를 이어서 씁니다', '문장 길이를 섞습니다', '육십 자 안팎', '한 문장에 절을 넷 이상 넣지 않습니다', '5) 현장 사례형', '다섯 가지 틀 중 하나를 고릅니다',
    '마지막 두 문단의 회사 이야기에는', '등록·허가의 이름과 번호, 실적 건수는 입력으로 주어지지 않으므로 쓰지 않습니다', '[최근 글 소제목]이 오면', '## 사진 판독표(scenes)', '다섯 값만 출력합니다', '계절 언급: 하지 않음',
  ].every((s) => sp.indexOf(s) >= 0) && sp.indexOf('문장은 짧게 끊습니다. 한 문장에 절을 셋 이상 넣지 않고') < 0 && sp.indexOf('네 가지 틀 중 하나를 고릅니다') < 0, '');
  // C 계절
  const far = L.seasonPlan('2026-04-07 15:29', '2026-11-10'), near = L.seasonPlan('2026-10-20', '2026-11-10'), yr = L.seasonPlan('2026-12-20', '2027-01-10'), none = L.seasonPlan('', '2026-11-10');
  T('C 계절 판정: 4월 촬영·11월 게시 = 일곱 달(언급 안 함) · 10월→11월 = 가능 · 12월→다음 해 1월 = 한 달(가능) · 촬영일 없음 = 안 함', !far.ok && far.why === 'far' && far.gap === 7 && near.ok && near.gap === 1 && yr.ok && yr.gap === 1 && !none.ok && none.why === 'none', JSON.stringify([far, near, yr, none].map((x) => [x.ok, x.why, x.gap])));
  const base = { region: '포항 두호동', facility: '상가 하수구', problem: '역류', photoCount: 6 };
  const pf = L.buildPrompt(Object.assign({}, base, { shot_at: '2026-04-07 15:29', post_date: '2026-11-10' }));
  const pn = L.buildPrompt(Object.assign({}, base, { shot_at: '2026-10-20 10:00', post_date: '2026-11-10' }));
  let sFar = 0, sNear = 0;
  for (let k = 0; k < 40; k++) {
    const a = L.buildPrompt(Object.assign({}, base, { shot_at: '2026-04-07 15:29', post_date: '2026-11-10', seed: 'x' + k })).title_plan;
    const b = L.buildPrompt(Object.assign({}, base, { shot_at: '2026-10-20 10:00', post_date: '2026-11-10', seed: 'x' + k })).title_plan;
    if ((a.primary && a.primary.code === 'S') || (a.backup && a.backup.code === 'S')) sFar++;
    if ((b.primary && b.primary.code === 'S') || (b.backup && b.backup.code === 'S')) sNear++;
  }
  T('C 요청: 두 달 넘게 떨어지면 "계절 언급: 하지 않음"·제목 원형 S 0회(40씨앗)·제목 경고 재료 shot_at 빈칸·season far / 가까우면 "계절 언급: 가능"·S가 고를 수 있는 원형으로 남음',
    pf.user.indexOf('계절 언급: 하지 않음') > 0 && pf.user.indexOf('촬영과 일곱 달 차이') > 0 && sFar === 0 && pf.title_ctx.shot_at === '' && pf.title_ctx.season === 'far'
    && pn.user.indexOf('계절 언급: 가능') > 0 && sNear > 0 && pn.title_ctx.season === 'ok', JSON.stringify({ sFar: sFar, sNear: sNear, ctx: pf.title_ctx.season }));
  const wFar = L.draftWarnings({ title: '겨울철에 더 심해지는 상가 하수구 막힘의 이유', body: '[사진 1 : 입구]\n벚꽃이 핀 도로변의 우수받이입니다.', tags: ['봄철도로정비'], title_type: 'O', scenes: [] }, 1, pf.title_ctx);
  const wNear = L.draftWarnings({ title: '가을 낙엽이 쌓인 우수받이를 비운 기록입니다', body: '[사진 1 : 입구]\n낙엽이 쌓였습니다.', tags: [], title_type: 'O', scenes: [] }, 1, pn.title_ctx);
  T('C 경고: 언급 안 함인데 제목 "겨울철"·본문 "벚꽃"·태그 "봄철…" → 경고 2(사람 판단용) · 언급 가능이면 계절 경고 없음', wFar.some((x) => /제목에 계절·시기 표현이 있습니다\(촬영과 게시 시점이 두 달 넘게 떨어짐\)/.test(x)) && wFar.some((x) => /본문·태그에 계절·시기 말\(.*벚꽃/.test(x)) && !wNear.some((x) => /계절/.test(x)), JSON.stringify([wFar, wNear]));
  // D 판독표
  const req = L.buildRequest([{ media_type: 'image/jpeg', data: 'A'.repeat(200) }, { media_type: 'image/jpeg', data: 'B'.repeat(200) }], Object.assign({}, base, { photoCount: 2 }));
  const sch = req.output_config.format.schema;
  T('D 출력 스키마: scenes가 맨 앞·필수 · 항목 n·scene·equip·act·state·count·conf 필수 · conf = 높음/보통/낮음 · 추가 칸 금지', Object.keys(sch.properties)[0] === 'scenes' && sch.required.join() === 'scenes,title,body,tags,title_type' && sch.properties.scenes.items.required.join() === 'n,scene,equip,act,state,count,conf' && sch.properties.scenes.items.properties.conf.enum.join() === '높음,보통,낮음' && sch.properties.scenes.items.additionalProperties === false, JSON.stringify(Object.keys(sch.properties)));
  const pd = L.parseDraft(JSON.stringify({ scenes: [{ n: 1, scene: '맨홀 뚜껑 둘레 퇴적물', equip: '', act: '', state: '흰 가루가 번짐', count: '', conf: '높음' }, { n: '2', scene: '흡입호스 투입', equip: '준설차 흡입호스', act: '작업자가 호스를 밀어 넣음', state: '', count: '작업자 두 명', conf: '애매함' }, 'junk'], title: '제목', body: '본문', tags: ['포항'], title_type: 'O' }));
  const pdOld = L.parseDraft(JSON.stringify({ title: '제목', body: '본문', tags: [], title_type: 'Q' }));
  T('D 응답 읽기: 판독표 두 항목(번호 정수화·확신 값 밖이면 빈칸·문자열 찌꺼기 버림) · 옛 응답 모양(판독표 없음)도 그대로 받음(빈 배열)', pd && pd.scenes.length === 2 && pd.scenes[1].n === 2 && pd.scenes[1].conf === '' && pd.scenes[0].conf === '높음' && pd.scenes[1].count === '작업자 두 명' && pdOld && pdOld.scenes.length === 0 && pdOld.title === '제목', JSON.stringify(pd && pd.scenes));
  const wSc = L.draftWarnings({ title: '포항 두호동 상가 하수구에서 확인한 침전물', body: '[사진 1 : 입구]\n본문입니다.\n[사진 2 : 작업]\n본문입니다.', tags: [], title_type: 'O', scenes: [{ n: 1 }] }, 2, pn.title_ctx);
  T('D 경고: 판독표가 사진 수보다 적으면 "사진 판독표 1장 — 사진 2장 중…"', wSc.some((x) => /사진 판독표 1장 — 사진 2장 중/.test(x)), JSON.stringify(wSc));
  // A 자동 현장 사실
  const af = L.autoFacts([{ name: '1.해안로243-2 작업전.jpg', shot: '2026-04-07 15:29' }, { name: '2 작업중.jpg', shot: '2026-04-07 15:51' }, { name: '3.jpg', shot: '2026-04-07 16:40' }, { name: '4 준설후.jpg', shot: '2026-04-07 17:05' }]);
  const af2 = L.autoFacts([{ name: 'a.jpg', shot: '2026-04-07 09:00' }, { name: 'b.jpg', shot: '2026-04-08 10:00' }]);
  T('A 자동 현장 사실: 같은 날 15:29~17:05 → "오후 세 시대부터 다섯 시대까지(첫 장과 마지막 장 사이 약 두 시간)" · 단계 낱말 작업 전=1·작업 중=2·작업 후=4 · 파일 이름 글자(주소·번지)는 안 나감 · 여러 날 = "이틀에 걸쳐 촬영" · 아무것도 없으면 null',
    af && af.span === '오후 세 시대부터 다섯 시대까지(첫 장과 마지막 장 사이 약 두 시간)' && JSON.stringify(af.stages) === JSON.stringify([{ label: '작업 전', nums: [1] }, { label: '작업 중', nums: [2] }, { label: '작업 후', nums: [4] }]) && JSON.stringify(af).indexOf('해안로') < 0 && JSON.stringify(af).indexOf('243') < 0
    && af2 && af2.span === '이틀에 걸쳐 촬영' && L.autoFacts([{ name: 'x.jpg', shot: '' }]) === null, JSON.stringify([af, af2]));
  const pa = L.buildPrompt(Object.assign({}, base, { shot_at: '2026-04-07 15:29', post_date: '2026-11-10', auto_facts: af, recent_heads: L.recentHeads(['왜 막혔을까요?\n본문입니다. 끝?\n[사진 1 : 입구]\n그대로 두면 어떻게 될까요?\n이 문장은 앱 복사 창이 소제목으로 보는 마흔다섯 자를 훌쩍 넘기도록 일부러 아주 길게 늘여 쓴 질문 문장이라서 소제목이 아닐까요?', '왜 막혔을까요?\n누가 관리하는 걸까요?']) }));
  T('A·B⑤ 요청: [현장 정보]에 자동 채운 현장 사실 두 줄 · [최근 글 소제목] 세 줄(중복·긴 줄·문장 속 물음표 뺌)이 "이번 글의 필수 조건" 앞 · 금지 문자열 검사 통과',
    pa.user.indexOf('자동으로 채운 현장 사실') > 0 && pa.user.indexOf('촬영 시각(사진 기록 기준): 오후 세 시대부터') > 0 && pa.user.indexOf('작업 전 = 사진 1 / 작업 중 = 사진 2 / 작업 후 = 사진 4') > 0
    && pa.user.indexOf('[최근 글 소제목]') > 0 && pa.user.indexOf('- 왜 막혔을까요?') > 0 && pa.user.indexOf('- 그대로 두면 어떻게 될까요?') > 0 && pa.user.indexOf('- 누가 관리하는 걸까요?') > 0 && pa.user.split('- 왜 막혔을까요?').length === 2 && pa.user.indexOf('훌쩍 넘기는') < 0
    && pa.user.indexOf('[최근 글 소제목]') < pa.user.indexOf('이번 글의 필수 조건') && L.scrubPayload({ user: pa.user }, forb).ok, pa.user.slice(pa.user.indexOf('[최근 글'), pa.user.indexOf('[최근 글') + 160));
}

// ---- 워커 통합(가짜 모델 — 네트워크 없음): 입력에 게시 시점·자동 현장 사실·최근 소제목이 실리고, 판독표·프롬프트 판이 잡·초안·기록에 남는다 ----
{
  const { issueSession } = require(join(FN, '_lib/session.js'));
  const worker = require(join(FN, 'gw-promo-ai-run-background.js'));
  const realGen = L.generateDraft;
  let captured = null;
  L.generateDraft = async function (key, photos, input) {
    captured = { input: input, n: photos.length };
    const draft = { title: '맨홀 둘레로 번진 흰 퇴적물, 포항 두호동 상가 하수구 확인', body: '[사진 1 : 입구]\n본문입니다.\n[사진 2 : 흡입]\n본문입니다.', tags: ['포항'], title_type: 'O', scenes: [{ n: 1, scene: '맨홀 뚜껑 둘레', equip: '', act: '', state: '흰 퇴적물', count: '', conf: '높음' }, { n: 2, scene: '흡입', equip: '준설차 흡입호스', act: '호스 투입', state: '', count: '작업자 한 명', conf: '보통' }] };
    return Object.assign({ ok: true }, draft, { prompt_ver: L.PROMPT_VER, used_tokens: { input: 1, output: 1, total: 2 }, model: 'mock', warn: [] });
  };
  try {
    process.env.GW_ANTHROPIC_KEY = 'dummy-offline-test-key-not-real';
    const tokSys = issueSession({ id: '__promoai__', role: 'system' }).token;
    mem.gw_files = {};
    const A1 = 'att_00000000000000a1', A2 = 'att_00000000000000a2';
    mem.gw_files[A1] = { kind: 'promo', type: 'image/jpeg', name: '1.해안로243-2 작업전.jpg', data: 'A'.repeat(200) };
    mem.gw_files[A2] = { kind: 'promo', type: 'image/jpeg', name: '2 작업후.jpg', data: 'B'.repeat(200) };
    mem.gw_data = {
      'col:promo': { schema: 1, updated_at: 1, items: [
        { id: 'wk1', title: '예비 제목', body: '예비 본문', status: 'review', ts: Date.now(), region: '포항 두호동', facility: '상가하수구', problem: '역류', shot_at: '2026-04-07 15:29', photos: [{ id: A1, name: '1.해안로243-2 작업전.jpg', shot: '2026-04-07 15:29' }, { id: A2, name: '2 작업후.jpg', shot: '2026-04-07 16:31' }] },
        { id: 'old1', title: '포항 장량동 상가 하수구, 냄새와 역류는 왜 함께 올까요', body: '도입입니다.\n\n왜 냄새와 역류가 같이 올까요?\n\n본문입니다.\n\n그대로 두면 어떻게 될까요?\n\n본문입니다.', status: 'posted', posted_at: '2026-10-14', ts: Date.now() - 86400000, ai: { ts: Date.now() - 86400000 }, region: '포항 장량동', photos: [] },
      ] },
    };
    await worker.handler({ httpMethod: 'POST', headers: { authorization: 'Bearer ' + tokSys }, body: JSON.stringify({ job: 'pa_gen_t1', promo_id: 'wk1', contract_id: '', mode: 'draft', max_photos: 30 }) }, {});
    const job = mem.gw_data['promoai:job:pa_gen_t1'], rec = mem.gw_data['col:promo'].items[0], dr = mem.gw_data['promoai:draft:wk1'];
    const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    T('워커: 입력에 게시 시점(오늘 KST)·자동 현장 사실(촬영 시각·단계 작업 전 1·작업 후 2 — 파일 이름 주소는 안 실림)·최근 소제목(최근 기록 질문 두 줄)',
      captured && captured.input.post_date === today && captured.input.auto_facts && /오후 세 시대부터 네 시대까지/.test(captured.input.auto_facts.span) && JSON.stringify(captured.input.auto_facts.stages) === JSON.stringify([{ label: '작업 전', nums: [1] }, { label: '작업 후', nums: [2] }])
      && JSON.stringify(captured.input).indexOf('해안로') < 0 && JSON.stringify(captured.input.recent_heads) === JSON.stringify(['왜 냄새와 역류가 같이 올까요?', '그대로 두면 어떻게 될까요?']), JSON.stringify(captured && { pd: captured.input.post_date, af: captured.input.auto_facts, rh: captured.input.recent_heads }));
    T('워커: 잡 blob에 판독표 2·프롬프트 판 · 초안 보존본에 판독표·판 · 기록 ai.pv = p2(본문 적용 — 새 기록)', job && job.status === 'done' && Array.isArray(job.scenes) && job.scenes.length === 2 && job.prompt_ver === L.PROMPT_VER && dr && dr.items[0].scenes && dr.items[0].scenes.length === 2 && dr.items[0].pv === L.PROMPT_VER && rec.ai && rec.ai.pv === L.PROMPT_VER && rec.body.indexOf('[사진 1') === 0, JSON.stringify({ st: job && job.status, code: job && job.code, sc: job && job.scenes && job.scenes.length, pv: rec.ai && rec.ai.pv }));
    T('워커 로그: [현장 사실] 자동 채움 줄', job && job.log.some((l) => /\[현장 사실\] 자동 채움 촬영 시각 · 단계 2 · 최근 소제목 2줄/.test(l)), JSON.stringify(job && job.log));
  } finally { L.generateDraft = realGen; delete process.env.GW_ANTHROPIC_KEY; }
  const cron = fs.readFileSync(join(FN, 'gw-promo-ai-cron.js'), 'utf8');
  T('크론 ①(끝났는데 안 실린 결과 적용)도 프롬프트 판·판독표를 넘김', /pv: j\.prompt_ver \}, now\)/.test(cron) && /\{ scenes: j\.scenes, pv: j\.prompt_ver \}/.test(cron));
}

console.log(fails ? '\n생성 개선 게이트 실패 ' + fails + ' / 통과 ' + pass : '\n생성 개선 게이트 전 항목 통과 (' + pass + ')');
process.exit(fails ? 1 : 0);
