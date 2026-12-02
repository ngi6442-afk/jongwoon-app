'use strict';
// 월말명세서(체크 29 — 권민지 '명세표 정리': 거래처 12곳 월말 명세서 확인 → 사장님·나주임 전달 → 정리 파일) 서버 — 29 1단계 판①.
// 근거: 시안 v2(09_조사_문서/29_명세표정리_자료_20261110/시안v2_20261110.md) — PM 11/10 18:13 '추천대로 ㄱ'(D1 비전 꺼 둠 · D2 권민지 수행·나수진 보기 · D3 지입 표시만 · D4 45-1·56 뒤 배포).
// 저장(gw_data — 매일 Blobs 백업에 같이 들어감, 백업 내보내기·복원은 키 이름 없이 gw_data 전부):
//   stmt:cfg             거래처 목록(시드 12곳 = 브리핑 원문 P03·P13 — 저장 전엔 시드로 답함) · 낙관락 updated_at · prev 한 판 · 있던 거래처는 지우기·묶음 바꾸기 금지(끄기만)
//   stmt:<YYYY-MM>:<vk>  거래처·월 한 건 — rows(확정 판) + draft(앱이 처음 채운 판 — 간극 짝) + vsub(차량 소계) + checks(서버가 다시 셈) + status + prev(한 판 되돌리기 — draft·vsub 포함)
//   stmtidx:<YYYY-MM>    월 색인 — 거래처별 요약·차량별 종류 합(부가세 포함 한 기준). 문서에서 다시 만들 수 있는 파생 자료(stmt_reindex)
//   stmt:alias:veh       차량 별칭 사전 — 거래처가 쓰는 옛 번호·처음 보는 번호 → 차량 목록 item.id(사람이 한 번 고른 것, v2 §3-2 「덧대기」)
//   clog:stmt:<YYYY-MM>  간극 기록(이력) — 확정 때·확정 뒤 고칠 때 초안↔확정 칸 변경 수, 확정 풀 때 reopen(값 없음), 해시 체인(clog:<영역>:<월> 규약 — _lib/doneif clogAppend).
//                        월 요약(stmt_gap)은 이 기록이 아니라 문서(draft↔rows)에서 다시 센다 — 기록 한 줄이 빠져도 요약은 맞게(11/10 검토 L2·8)
// 권한(키 stmt): 관리자 수행 · 회원 perms.stmt(do 수행 / view 보기) · 값 없으면 숨김. 29 판②에서 권한관리 레지스트리(앱 7곳·서버 기본 숨김 3곳·gw-auth MODULES·ROLE_OPEN_PERMS)에 올렸다 —
//   gw-data 컬렉션이 없는 키라(화관법 hw와 같은 꼴) 강제는 이 함수뿐이다. 기본 숨김을 PERM_CLOSED에 기대지 않고 여기서도 정한다(값 없음·이상한 값 = 숨김).
//   모든 동작이 차량(veh) 권한도 본다(29 판② — 줄·색인·별칭이 차량 목록 id = 'v'+등록 때 전체 번호를 담음) — gw-data permOf와 같은 규칙(관리자 do · perms.veh · 값 없으면 보기), 숨김이면 403 NO_VEH_ACCESS.
// 받지 않는 것: (29 판⑥부터 원본 파일은 첨부로 남김 — PM 11/14 '전체 pdf파일로 첨부', 아래 stmt_drop) 사업자번호·계좌·전화·주민번호(piiScan 거절), 대표자·기사·작업자 이름(줄에 이름 칸 없음),
//   차량 목록에 없는 차량 id(줄·차량 소계·별칭 모두 목록으로 확인 — 지운 차 id는 받음).
// 비전 판독(D1)은 이 함수에 없다 — 켜는 판은 노무사 회신(원장 T464) 뒤 따로.
// 29 판⑤(PM 11/12 23:41 '운반일지 보고, 결재 탭' · 11/13 '결재 없이'): stmt_sent = 확정 문서 여러 곳을 한꺼번에 '전달함'으로(전달 기록 sent{at,by,via,ref}).
//   차량 거래처는 앱이 이 동작 뒤 결재 kind '월말명세서'(③ 대표 전결 — gw-data)를 올리고, 작업용구는 나수진 주임 담당 결제 지시를 만든다(결재 없음). 보고 글·지시 글은 앱이 월 색인 값으로 만든다.
// 알려진 한계(gw-data settings 핸들러와 같은 꼴): 읽기 → 쓰기가 원자적이지 않다(@netlify/blobs 8.2.0 set에 조건부 쓰기 없음). 그래서 색인·간극 기록은 쓴 뒤 다시 읽어 확인하고(덧대기),
//   어긋나면 응답 idx:false·gap:false로 알린다(앱이 stmt_reindex로 색인을 다시 만듦).
const crypto = require('crypto');
const zlib = require('zlib');
const REQSHAPE = require('./_lib/reqshape');   // C240 판 A-1 가르는 칸은 글자만(들머리)
const { setupBlobContext, store, blobGet, blobSet, blobList, blobDelete } = require('./_lib/blobs');
const { verifyToken, bearer } = require('./_lib/session');
const { appendAudit } = require('./_lib/audit');
const tier = require('./_lib/tier');
const DONEIF = require('./_lib/doneif');   // clogAppend(해시 체인) 재사용
const S = require('./_lib/stmt');

const RD = require('./_lib/stmtread');   // 29 판④ 원본 읽기
const MAIL = require('./_lib/stmtmail');   // 29 판⑦ 메일 에이전트(보낸 사람 기억·상태) — imapflow는 워커에서만 불러옴(여기서는 안 씀)
const DATA = 'gw_data';
const USERS = 'gw_users';
const FILES = 'gw_files';   // 29 판④ 판독 맡긴 원본(stmtsrc:<id> — 판독 뒤 지움)·결과(stmtread:<id>)
const CFG_KEY = 'stmt:cfg';
const ALIAS_KEY = 'stmt:alias:veh';
const VEH_KEY = 'col:vehicles';
const GZ_MAX_OUT = 6 * 1024 * 1024;   // 로그인 전에 푸는 gzip 본문 상한(동기 함수 요청 한도와 같은 6MB — 작은 압축 폭탄으로 메모리를 키우지 않게)
function docKey(ym, vk) { return 'stmt:' + ym + ':' + vk; }
function idxKey(ym) { return 'stmtidx:' + ym; }
function clogKey(ym) { return 'clog:stmt:' + ym; }

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, x-device-id, x-device-label, x-gw-enc', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
function rid() { return crypto.randomBytes(8).toString('hex'); }
function jr(statusCode, body) { return { statusCode, headers: Object.assign({ 'Content-Type': 'application/json' }, CORS), body: JSON.stringify(body) }; }
function bad(code, R, extra) { return jr(400, Object.assign({ status: 'REJECTED', error_code: code, request_id: R }, extra || {})); }
function fail(code, R) { return jr(500, { status: 'ERROR', error_code: code || 'STORAGE_FAILED', request_id: R }); }
function stale(R) { return jr(409, { status: 'CONFLICT', error_code: 'STMT_STALE', request_id: R }); }

async function currentMember(event) {
  const v = verifyToken(bearer(event));
  if (!v.ok) return { ok: false, reason: v.reason };
  const r = await blobGet(store(USERS), 'member:' + v.payload.mid);
  if (!r.ok || !r.data || r.data.del === 1 || tier.retired(r.data)) return { ok: false, reason: 'NO_MEMBER' };
  return { ok: true, member: r.data };
}
async function deviceApproved(event, member) {   // gw-data와 같은 규칙 — 관리자는 늘 허용
  if (member.admin) return true;
  const h = (event && event.headers) || {};
  const id = String(h['x-device-id'] || '').trim();
  if (!id) return false;
  const r = await blobGet(store(USERS), 'device:' + id);
  return !!(r.ok && r.data && r.data.status === 'approved');
}
function stmtPerm(member) {
  if (member && member.admin) return 'do';
  const v = member && member.perms && member.perms.stmt;
  return (v === 'do' || v === 'view') ? v : 'hide';
}
function vehPerm(member) {   // gw-data permOf('vehicles')와 같은 규칙 — veh는 기본 숨김 표(PERM_CLOSED)에 없어 값 없으면 보기
  if (member && member.admin) return 'do';
  const v = member && member.perms && member.perms.veh;
  return (v === 'do' || v === 'view' || v === 'hide') ? v : 'view';
}
function parseBody(event) {   // gw-data parseBody와 같은 꼴(앱 gwCall이 1MB 넘는 본문을 gzip으로 보낼 때) + 푼 크기 상한
  const h = (event && event.headers) || {};
  const enc = String(h['x-gw-enc'] || h['X-GW-Enc'] || '').toLowerCase();
  let txt = event.body || '';
  if (enc === 'gzip') txt = zlib.gunzipSync(Buffer.from(txt, event.isBase64Encoded ? 'base64' : 'binary'), { maxOutputLength: GZ_MAX_OUT }).toString('utf8');
  else if (event.isBase64Encoded) txt = Buffer.from(txt, 'base64').toString('utf8');
  return JSON.parse(txt || '{}');
}
// 없는 키 = { ok:true, data:null }. 실 Blobs는 없는 키를 ok·null로 주고, 저장 모의(servertest)는 NOT_FOUND(ok:false)로 준다 — gw-data 학습·서류함 읽기와 같은 꼴로 둘 다 '없음'.
// 그 밖의 실패(STORAGE_READ_FAILED 등)는 실패 그대로 — 빈 문서로 위조해 덮어쓰지 않게.
async function getOpt(st, key) {
  const r = await blobGet(st, key);
  if (!r.ok && r.code === 'NOT_FOUND') return { ok: true, data: null };
  return r;
}
async function audit(c, op, id, t) {
  try { await appendAudit({ ts: Date.now(), by: c.member.name, bid: c.member.id, col: 'stmt', ev: [{ op: op, id: id, t: String(t || '').slice(0, 300) }] }); return true; } catch (e) { return false; }
}
function tail4(s) { return '…' + (S.plateLast4(s) || '?'); }   // 감사 글의 번호·차량 id는 끝 4자리만

// ---- 차량 목록(읽기만) ----
async function vehRead(st) {
  const r = await getOpt(st, VEH_KEY);
  if (!r.ok) return { ok: false, code: r.code || 'STORAGE_READ_FAILED' };
  return { ok: true, ix: S.vehIndex((r.data && Array.isArray(r.data.items)) ? r.data.items : []) };
}
function vehKnown(ix, id) { return id === S.VEH_COMMON || id === S.VEH_OTHER || !!ix.ids[id]; }   // 29-C343 기타차 '_other'도 줄 차량 값으로 받음

// ---- 거래처 목록 ----
// { ok, vendors, at, by, stored } — 읽기 실패·깨진 저장값은 ok:false(시드로 덮어 그리지 않게). 저장 전 = 시드(at 0)
async function cfgRead(st) {
  const r = await getOpt(st, CFG_KEY);
  if (!r.ok) return { ok: false, code: r.code || 'STORAGE_READ_FAILED' };
  if (r.data === null || r.data === undefined) return { ok: true, vendors: S.seedVendors(), at: 0, by: '', stored: false };
  const c = (typeof r.data === 'object' && !Array.isArray(r.data)) ? S.cleanVendors(r.data.vendors) : { code: 'CFG_INVALID' };
  if (!c.v) return { ok: false, code: 'CFG_INVALID' };
  return { ok: true, vendors: c.v, at: Number(r.data.updated_at) || 0, by: String(r.data.updated_by || ''), stored: true };
}
function vendorOf(cfg, vk) { for (const v of cfg.vendors) if (v.vk === vk) return v; return null; }
function cfgOut(cfg, R) {
  return jr(200, { status: 'OK', vendors: cfg.vendors, updated_at: cfg.at, updated_by: cfg.by, seeded: !cfg.stored,
    kinds: S.KIND_LABEL, uses: S.USE_LABEL, tire_acts: S.TIRE_ACT_LABEL, request_id: R });
}
async function handleCfgGet(st, c, d, R) {
  const cfg = await cfgRead(st);
  if (!cfg.ok) return fail(cfg.code, R);
  return cfgOut(cfg, R);
}
// 있던 거래처: 지우기 금지(지난달 문서 키가 가리킴 — active:false로 끔) · 묶음(차량/용구) 바꾸기 금지(지난 문서 판정·전달처가 바뀜 — 새 거래처로) · 이름 바꾸면 감사에 'a→b'
async function handleCfgSet(st, c, d, R) {
  const nv = S.cleanVendors(d.vendors);
  if (!nv.v) return bad(nv.code, R);
  const cur = await cfgRead(st);
  if (!cur.ok) return fail('CFG_READ_FAILED', R);   // 읽기 실패 위에 쓰면 거래처 목록이 사라진다 — 거부
  if (d.base === undefined || Number(d.base) !== cur.at) return stale(R);
  const nk = S.dict(); nv.v.forEach(function (v) { nk[v.vk] = v; });
  if (cur.vendors.some(function (v) { return !nk[v.vk]; })) return bad('VENDOR_REMOVED', R);
  if (cur.vendors.some(function (v) { return nk[v.vk].group !== v.group; })) return bad('GROUP_LOCKED', R);
  if (JSON.stringify(cur.vendors) === JSON.stringify(nv.v)) return bad('NO_CHANGE', R);
  const doc = { schema: 1, vendors: nv.v, prev: cur.stored ? { vendors: cur.vendors, updated_at: cur.at, updated_by: cur.by } : null,
    updated_at: Math.max(Date.now(), cur.at + 1), updated_by: c.member.id };
  const w = await blobSet(st, CFG_KEY, doc);
  if (!w.ok) return fail(w.code, R);
  const ck = S.dict(); cur.vendors.forEach(function (v) { ck[v.vk] = v; });
  const added = nv.v.filter(function (v) { return !ck[v.vk]; }).map(function (v) { return v.vk + ' ' + v.name; });
  const off = nv.v.filter(function (v) { return ck[v.vk] && ck[v.vk].active && !v.active; }).map(function (v) { return v.vk; });
  const on = nv.v.filter(function (v) { return ck[v.vk] && !ck[v.vk].active && v.active; }).map(function (v) { return v.vk; });
  const ren = nv.v.filter(function (v) { return ck[v.vk] && ck[v.vk].name !== v.name; }).map(function (v) { return v.vk + ' ' + ck[v.vk].name + '→' + v.name; });
  const other = nv.v.filter(function (v) { const o = ck[v.vk]; return o && (o.kind !== v.kind || o.basis !== v.basis || o.carry !== v.carry || JSON.stringify(o.hint) !== JSON.stringify(v.hint)); }).map(function (v) { return v.vk; });
  await audit(c, '명세서거래처', CFG_KEY, '거래처 ' + nv.v.length + '곳' + (added.length ? ' · 더함 ' + added.join(', ') : '') + (off.length ? ' · 끔 ' + off.join(',') : '') + (on.length ? ' · 켬 ' + on.join(',') : '')
    + (ren.length ? ' · 이름 ' + ren.join(', ') : '') + (other.length ? ' · 기본값 ' + other.join(',') : ''));
  return cfgOut({ vendors: nv.v, at: doc.updated_at, by: doc.updated_by, stored: true }, R);
}

// ---- 거래처·월 문서 ----
// { ok, doc|null, at } — 읽기 실패·깨진 값은 ok:false(빈 문서로 위조해 덮지 않게)
async function docRead(st, ym, vk) {
  const r = await getOpt(st, docKey(ym, vk));
  if (!r.ok) return { ok: false, code: r.code || 'STORAGE_READ_FAILED' };
  if (r.data === null || r.data === undefined) return { ok: true, doc: null, at: 0 };
  if (typeof r.data !== 'object' || Array.isArray(r.data) || !Array.isArray(r.data.rows)) return { ok: false, code: 'DOC_INVALID' };
  return { ok: true, doc: r.data, at: Number(r.data.updated_at) || 0 };
}
// 색인 — 없으면 빈 색인, 깨진 값이면 ok:false(빈 달로 그리거나 한 줄로 덮지 않게 — stmt_reindex가 다시 만듦)
async function idxRead(st, ym) {
  const r = await getOpt(st, idxKey(ym));
  if (!r.ok) return { ok: false, code: r.code || 'STORAGE_READ_FAILED' };
  if (r.data === null || r.data === undefined) return { ok: true, doc: { schema: 1, ym: ym, vendors: {} } };
  if (typeof r.data !== 'object' || Array.isArray(r.data) || !r.data.vendors || typeof r.data.vendors !== 'object' || Array.isArray(r.data.vendors)) return { ok: false, code: 'IDX_INVALID' };
  return { ok: true, doc: r.data };
}
// 문서 저장 뒤 색인 한 줄 — 쓴 뒤 다시 읽어 내 줄(at)이 남았는지 확인(두 거래처 거의 동시 저장 때 마지막 쓰기가 다른 줄을 옛 값으로 덮는 경합을 알림).
// 실패·어긋남이면 false — 문서 저장은 끝난 일, 앱이 stmt_reindex로 다시 만든다
async function idxPut(st, ym, vk, doc, chk) {
  try {
    const ix = await idxRead(st, ym);
    if (!ix.ok) return false;
    ix.doc.vendors[vk] = S.vendorSummary(doc, chk);
    ix.doc.updated_at = Date.now();
    const w = await blobSet(st, idxKey(ym), ix.doc);
    if (!w.ok) return false;
    const back = await idxRead(st, ym);
    return !!(back.ok && back.doc.vendors[vk] && back.doc.vendors[vk].at === doc.updated_at);
  } catch (e) { return false; }
}
// 여러 문서 색인 한 번에(29 판⑤ stmt_sent — 곳마다 읽기·쓰기·다시 읽기를 한 번으로) · 쓴 뒤 다시 읽어 내 줄(at)들이 남았는지 확인 — 어긋나면 false(앱이 stmt_reindex)
async function idxPutMany(st, ym, list) {
  try {
    const ix = await idxRead(st, ym);
    if (!ix.ok) return false;
    list.forEach(function (x) { ix.doc.vendors[x.vk] = S.vendorSummary(x.doc, x.chk); });
    ix.doc.updated_at = Date.now();
    const w = await blobSet(st, idxKey(ym), ix.doc);
    if (!w.ok) return false;
    const back = await idxRead(st, ym);
    return !!(back.ok && list.every(function (x) { return back.doc.vendors[x.vk] && back.doc.vendors[x.vk].at === x.doc.updated_at; }));
  } catch (e) { return false; }
}
function ymVk(d, R) {
  if (typeof d.ym !== 'string' || !S.RE_YM.test(d.ym)) return { res: bad('BAD_YM', R) };
  if (typeof d.vk !== 'string' || !S.RE_VK.test(d.vk)) return { res: bad('BAD_VK', R) };
  return { ym: d.ym, vk: d.vk };
}
async function handleMonth(st, c, d, R) {
  if (typeof d.ym !== 'string' || !S.RE_YM.test(d.ym)) return bad('BAD_YM', R);
  const [cfg, ix] = await Promise.all([cfgRead(st), idxRead(st, d.ym)]);
  if (!cfg.ok) return fail(cfg.code, R);
  if (!ix.ok) return fail(ix.code, R);
  return jr(200, { status: 'OK', ym: d.ym, vendors: ix.doc.vendors, idx_at: Number(ix.doc.updated_at) || 0, cfg: cfg.vendors, cfg_at: cfg.at, request_id: R });
}
async function handleGet(st, c, d, R) {
  const k = ymVk(d, R); if (k.res) return k.res;
  const cfg = await cfgRead(st);
  if (!cfg.ok) return fail(cfg.code, R);
  const v = vendorOf(cfg, k.vk);
  if (!v) return bad('UNKNOWN_VENDOR', R);
  const cur = await docRead(st, k.ym, k.vk);
  if (!cur.ok) return fail(cur.code, R);
  return jr(200, { status: 'OK', vendor: v, doc: cur.doc, checks: cur.doc ? S.checkDoc(cur.doc, v) : null, request_id: R });
}
// 저장 — 낙관락(base = 저장된 updated_at, 새 문서는 0) · 줄·계산서·잔액·차량 소계 정리 · 차량 id는 차량 목록에 있는 것만 · 서버가 검산을 다시 셈
//   status를 빼면 지금 상태 그대로(새 문서는 doing). 확정(done)·전달(sent)은 검산 통과만(v2 §3-1) — 확정된 문서를 검산 실패 판으로 바꾸려면 status:'doing'을 명시(확정 풀기 = 기록 reopen)
//   draft_rows: 앱이 판독·자동 대조로 처음 채운 판 — 작성 중 저장에서만 받는다(확정 요청·확정된 문서에서 초안을 바꾸면 간극이 0으로 숨는다 — 11/10 검토 7). 문서에 초안이 있으면 redraft:true(다시 읽은 파일)
//   간극 기록: 확정으로 들어갈 때와 확정 상태에서 줄이 바뀔 때마다 1줄(값 없이 칸 수만)
async function handleSave(st, c, d, R) {
  const k = ymVk(d, R); if (k.res) return k.res;
  const cfg = await cfgRead(st);
  if (!cfg.ok) return fail(cfg.code, R);
  const v = vendorOf(cfg, k.vk);
  if (!v) return bad('UNKNOWN_VENDOR', R);
  const rows = S.cleanRows(d.rows, k.ym, false);
  if (!rows.rows) return bad(rows.code, R, rows.at !== undefined ? { at: rows.at } : null);
  const inv = S.cleanInv(d.inv); if (inv.code) return bad(inv.code, R);
  const carry = S.cleanCarry(d.carry); if (carry.code) return bad(carry.code, R);
  const vsub = S.cleanVsub(d.vsub); if (vsub.code) return bad(vsub.code, R);
  const src = S.cleanSrc(d.src); if (src.code) return bad(src.code, R);
  const stated = S.money(d.stated, true);
  if (stated === undefined) return bad('BAD_STATED', R);
  const basis = (d.basis === undefined || d.basis === null) ? v.basis : d.basis;
  if (S.BASES.indexOf(basis) < 0) return bad('BAD_BASIS', R);
  if (d.status !== undefined && d.status !== null && S.STATUSES.indexOf(d.status) < 0) return bad('BAD_STATUS', R);
  let draftIn = null;
  if (d.draft_rows !== undefined && d.draft_rows !== null) {
    const dr = S.cleanRows(d.draft_rows, k.ym, true);
    if (!dr.rows) return bad('DRAFT_' + dr.code, R, dr.at !== undefined ? { at: dr.at } : null);
    draftIn = dr.rows;
  }
  const vr = await vehRead(st);
  if (!vr.ok) return fail('VEH_READ_FAILED', R);
  const unknown = rows.rows.concat(draftIn || []).map(function (x) { return x.veh; }).concat(vsub.v ? Object.keys(vsub.v) : [])
    .filter(function (id) { return id && !vehKnown(vr.ix, id); });
  if (unknown.length) return bad('UNKNOWN_VEH', R);
  const cur = await docRead(st, k.ym, k.vk);
  if (!cur.ok) return fail('DOC_READ_FAILED', R);   // 읽기 실패 위에 쓰면 그 달 그 거래처 줄이 사라진다 — 거부
  if (d.base === undefined || Number(d.base) !== cur.at) return stale(R);
  const wasFinal = !!(cur.doc && S.FINAL[cur.doc.status]);
  const status = (d.status === undefined || d.status === null) ? (cur.doc ? cur.doc.status : 'doing') : d.status;
  // 29 판⑤ 검토: 전달함(sent) 문서는 [확정 풀기](status 'doing') 없이 줄·금액을 못 고친다 — 사장님 결재 카드·결제 지시에 간 금액과 문서가 말없이 어긋나지 않게(같은 판 다시 저장은 받음)
  if (cur.doc && cur.doc.status === 'sent' && status === 'sent') {
    const sig = function (o) { return JSON.stringify([o.rows, o.inv || null, (o.stated === undefined ? null : o.stated), o.carry || null, o.vsub || null, o.basis]); };
    if (sig(cur.doc) !== sig({ rows: rows.rows, inv: inv.v, stated: stated, carry: carry.v, vsub: vsub.v, basis: basis })) return bad('SENT_LOCKED', R);
  }
  let draft = cur.doc ? (cur.doc.draft || null) : null;
  if (draftIn) {
    if (S.FINAL[status] || wasFinal) return bad('DRAFT_ON_FINAL', R);
    if (draft && d.redraft !== true) return bad('DRAFT_EXISTS', R);
    const how = {}; draftIn.forEach(function (x) { how[x.how] = (how[x.how] || 0) + 1; });
    draft = { rows: draftIn, at: Date.now(), by: c.member.id, how: how };
  }
  const now = Math.max(Date.now(), cur.at + 1);
  // 전달 기록(29 판⑤): 전달함으로 남는 동안만 이어 감 — 상세 [전달함](확정 판 그대로)으로 처음 전달하면 via 'manual'. 확정을 풀거나(doing) 확정으로 내리면 지움
  const sent = status !== 'sent' ? null : ((cur.doc && cur.doc.status === 'sent' && cur.doc.sent) ? cur.doc.sent : { at: now, by: c.member.id, via: 'manual', ref: '' });
  const doc = { schema: 1, ym: k.ym, vk: k.vk, group: (cur.doc && cur.doc.group) || v.group, basis: basis, src: src.v, inv: inv.v, stated: stated, carry: carry.v, vsub: vsub.v, rows: rows.rows,
    draft: draft, status: status, sent: sent, updated_at: now, updated_by: c.member.id,
    prev: cur.doc ? { rows: cur.doc.rows, status: cur.doc.status, basis: cur.doc.basis, src: cur.doc.src || [], inv: cur.doc.inv || null, stated: (cur.doc.stated === undefined ? null : cur.doc.stated),
      carry: cur.doc.carry || null, vsub: cur.doc.vsub || null, draft: cur.doc.draft || null, sent: cur.doc.sent || null, updated_at: cur.at, updated_by: String(cur.doc.updated_by || '') } : null };
  const chk = S.checkDoc(doc, v);
  if (S.FINAL[status] && !chk.ok) return bad('NOT_BALANCED', R, { checks: chk });   // 검산 통과 전 확정·전달 금지(v2 §3-1)
  doc.checks = { ok: chk.ok, bad: chk.bad.length, issues: chk.issues };
  const w = await blobSet(st, docKey(k.ym, k.vk), doc);
  if (!w.ok) return fail(w.code, R);
  const idxOk = await idxPut(st, k.ym, k.vk, doc, chk);
  let gapOk = null;
  const rowsChanged = !cur.doc || JSON.stringify(cur.doc.rows) !== JSON.stringify(doc.rows);
  if (S.FINAL[status] && draft && (!wasFinal || rowsChanged)) {
    const g = S.gapCount(draft.rows, doc.rows);
    gapOk = await clogPut(st, k.ym, { ts: Date.now(), by: c.member.id, op: 'final', vk: k.vk, filled: g.filled, changed: g.changed, rows: g.rows });
  } else if (wasFinal && !S.FINAL[status]) {
    gapOk = await clogPut(st, k.ym, { ts: Date.now(), by: c.member.id, op: 'reopen', vk: k.vk });
  }
  await audit(c, '명세서저장', docKey(k.ym, k.vk), v.name + ' ' + k.ym + ' 줄 ' + doc.rows.length + '건 · ' + status + (chk.ok ? ' · 검산 통과' : ' · 붉은 ' + (chk.bad.length + chk.issues.length)));
  // 29 판⑥ 첨부 원본으로 채운 뒤 저장 = 그 원본에 '채움' 표시(다음에 상세를 열 때 다시 자동으로 채우지 않게) — 실패해도 저장은 끝난 일
  // 29 C328(C238 F): 표시 읽기·쓰기 결과를 봄 — 못 남긴 원본 수를 응답에 실음(applied_failed · 명세 저장 자체는 성공이라 200 그대로 · 화면 글 무변)
  let appliedFailed = 0;
  if (Array.isArray(d.drop_ids)) {
    for (const id of d.drop_ids.slice(0, DROP_MAX)) {   // 29 판⑩: 10 → 한 달 첨부 상한(쿠팡 주문이 10통을 넘으면 11번째부터 '채움'이 안 남아 다시 덧붙던 길)
      if (!RE_JOB.test(String(id))) continue;
      try {
        const g = await getOpt(st, dropKey(k.ym, id));
        if (!g.ok) { appliedFailed++; continue; }
        if (g.data && g.data.vk === k.vk && !g.data.applied) { g.data.applied = now; const wa = await blobSet(st, dropKey(k.ym, id), g.data); if (!wa || !wa.ok) appliedFailed++; }
      } catch (e) { appliedFailed++; }
    }
  }
  const out = { status: 'OK', doc: doc, checks: chk, idx: idxOk, gap: gapOk, request_id: R };
  if (appliedFailed) out.applied_failed = appliedFailed;
  return jr(200, out);
}
// 간극 기록 한 줄 — 깨진 기록은 덮지 않고 false(손댄 흔적을 새 체인으로 지우지 않게) · 쓴 뒤 다시 읽어 내 줄이 남았는지 확인, 동시 확정으로 빠졌으면 한 번 다시 붙임
async function clogPut(st, ym, entry) {
  try {
    for (let i = 0; i < 2; i++) {
      const r = await getOpt(st, clogKey(ym));
      if (!r.ok) return false;
      if (r.data !== null && r.data !== undefined && (typeof r.data !== 'object' || !Array.isArray(r.data.items))) return false;
      const doc = r.data ? { schema: 1, items: r.data.items, head: r.data.head || '' } : { schema: 1, items: [], head: '' };
      DONEIF.clogAppend(doc, entry);
      const h = doc.head;
      doc.updated_at = Date.now();
      const w = await blobSet(st, clogKey(ym), doc);
      if (!w.ok) return false;
      const back = await getOpt(st, clogKey(ym));
      if (back.ok && back.data && Array.isArray(back.data.items) && back.data.items.some(function (x) { return x && x.h === h; })) return true;
    }
    return false;
  } catch (e) { return false; }
}
// 한 판 되돌리기(직전 저장 판으로 — 초안·차량 소계까지) — 낙관락 · 되돌린 판의 검산을 다시 세어 통과 못 하면 상태는 작성 중으로(확정이 풀리면 기록 reopen)
async function handleRevert(st, c, d, R) {
  const k = ymVk(d, R); if (k.res) return k.res;
  const cfg = await cfgRead(st);
  if (!cfg.ok) return fail(cfg.code, R);
  const v = vendorOf(cfg, k.vk);
  if (!v) return bad('UNKNOWN_VENDOR', R);
  const cur = await docRead(st, k.ym, k.vk);
  if (!cur.ok) return fail('DOC_READ_FAILED', R);
  if (d.base === undefined || Number(d.base) !== cur.at) return stale(R);
  if (!cur.doc || !cur.doc.prev) return bad('NO_PREV', R);
  const p = cur.doc.prev;
  const doc = Object.assign({}, cur.doc, { rows: p.rows || [], status: p.status || 'doing', basis: p.basis || v.basis, src: p.src || [], inv: p.inv || null, stated: (p.stated === undefined ? null : p.stated),
    carry: p.carry || null, vsub: p.vsub || null, draft: (p.draft !== undefined ? p.draft : cur.doc.draft) || null, prev: null, updated_at: Math.max(Date.now(), cur.at + 1), updated_by: c.member.id });
  const chk = S.checkDoc(doc, v);
  if (!chk.ok && doc.status !== 'doing') doc.status = 'doing';
  doc.sent = doc.status !== 'sent' ? null : (p.sent || { at: doc.updated_at, by: c.member.id, via: 'manual', ref: '' });   // 29 판⑤: 전달함을 되돌리면(→ 확정) 전달 기록도 지움
  doc.checks = { ok: chk.ok, bad: chk.bad.length, issues: chk.issues };
  const w = await blobSet(st, docKey(k.ym, k.vk), doc);
  if (!w.ok) return fail(w.code, R);
  const idxOk = await idxPut(st, k.ym, k.vk, doc, chk);
  let gapOk = null;
  if (S.FINAL[cur.doc.status] && !S.FINAL[doc.status]) gapOk = await clogPut(st, k.ym, { ts: Date.now(), by: c.member.id, op: 'reopen', vk: k.vk });
  await audit(c, '명세서되돌리기', docKey(k.ym, k.vk), v.name + ' ' + k.ym + ' 줄 ' + doc.rows.length + '건 · ' + doc.status);
  return jr(200, { status: 'OK', doc: doc, checks: chk, idx: idxOk, gap: gapOk, request_id: R });
}
// 29 판⑤ 전달함 표시(여러 곳 한꺼번에) — 확정(done)·검산 통과 문서를 'sent'로. 줄·금액은 그대로(상태·전달 기록만 바뀜).
//   group veh = 앱이 이 뒤 결재 '월말명세서'를 올림(via 'appr', ref 'stmt:달:veh') / tool = 앱이 나수진 주임 담당 결제 지시를 만듦(via 'task', ref 지시 id)
//   전부 맞아야 쓴다: 거래처가 그 묶음, 문서가 있고 확정·검산 통과, base(앱이 보고 글을 만든 판의 updated_at)가 지금과 같음 — 한 곳이라도 어긋나면 아무것도 안 씀(보고 글과 '전달함'이 어긋나지 않게)
//   prev에 확정 판을 남긴다 — 상세 [되돌리기]가 '전달함'을 확정으로 되돌림.
//   쓰기는 곳마다 직전에 다시 읽어 검사 때 판과 같은지 본다(조건부 쓰기가 없어 그 사이 다른 저장을 덮지 않게 창을 좁힘 — 덧대기) — 어긋나거나 쓰기 실패면 거기서 멈춤:
//   하나도 못 썼으면 409 STMT_STALE·그 코드, 몇 곳 썼으면 PARTIAL_WRITE(cause·곳별 결과) — 앱은 달을 다시 읽고, 보고·지시가 빠진 전달함은 보고·결제 줄이 알려 다시 만든다. 색인은 끝에 한 번(idx)
const SENT_VIA = { appr: '결재 상신', task: '결제 지시' };
const SENT_MAX = 40;   // 거래처 목록 상한(cleanVendors 1~40곳)과 같게
async function handleSent(st, c, d, R) {
  if (typeof d.ym !== 'string' || !S.RE_YM.test(d.ym)) return bad('BAD_YM', R);
  if (d.group !== 'veh' && d.group !== 'tool') return bad('BAD_GROUP', R);
  if (!Object.prototype.hasOwnProperty.call(SENT_VIA, d.via) || (d.group === 'veh') !== (d.via === 'appr')) return bad('BAD_VIA', R);   // 차량 = 결재 상신 · 작업용구 = 결제 지시
  // ref = 차량은 그 달 보고 결재 ref 그대로(gw-data approval_create의 'stmt:달:veh'), 작업용구는 앱이 만들 지시 id(genId('t') 꼴)
  const ref = d.ref;
  if (typeof ref !== 'string' || (d.group === 'veh' ? ref !== 'stmt:' + d.ym + ':veh' : !/^t[0-9a-z]{6,40}$/.test(ref))) return bad('BAD_REF', R);
  if (!Array.isArray(d.items) || !d.items.length || d.items.length > SENT_MAX) return bad('BAD_ITEMS', R);
  const seen = Object.create(null);
  for (const it of d.items) {
    if (!it || typeof it !== 'object' || Array.isArray(it) || typeof it.vk !== 'string' || !S.RE_VK.test(it.vk) || seen[it.vk] || typeof it.base !== 'number' || !isFinite(it.base)) return bad('BAD_ITEMS', R);
    seen[it.vk] = 1;
  }
  const cfg = await cfgRead(st);
  if (!cfg.ok) return fail(cfg.code, R);
  const cur = [];
  for (const it of d.items) {
    const v = vendorOf(cfg, it.vk);
    if (!v) return bad('UNKNOWN_VENDOR', R, { vk: it.vk });
    const r = await docRead(st, d.ym, it.vk);
    if (!r.ok) return fail('DOC_READ_FAILED', R);
    if (!r.doc) return bad('NO_DOC', R, { vk: it.vk });
    if ((r.doc.group || v.group) !== d.group) return bad('GROUP_MISMATCH', R, { vk: it.vk });
    if (Number(it.base) !== r.at) return jr(409, { status: 'CONFLICT', error_code: 'STMT_STALE', vk: it.vk, request_id: R });
    if (r.doc.status !== 'done') return bad('NOT_DONE', R, { vk: it.vk });
    const chk = S.checkDoc(r.doc, v);
    if (!chk.ok) return bad('NOT_BALANCED', R, { vk: it.vk });
    cur.push({ vk: it.vk, v: v, doc: r.doc, at: r.at, chk: chk });
  }
  const out = [], done = [], t0 = Date.now();
  let stop = null;
  for (const x of cur) {
    const r2 = await docRead(st, d.ym, x.vk);   // 쓰기 직전 다시 읽기 — 검사 뒤 다른 저장이 끼었으면 멈춤
    if (!r2.ok) { stop = { vk: x.vk, code: 'DOC_READ_FAILED' }; break; }
    if (!r2.doc || r2.at !== x.at || r2.doc.status !== 'done') { stop = { vk: x.vk, code: 'STMT_STALE' }; break; }
    const p = r2.doc, now = Math.max(t0, x.at + 1);
    const doc = Object.assign({}, p, { status: 'sent', sent: { at: now, by: c.member.id, via: d.via, ref: ref }, updated_at: now, updated_by: c.member.id,
      checks: { ok: x.chk.ok, bad: x.chk.bad.length, issues: x.chk.issues },
      prev: { rows: p.rows, status: p.status, basis: p.basis, src: p.src || [], inv: p.inv || null, stated: (p.stated === undefined ? null : p.stated),
        carry: p.carry || null, vsub: p.vsub || null, draft: p.draft || null, sent: p.sent || null, updated_at: x.at, updated_by: String(p.updated_by || '') } });
    const w = await blobSet(st, docKey(d.ym, x.vk), doc);
    if (!w.ok) { stop = { vk: x.vk, code: w.code || 'STORAGE_WRITE_FAILED' }; break; }
    out.push({ vk: x.vk, ok: true, at: now }); done.push({ vk: x.vk, v: x.v, doc: doc, chk: x.chk });
  }
  const idxOk = done.length ? await idxPutMany(st, d.ym, done) : null;
  if (done.length) await audit(c, '명세서전달', 'stmt:' + d.ym + ':' + d.group, (d.group === 'veh' ? '차량' : '작업용구') + ' ' + d.ym + ' 전달함 ' + done.length + '/' + cur.length + '곳 · ' + SENT_VIA[d.via] + ' · '
    + done.map(function (x) { return x.v.name; }).join('·').slice(0, 120));
  if (stop) {
    const stale = stop.code === 'STMT_STALE';
    return jr(stale ? 409 : 500, { status: stale ? 'CONFLICT' : 'ERROR', error_code: done.length ? 'PARTIAL_WRITE' : stop.code, cause: stop.code, vk: stop.vk, items: out, idx: idxOk, request_id: R });
  }
  return jr(200, { status: 'OK', items: out, idx: idxOk, request_id: R });
}
// 그 달 문서 목록(접두어로 거르고 거래처 키 꼴만) — 모의 blobList는 접두어를 무시하므로 여기서도 거른다
async function monthDocs(st, ym, cfg) {
  const pre = 'stmt:' + ym + ':';
  const ls = await blobList(st, pre);
  if (!ls.ok) return { ok: false, code: ls.code };
  const out = [];
  for (const key of ls.keys) {
    if (typeof key !== 'string' || key.indexOf(pre) !== 0) continue;
    const vk = key.slice(pre.length);
    if (!S.RE_VK.test(vk)) continue;
    const v = vendorOf(cfg, vk);
    if (!v) continue;
    const cur = await docRead(st, ym, vk);
    if (!cur.ok) return { ok: false, code: 'DOC_READ_FAILED' };   // 한 곳이라도 못 읽으면 반쪽 결과를 쓰지 않는다
    if (cur.doc) out.push({ vk: vk, v: v, doc: cur.doc });
  }
  return { ok: true, docs: out };
}
// 월 색인 다시 만들기(파생 자료 — 응답 idx:false·IDX_INVALID 때 앱이 부름)
async function handleReindex(st, c, d, R) {
  if (typeof d.ym !== 'string' || !S.RE_YM.test(d.ym)) return bad('BAD_YM', R);
  const cfg = await cfgRead(st);
  if (!cfg.ok) return fail(cfg.code, R);
  const md = await monthDocs(st, d.ym, cfg);
  if (!md.ok) return fail(md.code, R);
  const vendors = {};
  md.docs.forEach(function (x) { vendors[x.vk] = S.vendorSummary(x.doc, S.checkDoc(x.doc, x.v)); });
  const doc = { schema: 1, ym: d.ym, vendors: vendors, updated_at: Date.now() };
  const w = await blobSet(st, idxKey(d.ym), doc);
  if (!w.ok) return fail(w.code, R);
  return jr(200, { status: 'OK', ym: d.ym, vendors: vendors, idx_at: doc.updated_at, request_id: R });
}
// 차량 하나의 달별 이력(차량 탭 상세 — v2 ⓒ) — 색인만 읽는다(줄 값 없이 종류별 건수·부가세 포함 금액). 합 = 확정·검산 통과 거래처만, 작성 중은 pending
async function handleVeh(st, c, d, R) {
  if (!S.okVeh(d.veh)) return bad('BAD_VEH', R);
  const n = (d.n === undefined) ? 12 : d.n;
  if (!Number.isInteger(n) || n < 1 || n > 24) return bad('BAD_N', R);
  const to = (d.to === undefined) ? S.kstYm() : d.to;
  if (typeof to !== 'string' || !S.RE_YM.test(to)) return bad('BAD_YM', R);
  const yms = []; for (let i = 0; i < n; i++) yms.push(S.ymShift(to, -i));
  const reads = await Promise.all(yms.map(function (ym) { return idxRead(st, ym).then(function (x) { return { ym: ym, ok: x.ok, doc: x.doc }; }); }));
  const failed = reads.filter(function (x) { return !x.ok; }).map(function (x) { return x.ym; });
  const months = S.vehMonths(reads.filter(function (x) { return x.ok; }), d.veh);
  // 29 판⑤ 차량 탭 칸에 거래처 이름(색인엔 vk만) — 목록 읽기 실패면 이름 없이(vk로 보임)
  const cfg = await cfgRead(st), names = {};
  if (cfg.ok) months.forEach(function (m) { m.vendors.concat(m.pending).forEach(function (vk) { const v = vendorOf(cfg, vk); if (v) names[vk] = v.name; }); });
  return jr(200, { status: 'OK', veh: d.veh, months: months, names: names, failed: failed, request_id: R });
}

// ---- 차량 별칭 사전 ----
async function aliasRead(st) {
  const r = await getOpt(st, ALIAS_KEY);
  if (!r.ok) return { ok: false, code: r.code || 'STORAGE_READ_FAILED' };
  if (r.data === null || r.data === undefined) return { ok: true, map: {}, at: 0 };
  if (typeof r.data !== 'object' || !r.data.map || typeof r.data.map !== 'object' || Array.isArray(r.data.map)) return { ok: false, code: 'ALIAS_INVALID' };
  return { ok: true, map: r.data.map, at: Number(r.data.updated_at) || 0 };
}
async function handleAliasGet(st, c, d, R) {
  const a = await aliasRead(st);
  if (!a.ok) return fail(a.code, R);
  return jr(200, { status: 'OK', map: a.map, updated_at: a.at, request_id: R });
}
async function handleAliasSet(st, c, d, R) {
  if (typeof d.raw !== 'string' || d.raw.length > 40) return bad('BAD_RAW', R);
  const key = S.normPlate(d.raw);
  if (!key || S.piiScan(d.raw)) return bad('BAD_RAW', R);
  const veh = (d.veh === undefined || d.veh === null) ? '' : d.veh;
  if (veh !== '' && !S.okVeh(veh)) return bad('BAD_VEH', R);
  if (veh !== '' && veh !== S.VEH_OTHER) {   // 29-C343 기타차 '_other'는 차량 목록과 무관하게 받음(사람이 기타차로 고른 번호 글 → 다음 달부터 저절로 기타차)
    const vr = await vehRead(st);
    if (!vr.ok) return fail('VEH_READ_FAILED', R);
    if (veh === S.VEH_COMMON || !vr.ix.ids[veh]) return bad('UNKNOWN_VEH', R);   // 별칭은 실제 차량·기타차로만(공용 '_common'은 줄에서 고름)
  }
  const cur = await aliasRead(st);
  if (!cur.ok) return fail('ALIAS_READ_FAILED', R);
  if (d.base === undefined || Number(d.base) !== cur.at) return stale(R);
  const map = Object.assign(S.dict(), cur.map);
  const before = Object.prototype.hasOwnProperty.call(cur.map, key) ? cur.map[key] : '';
  if (before === veh) return bad('NO_CHANGE', R);
  if (veh === '') delete map[key]; else map[key] = veh;
  if (Object.keys(map).length > S.LIMIT.alias) return bad('ALIAS_FULL', R);
  const doc = { schema: 1, map: map, updated_at: Math.max(Date.now(), cur.at + 1), updated_by: c.member.id };
  const w = await blobSet(st, ALIAS_KEY, doc);
  if (!w.ok) return fail(w.code, R);
  await audit(c, '명세서차량별칭', ALIAS_KEY, tail4(key) + ' → ' + (veh === S.VEH_OTHER ? '기타차' : (veh ? '차량 ' + tail4(veh) : '(지움)')));   // 번호·차량 id는 끝 4자리만(id = 'v'+전체 번호)
  return jr(200, { status: 'OK', map: map, updated_at: doc.updated_at, request_id: R });
}

// ---- 차량 대조(명세서 번호 글 → 차량 목록 id) — 별칭 사전 → 현재 번호 → 옛 번호 → 끝 4자리 순, 여러 대·처음 보는 번호는 사람이 고름(v2 §3-2) ----
// 차량 목록은 읽기만(고치지 않음). 차량(veh) 보기 권한이 있어야 한다 — 고르기 목록 id가 'v'+등록 때 전체 번호라서(그 밖 칸은 끝 4자리·차종·자차/지입·상태만)
async function handleMatch(st, c, d, R) {
  if (vehPerm(c.member) === 'hide') return jr(403, { status: 'FORBIDDEN', error_code: 'NO_VEH_ACCESS', request_id: R });
  const raws = d.raws;
  if (!Array.isArray(raws) || raws.length > S.LIMIT.rows || raws.some(function (x) { return typeof x !== 'string' || x.length > 40; })) return bad('BAD_RAWS', R);
  const [vr, al] = await Promise.all([vehRead(st), aliasRead(st)]);
  if (!vr.ok) return fail(vr.code, R);
  if (!al.ok) return fail(al.code, R);
  return jr(200, { status: 'OK', matches: raws.map(function (r) { return Object.assign({ raw: r }, S.matchPlate(r, vr.ix, al.map)); }), vehicles: vr.ix.list, alias_at: al.at, request_id: R });
}

// ---- 간극 요약(월 1회 보고용 — v2 §8) — 문서(초안↔확정)에서 다시 센다(확정·전달 문서만). 기록(clog)은 체인 확인·줄 수만 ----
async function handleGap(st, c, d, R) {
  if (typeof d.ym !== 'string' || !S.RE_YM.test(d.ym)) return bad('BAD_YM', R);
  const cfg = await cfgRead(st);
  if (!cfg.ok) return fail(cfg.code, R);
  const md = await monthDocs(st, d.ym, cfg);
  if (!md.ok) return fail(md.code, R);
  const vendors = {};
  md.docs.forEach(function (x) {
    if (!S.FINAL[x.doc.status] || !x.doc.draft || !Array.isArray(x.doc.draft.rows)) return;
    const g = S.gapCount(x.doc.draft.rows, x.doc.rows);
    vendors[x.vk] = { at: x.doc.updated_at, filled: g.filled, changed: g.changed, rows: g.rows };
  });
  const r = await getOpt(st, clogKey(d.ym));
  if (!r.ok) return fail(r.code, R);
  let items = [], chain = true;
  if (r.data !== null && r.data !== undefined) {
    if (typeof r.data !== 'object' || !Array.isArray(r.data.items)) chain = false;
    else {
      items = r.data.items;
      let prev = '';   // gw-data conClogChainOk와 같은 식(끊김 = 누가 기록을 고쳤거나 잘림)
      for (const it of items) { const e = Object.assign({}, it); delete e.h; delete e.p; const h = crypto.createHash('sha256').update(prev + '|' + JSON.stringify(e)).digest('hex').slice(0, 16); if (!it || it.p !== prev || it.h !== h) { chain = false; break; } prev = it.h; }
      if (chain && prev !== (r.data.head || '')) chain = false;
    }
  }
  return jr(200, { status: 'OK', ym: d.ym, vendors: vendors, n: items.length, chain_ok: chain, request_id: R });
}

// ---- 29 판④ 원본 읽기(PM 11/14 '빠지는거 없이' · AI 판독 '배포 때 바로 켬') ----
// stmt_read {ym, vk, name, b64}: 파일 꼴을 알아보고 글자로 읽히는 것(국세청 보안 계산서 HTML·표준 XML·옛 엑셀·글자 PDF)은 바로 공통 꼴 결과를,
//   그림·스캔·모르는 HTML은 원본을 gw_files stmtsrc:<id>에 잠깐 맡기고 {job}을 준다 — 앱이 gw-stmt-read-background {id}를 부르고 stmt_read_status로 받는다(판독 뒤 원본은 지움).
//   저장은 하지 않는다 — 앱이 결과 줄을 초안(draft_rows)으로 stmt_save한다(사람이 보고 확정). 파일 이름·내용은 감사·로그에 남기지 않는다(꼴·줄 수만).
const READ_MAX = 4300000;   // 원본 바이트 상한(동기 함수 요청 6MB — base64 4/3배 + 다른 칸)
const RE_JOB = /^[a-f0-9]{24}$/;
const SRC_TTL = 30 * 60 * 1000, RES_TTL = 7 * 86400000;
// 맡긴 원본이 남는 길(앱이 배경 판독을 부르기 전에 닫힘·배경 함수 실패) — 새로 맡길 때 30분 넘은 원본·7일 넘은 결과를 지운다. 실패해도 읽기는 막지 않음.
async function readSweep() {
  try {
    const st = store(FILES), now = Date.now();
    const l = await blobList(st, 'stmtsrc:'), r = await blobList(st, 'stmtread:');
    const pick = (x, pre) => ((x.ok && x.keys) || []).filter(function (k) { return String(k).indexOf(pre) === 0; }).slice(0, 50);   // 접두어로 한 번 더(목록 구현이 접두어를 무시해도 다른 키를 안 지움)
    for (const k of pick(l, 'stmtsrc:')) { const g = await blobGet(st, k); if (g.ok && g.data && now - (Number(g.data.at) || 0) > SRC_TTL) await blobDelete(st, k); }
    for (const k of pick(r, 'stmtread:')) { const g = await blobGet(st, k); if (g.ok && g.data && now - (Number(g.data.ts) || 0) > RES_TTL) await blobDelete(st, k); }
  } catch (e) { /* 청소 실패는 읽기를 막지 않는다 */ }
}
async function handleRead(st, c, d, R) {
  if (!S.RE_YM.test(String(d.ym || '')) || !S.RE_VK.test(String(d.vk || ''))) return bad('BAD_REQUEST', R);
  const cfg = await cfgRead(st);
  if (!cfg.ok) return fail(cfg.code, R);
  const vendor = vendorOf(cfg, d.vk);
  if (!vendor) return bad('UNKNOWN_VENDOR', R);
  const name = typeof d.name === 'string' ? d.name.slice(0, 120) : '';
  if (typeof d.b64 !== 'string' || !d.b64) return bad('EMPTY_FILE', R);
  if (d.b64.length > Math.ceil(READ_MAX * 4 / 3) + 8) return bad('FILE_TOO_LARGE', R);
  const buf = Buffer.from(d.b64, 'base64');
  if (!buf.length) return bad('EMPTY_FILE', R);
  if (buf.length > READ_MAX) return bad('FILE_TOO_LARGE', R);
  const ctx = { ym: d.ym, vk: d.vk, vendor: { name: vendor.name, kind: vendor.kind, group: vendor.group, hint: vendor.hint } };
  let r;
  try { r = await RD.readFile(buf, name, ctx); } catch (e) { r = { ok: false, code: 'READ_FAILED' }; }
  if (!r.ok) return bad(r.code || 'READ_FAILED', R, r.why ? { why: String(r.why).slice(0, 120) } : null);
  if (!r.ai) {
    await audit(c, '명세서읽기', d.ym + ':' + d.vk, (r.result.src || '') + ' ' + r.result.rows.length + '줄');
    return jr(200, { status: 'OK', done: true, result: r.result, request_id: R });
  }
  await readSweep();
  const id = crypto.randomBytes(12).toString('hex');
  const w = await blobSet(store(FILES), 'stmtsrc:' + id, { bid: c.member.id, ym: d.ym, vk: d.vk, mode: r.ai, vendor: ctx.vendor, at: Date.now(), data: buf.toString('base64') });
  if (!w.ok) return fail(w.code || 'STORAGE_WRITE_FAILED', R);
  return jr(200, { status: 'OK', done: false, job: id, mode: r.ai, request_id: R });
}
async function handleReadStatus(st, c, d, R) {
  const id = String(d.job || '');
  if (!RE_JOB.test(id)) return bad('BAD_REQUEST', R);
  const r = await getOpt(store(FILES), 'stmtread:' + id);
  if (!r.ok) return fail(r.code, R);
  if (r.data) {
    if (r.data.bid !== c.member.id && !c.member.admin) return jr(403, { status: 'FORBIDDEN', error_code: 'NOT_OWNER', request_id: R });
    if (!r.data.ok) return jr(200, { status: 'OK', done: true, ok: false, code: r.data.code, request_id: R });
    return jr(200, { status: 'OK', done: true, ok: true, result: r.data.result, skipped: r.data.skipped || [], request_id: R });
  }
  const s = await getOpt(store(FILES), 'stmtsrc:' + id);
  if (!s.ok) return fail(s.code, R);
  if (!s.data) return jr(404, { status: 'NOT_FOUND', error_code: 'NO_JOB', request_id: R });
  if (s.data.bid !== c.member.id && !c.member.admin) return jr(403, { status: 'FORBIDDEN', error_code: 'NOT_OWNER', request_id: R });
  return jr(200, { status: 'OK', done: false, age: Date.now() - (Number(s.data.at) || 0), request_id: R });
}

// ---- 29 판⑥ 원본 첨부·한꺼번에 넣기(PM 11/14 18:2x '10월거는 전체 pdf파일로 첨부' · '드래그해서 넣는거 아니었냐' · ㄱ) ----
// 판④는 원본을 읽고 지웠다(판① 원칙) — PM이 원본을 첨부로 남기라 해서 바꿈. 넣은 파일은 모두 남는다:
//   gw_files stmtfile:<id>        원본 { ym, name, size, kind, by, at, data(base64) } — PC 첨부 백업(files_backup.py)에 들어감
//   gw_data  stmtdrop:<ym>:<id>   목록 한 줄 { id, ym, name, size, kind, sha, vk, how(name·content·pick·fixed), state(novendor·reading·read·fail), code, job, n, src, result, by, at, applied }
//     한 파일 = 한 키(동시에 여러 개를 넣고 배경 판독이 따로 끝나도 서로 덮지 않음)
// stmt_drop {ym, name, b64, vk?} — vk 없으면 파일 이름·내용으로 거래처를 찾고, 못 찾으면 novendor(사람이 stmt_drop_set으로 고름). 거래처가 정해지면 판④와 같은 길로 읽는다
//   (글자 파일 = 바로 결과 · 그림·스캔 = 배경 판독 job — stmtsrc:<job>은 원본 대신 file 키만 들고, 배경 함수가 이 줄을 read·fail로 고침). 같은 달에 같은 파일(sha)은 다시 받지 않는다(dup).
const DROP_MAX = 60;   // 한 달 원본 수 상한(거래처 12곳 × 계산서·명세·잔액 확인서 넉넉히)
const STALE_READ = 60 * 60 * 1000;   // 배경 판독이 맡긴 뒤 60분 넘게 안 끝나면 실패로 보임(배경 함수 15분 상한 · 앱이 판독을 3개씩 차례로 불러 대기가 있음 — 검토 med3)
function dropKey(ym, id) { return 'stmtdrop:' + ym + ':' + id; }
function fileKey(id) { return 'stmtfile:' + id; }
function dropName(s) { return String(s == null ? '' : s).split(/[\\/]/).pop().replace(/\d[\d .\-·_]{7,}\d/g, function (m) { return m.replace(/\D/g, '').length >= 9 ? '…' : m; }).replace(/[\u0000-\u001f]/g, '').slice(0, 120); }   // 전화·주민·계좌 꼴(구분자 포함 9자리↑) — 검토 low5
function dropMeta(e) {   // 목록에 내는 칸(결과 줄은 stmt_drop_get으로만)
  const st = (e.state === 'reading' && Date.now() - (Number(e.at_read || e.at) || 0) > STALE_READ) ? 'fail' : e.state;   // 맡긴 시각 기준(넣은 시각이 아니라 — 검토 med1)
  return { id: e.id, name: e.name, size: e.size, kind: e.kind, vk: e.vk || '', how: e.how || '', state: st, code: st === 'fail' ? (e.code || 'READ_STALE') : (e.code || ''), job: e.job || '', n: e.n || 0, src: e.src || '', warn: (e.warn || 0), by: e.by, at: e.at, applied: e.applied || 0,
    mail: e.mail ? { at: Number(e.mail.at) || 0, dom: String(e.mail.dom || '') } : null };   // 29 판⑦ 메일로 들어온 원본 — 받은 시각·보낸 쪽 도메인만(주소 해시는 내지 않음)
}
async function dropList(st, ym) {
  const l = await blobList(st, 'stmtdrop:' + ym + ':');
  if (!l.ok) return { ok: false, code: l.code || 'LIST_FAILED' };
  const keys = (l.keys || []).filter(function (k) { return String(k).indexOf('stmtdrop:' + ym + ':') === 0; }).slice(0, DROP_MAX * 2);
  const out = [];
  for (const k of keys) { const g = await blobGet(st, k); if (g.ok && g.data && g.data.id) out.push(g.data); }
  out.sort(function (a, b) { return (Number(a.at) || 0) - (Number(b.at) || 0); });
  return { ok: true, list: out };
}
// 거래처가 정해진 줄을 읽는다(판④ readFile) — 줄을 고쳐 돌려줌(쓰기는 부르는 쪽)
async function dropRead(e, buf, vendor, c) {
  const ctx = { ym: e.ym, vk: e.vk, vendor: { name: vendor.name, kind: vendor.kind, group: vendor.group, hint: vendor.hint } };
  let r;
  try { r = await RD.readFile(buf, e.name, ctx); } catch (x) { r = { ok: false, code: 'READ_FAILED' }; }
  e.result = null; e.n = 0; e.src = ''; e.job = ''; e.code = ''; e.warn = 0; e.applied = 0;
  if (!r.ok) { e.state = 'fail'; e.code = r.code || 'READ_FAILED'; if (r.why) e.why = String(r.why).slice(0, 120); return e; }
  if (!r.ai) { e.state = 'read'; e.result = r.result; e.n = r.result.rows.length; e.src = r.result.src || ''; e.warn = (r.result.warn || []).length; return e; }
  const job = crypto.randomBytes(12).toString('hex');
  const w = await blobSet(store(FILES), 'stmtsrc:' + job, { bid: c.member.id, ym: e.ym, vk: e.vk, mode: r.ai, vendor: ctx.vendor, at: Date.now(), file: fileKey(e.id), drop: { ym: e.ym, id: e.id } });
  if (!w.ok) { e.state = 'fail'; e.code = 'STORAGE_WRITE_FAILED'; return e; }
  e.state = 'reading'; e.job = job; e.at_read = Date.now(); e.src = 'vision';
  return e;
}
async function handleDrop(st, c, d, R) {
  if (!S.RE_YM.test(String(d.ym || ''))) return bad('BAD_REQUEST', R);
  if (d.vk !== undefined && d.vk !== null && d.vk !== '' && !S.RE_VK.test(String(d.vk))) return bad('BAD_REQUEST', R);
  const cfg = await cfgRead(st);
  if (!cfg.ok) return fail(cfg.code, R);
  const fixed = d.vk ? vendorOf(cfg, d.vk) : null;
  if (d.vk && !fixed) return bad('UNKNOWN_VENDOR', R);
  if (typeof d.b64 !== 'string' || !d.b64) return bad('EMPTY_FILE', R);
  if (d.b64.length > Math.ceil(READ_MAX * 4 / 3) + 8) return bad('FILE_TOO_LARGE', R);
  let buf = Buffer.from(d.b64, 'base64');
  if (!buf.length) return bad('EMPTY_FILE', R);
  if (buf.length > READ_MAX) return bad('FILE_TOO_LARGE', R);
  const name = dropName(d.name) || '이름 없는 파일';
  // 29 판⑩ 검토: 사람이 저장해 넣은 쿠팡 주문 메일 본문도 주문 표·결제 금액만 남김(받는 사람·연락처·주소가 첨부 원본에 남지 않게 · 주문일은 메일에서만 알 수 있어 줄 날짜는 사람이 넣음)
  const CPN = require('./_lib/stmtcoupang');
  if (CPN.isCoupangOrder(buf) && !/<meta name="jw-src" content="coupang-order">/.test(buf.slice(0, 600).toString('utf8'))) buf = CPN.orderHtml(buf, 0, '');
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const cur = await dropList(st, d.ym);
  if (!cur.ok) return fail(cur.code, R);
  const same = cur.list.filter(function (x) { return x.sha === sha; })[0];
  if (same) {
    // 같은 파일 — 못 읽음(일시 오류)·거래처 없음(상세에서 거래처를 정해 다시 넣음)·읽었는데 줄 0(11/15 덕천 — 계산서뿐인 서류를 옛 지시문이 0줄로 읽음)이면 그 줄을 다시 읽고, 아니면 건너뜀(검토 low6·7)
    const empty = same.state === 'read' && !Number(same.n) && same.vk && !same.applied;
    const rv = (same.state === 'novendor' && fixed) ? fixed : (((same.state === 'fail' || empty) && same.vk) ? vendorOf(cfg, fixed ? fixed.vk : same.vk) : null);
    if (!rv) return jr(200, { status: 'OK', dup: true, entry: dropMeta(same), request_id: R });
    let e2 = same; e2.vk = rv.vk; if (fixed) e2.how = 'fixed';
    e2 = await dropRead(e2, buf, rv, c);
    const w2 = await blobSet(st, dropKey(d.ym, e2.id), e2);
    if (!w2.ok) return fail(w2.code || 'STORAGE_WRITE_FAILED', R);
    if (e2.state === 'reading') await readSweep();
    await audit(c, '명세서원본', d.ym + ':' + e2.vk, '다시 읽음 · ' + e2.state);
    return jr(200, { status: 'OK', again: true, entry: dropMeta(e2), result: e2.state === 'read' ? e2.result : null, why: e2.why || '', request_id: R });
  }
  if (cur.list.length >= DROP_MAX) return bad('DROP_FULL', R);
  const id = crypto.randomBytes(12).toString('hex');
  const kind = RD.sniff(buf, name) || 'etc';
  let e = { id: id, ym: d.ym, name: name, size: buf.length, kind: kind, sha: sha, vk: '', how: '', state: 'novendor', by: c.member.id, at: Date.now() };
  // 목록 줄 먼저(검토 med2 — 원본만 쓰고 함수가 끝나면 목록에 안 보여 지울 길이 없던 것) → 원본 → 거래처·읽기 → 줄 고침
  const w0 = await blobSet(st, dropKey(d.ym, id), e);
  if (!w0.ok) return fail(w0.code || 'STORAGE_WRITE_FAILED', R);
  // 원본 = 읽은 그 바이트(29 판⑫ 쿠팡 본문은 주문 표만 자른 것 — 종전엔 보낸 원본 b64를 그대로 남겨 받는 사람·연락처가 첨부에 남던 길 · C328 때 찾음)
  const fw = await blobSet(store(FILES), fileKey(id), { ym: d.ym, name: name, size: buf.length, kind: kind, by: c.member.id, at: Date.now(), data: buf.toString('base64') });
  if (!fw.ok) {
    const dl = await blobDelete(st, dropKey(d.ym, id));   // C328: 되돌림 결과를 봄 — 못 지우면 원본 없는 줄이 목록에 남았다고 따로 답함
    return fail((dl && dl.ok === false) ? 'DROP_ROLLBACK_FAILED' : (fw.code || 'STORAGE_WRITE_FAILED'), R);
  }
  let v = fixed;
  if (fixed) { e.vk = fixed.vk; e.how = 'fixed'; }
  else {
    const g = await RD.guessVendor(buf, name, cfg.vendors, d.ym);
    if (g) { v = vendorOf(cfg, g.vk); e.vk = g.vk; e.how = g.how; }
  }
  if (v) e = await dropRead(e, buf, v, c);
  const w = await blobSet(st, dropKey(d.ym, id), e);
  if (!w.ok) return fail(w.code || 'STORAGE_WRITE_FAILED', R);   // 줄(거래처 없음)·원본은 남음 — 화면에서 고르기·지우기
  if (e.state === 'reading') await readSweep();   // 청소는 AI 판독 맡길 때만(검토 med2 — 넣기마다 돌면 느려짐)
  await audit(c, '명세서원본', d.ym + ':' + (e.vk || '?'), e.kind + ' ' + e.state + (e.n ? ' ' + e.n + '줄' : ''));   // 파일 이름은 남기지 않음
  return jr(200, { status: 'OK', entry: dropMeta(e), result: e.state === 'read' ? e.result : null, why: e.why || '', request_id: R });
}
function dropIdOk(d) { return S.RE_YM.test(String(d.ym || '')) && RE_JOB.test(String(d.id || '')); }
async function handleDropList(st, c, d, R) {
  if (!S.RE_YM.test(String(d.ym || ''))) return bad('BAD_REQUEST', R);
  const l = await dropList(st, d.ym);
  if (!l.ok) return fail(l.code, R);
  return jr(200, { status: 'OK', list: l.list.map(dropMeta), request_id: R });
}
async function handleDropGet(st, c, d, R) {
  if (!dropIdOk(d)) return bad('BAD_REQUEST', R);
  const g = await getOpt(st, dropKey(d.ym, d.id));
  if (!g.ok) return fail(g.code, R);
  if (!g.data) return jr(404, { status: 'NOT_FOUND', error_code: 'NO_FILE', request_id: R });
  let result = g.data.state === 'read' ? (g.data.result || null) : null, reread = false;
  // 29 판⑫(PM 11/26 '안전공구만'): 쿠팡 주문 원본은 줄 때마다 남긴 원본에서 다시 읽음(AI 없음 · 이미 들어와 있던 11월 주문도 안전공구 줄만 — 저장은 안 바꿈)
  if (result && g.data.src === 'coupang') {
    try {
      const f = await getOpt(store(FILES), fileKey(d.id));
      if (f.ok && f.data && f.data.data) {
        const v = vendorOfCfg(await cfgRead(st), g.data.vk);
        const r2 = await RD.readFile(Buffer.from(f.data.data, 'base64'), g.data.name, { ym: d.ym, vk: g.data.vk, vendor: v ? { name: v.name, kind: v.kind, group: v.group, hint: v.hint } : null });
        if (r2.ok && r2.result) { result = r2.result; reread = true; }
      }
    } catch (e) { /* 다시 읽기 실패면 저장된 결과를 거름 */ }
    if (!reread) {   // 확인 반영: 원본을 못 읽어도 생수 등이 든 옛 결과를 그대로 주지 않음 — 안전공구 줄만 남기고(할인·배송비는 나눌 수 없어 뺌) 합계 다시
      const CPG = require('./_lib/stmtcoupang');
      const keep = (Array.isArray(result.rows) ? result.rows : []).filter(function (x) { return x && x.amt > 0 && x.item !== '배송비' && CPG.isSafetyItem(x.item); }).map(function (x) { return Object.assign({}, x, { use: 'safety' }); });
      result = Object.assign({}, result, { rows: keep, sum: keep.length ? { total: keep.reduce(function (a, x) { return a + (x.amt || 0); }, 0) } : null, warn: (Array.isArray(result.warn) ? result.warn : []).concat(['원본을 다시 읽지 못해 저장된 결과에서 안전공구 줄만 남겼습니다(할인·배송비 뺌)']) });
    }
  }
  return jr(200, { status: 'OK', entry: dropMeta(g.data), result: result, why: g.data.why || '', request_id: R });
}
function vendorOfCfg(cfg, vk) { return cfg && cfg.ok ? vendorOf(cfg, vk) : null; }
// 거래처 고르기·바꾸기(다시 읽음) · 채운 표시(applied)
async function handleDropSet(st, c, d, R) {
  if (!dropIdOk(d)) return bad('BAD_REQUEST', R);
  const g = await getOpt(st, dropKey(d.ym, d.id));
  if (!g.ok) return fail(g.code, R);
  if (!g.data) return jr(404, { status: 'NOT_FOUND', error_code: 'NO_FILE', request_id: R });
  let e = g.data;
  if (d.applied === true && d.vk === undefined) {
    e.applied = Date.now();
  } else {
    if (!S.RE_VK.test(String(d.vk || ''))) return bad('BAD_REQUEST', R);
    const cfg = await cfgRead(st);
    if (!cfg.ok) return fail(cfg.code, R);
    const v = vendorOf(cfg, d.vk);
    if (!v) return bad('UNKNOWN_VENDOR', R);
    if (e.state === 'reading' && Date.now() - (Number(e.at_read || e.at) || 0) < STALE_READ) return bad('READING', R);
    const f = await getOpt(store(FILES), fileKey(e.id));
    if (!f.ok) return fail(f.code, R);
    if (!f.data || !f.data.data) return jr(404, { status: 'NOT_FOUND', error_code: 'NO_FILE', request_id: R });
    e.vk = v.vk; e.how = 'pick';
    e = await dropRead(e, Buffer.from(String(f.data.data), 'base64'), v, c);
    await audit(c, '명세서원본', d.ym + ':' + v.vk, '거래처 고름 · ' + e.state);
    if (e.mail && /^[a-f0-9]{20}$/.test(String(e.mail.fh || ''))) {   // 29 판⑦ 메일로 온 원본 — 고른 거래처를 그 보낸 사람(해시)에 기억(다음 메일부터 자동). 실패해도 고르기는 됨
      try { const sg = await getOpt(st, MAIL.SENDERS); if (sg.ok) await blobSet(st, MAIL.SENDERS, MAIL.learnSender(sg.data, e.mail.fh, v.vk)); } catch (x) {}
    }
  }
  const w = await blobSet(st, dropKey(d.ym, d.id), e);
  if (!w.ok) return fail(w.code || 'STORAGE_WRITE_FAILED', R);
  return jr(200, { status: 'OK', entry: dropMeta(e), result: e.state === 'read' ? e.result : null, why: e.why || '', request_id: R });
}
async function handleDropFile(st, c, d, R) {   // 원본 열기 — 수행 권한(원본엔 이름·전화가 그대로 있음)
  if (!dropIdOk(d)) return bad('BAD_REQUEST', R);
  const g = await getOpt(st, dropKey(d.ym, d.id));
  if (!g.ok) return fail(g.code, R);
  if (!g.data) return jr(404, { status: 'NOT_FOUND', error_code: 'NO_FILE', request_id: R });
  const f = await getOpt(store(FILES), fileKey(d.id));
  if (!f.ok) return fail(f.code, R);
  if (!f.data || !f.data.data) return jr(404, { status: 'NOT_FOUND', error_code: 'NO_FILE', request_id: R });
  return jr(200, { status: 'OK', name: g.data.name, kind: g.data.kind, b64: f.data.data, request_id: R });
}
async function handleDropDel(st, c, d, R) {   // 잘못 넣은 파일 — 넣은 사람·관리자만
  if (!dropIdOk(d)) return bad('BAD_REQUEST', R);
  const g = await getOpt(st, dropKey(d.ym, d.id));
  if (!g.ok) return fail(g.code, R);
  if (!g.data) return jr(200, { status: 'OK', gone: true, request_id: R });
  // 29 판⑩: 메일 에이전트가 넣은 줄(넣은 사람 = 봇)은 수행 권한이면 지움 — 관리자가 아닌 담당이 엉뚱한 메일 첨부를 못 지워 60개 상한이 차던 길
  if (g.data.by !== c.member.id && !c.member.admin && g.data.by !== MAIL.BOT) return jr(403, { status: 'FORBIDDEN', error_code: 'NOT_OWNER', request_id: R });
  const a = await blobDelete(store(FILES), fileKey(d.id));
  if (a && a.ok === false) return fail(a.code || 'STORAGE_DELETE_FAILED', R);
  const b = await blobDelete(st, dropKey(d.ym, d.id));
  if (b && b.ok === false) return fail(b.code || 'STORAGE_DELETE_FAILED', R);
  await audit(c, '명세서원본', d.ym + ':' + (g.data.vk || '?'), '지움');
  return jr(200, { status: 'OK', request_id: R });
}

// ---- 29 판⑦ 메일 에이전트 상태·[지금 받기] ----
// stmt_mail_status: 계정이 들어가 있는지(값은 내지 않음) · 마지막 실행 요약(숫자·코드) · 보낸 사람 기억 수
async function handleMailStatus(st, c, d, R) {
  const l = await getOpt(st, MAIL.LAST);
  if (!l.ok) return fail(l.code, R);
  const s = await getOpt(st, MAIL.SENDERS);
  const n = (s.ok && s.data && s.data.map) ? Object.keys(s.data.map).filter(function (k) { return s.data.map[k] && s.data.map[k].vk; }).length : 0;
  return jr(200, { status: 'OK', set: !!MAIL.mailEnv(), last: l.data || null, senders: n, start: MAIL.START_DAY, request_id: R });
}
// stmt_mail_run: 관리자만(메일함 접속 횟수·AI 판독 요금) — 워커를 바로 기동, 결과는 stmt_mail_status로
async function handleMailRun(st, c, d, R) {
  if (!c.member.admin) return jr(403, { status: 'FORBIDDEN', error_code: 'ADMIN_ONLY', request_id: R });
  if (!MAIL.mailEnv()) return bad('MAIL_NOT_SET', R);
  const r = await require('./gw-stmtmail-cron').kick('app:' + c.member.id);
  if (!r.ok) return fail(r.code, R);
  await audit(c, '명세서메일', 'run', '지금 받기');
  return jr(200, { status: 'OK', started: true, request_id: R });
}

const READ = { stmt_mail_status: handleMailStatus, stmt_cfg_get: handleCfgGet, stmt_month: handleMonth, stmt_get: handleGet, stmt_veh: handleVeh, stmt_alias_get: handleAliasGet, stmt_gap: handleGap, stmt_match: handleMatch, stmt_read_status: handleReadStatus };
// stmt_drop_list·stmt_drop_get·stmt_drop_file은 읽기지만 수행 권한만(파일 이름·원본·읽은 줄 원문 — 검토 low5) — WRITE 표에 둔다
const WRITE = { stmt_cfg_set: handleCfgSet, stmt_save: handleSave, stmt_revert: handleRevert, stmt_reindex: handleReindex, stmt_alias_set: handleAliasSet, stmt_sent: handleSent, stmt_read: handleRead,
  stmt_drop: handleDrop, stmt_drop_list: handleDropList, stmt_drop_get: handleDropGet, stmt_drop_set: handleDropSet, stmt_drop_file: handleDropFile, stmt_drop_del: handleDropDel, stmt_mail_run: handleMailRun };
async function handler(event) {
  const R = rid();
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: CORS, body: '' };
  if (event.httpMethod !== 'POST') return jr(405, { status: 'REJECTED', error_code: 'METHOD_NOT_ALLOWED', request_id: R });
  setupBlobContext(event);
  let d;
  try { d = parseBody(event); } catch (e) { return bad('INVALID_JSON', R); }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return bad('INVALID_JSON', R);
  { const bf = REQSHAPE.badField(d, ['action', 'group', 'via', 'vk', 'ym', 'job']); if (bf) return bad('BAD_FIELD', R); }   // C240 판 A-1 가르는 칸은 글자만(배열·객체·숫자 = 400 — 저장소 읽기 전)
  const act = typeof d.action === 'string' ? d.action : '';
  const isRead = Object.prototype.hasOwnProperty.call(READ, act), isWrite = Object.prototype.hasOwnProperty.call(WRITE, act);
  if (!isRead && !isWrite) return bad('UNKNOWN_ACTION', R);
  const c = await currentMember(event);
  if (!c.ok) return jr(401, { status: 'UNAUTHORIZED', error_code: c.reason, request_id: R });
  if (!(await deviceApproved(event, c.member))) return jr(403, { status: 'FORBIDDEN', error_code: 'DEVICE_NOT_APPROVED', request_id: R });
  const p = stmtPerm(c.member);
  if (p === 'hide') return jr(403, { status: 'FORBIDDEN', error_code: 'NO_ACCESS', request_id: R });
  if (isWrite && p !== 'do') return jr(403, { status: 'FORBIDDEN', error_code: 'NO_WRITE', request_id: R });
  // 차량(veh) 숨김이면 명세서 동작 전부 거절 — 줄·초안·이전 판·차량 소계·월 색인·별칭 사전이 차량 목록 id('v'+등록 때 전체 번호)를 담는다.
  //   29 판② 검토(low): stmt_match만 veh를 봐서, '명세서 보기 + 차량 숨김' 회원이 stmt_get·stmt_month·stmt_alias_get 응답 JSON으로 전체 번호를 받았다(화면은 끝 4자리만 그림)
  if (vehPerm(c.member) === 'hide') return jr(403, { status: 'FORBIDDEN', error_code: 'NO_VEH_ACCESS', request_id: R });
  try {
    return await (isRead ? READ[act] : WRITE[act])(store(DATA), c, d, R);
  } catch (e) {
    try { console.log('[gw-stmt] ' + act + ' 실패 ' + String((e && e.message) || e).slice(0, 200)); } catch (e2) {}
    return fail('HANDLER_FAILED', R);
  }
}

exports.handler = handler;
