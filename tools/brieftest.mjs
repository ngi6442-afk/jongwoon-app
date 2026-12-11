// 아침 음성 브리핑 순수 함수 검증(v416, 체크 38 D1) — 실호출 없음(Claude·Azure·ElevenLabs 금지, 키 없이 돈다).
// 커버: 날짜 보조 / 집계(결재 PM·대표 큐, 금액, 지시, 입찰 창, 차량 30일·경과·매각 제외, 인허가, 운반일지 그저께) / 템플릿 길이·숫자 /
//       모델 요청 본문에 금액·제목 0(scrubPayload) / 자기검증 6종(DIGIT·KO_NUM·UNKNOWN·REPEAT·STOP·LENGTH) / 채우기 / SSML 엔티티 / 설정 검증 / 상한.
//       D2(체크 38): 짝·기기 순수 함수(secretHash·hOk·hEq·pairLive·pairNewCode·quietAt·devPublic·playCodeOk·playlogPush).
//       38-C377(v603): PC 재생기 잠금 대기 — tools/brief_pc/brief_test.ps1·update_test.ps1을 Windows PowerShell로 돌림(크롬 창·실제 설치 폴더·예약 작업은 안 건드림 · 약 3분).
// 실행: node tools/brieftest.mjs
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { readFileSync } from 'fs';
import { spawnSync } from 'child_process';
const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const B = require(join(ROOT, 'netlify/functions/_lib/brief.js'));
const { scrubPayload } = require(join(ROOT, 'netlify/functions/_lib/claude.js'));

let pass = 0, fail = 0;
const T = (name, cond, note) => { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + (note ? ' — ' + note : '')); } };

// 1) 날짜·금액 보조
T('dayDiff 오늘 0·내일 1·어제 -1·형식 불량 null', B.dayDiff('2026-11-03', '2026-11-03') === 0 && B.dayDiff('2026-11-04', '2026-11-03') === 1 && B.dayDiff('2026-11-02', '2026-11-03') === -1 && B.dayDiff('해당없음', '2026-11-03') === null && B.dayDiff('', '2026-11-03') === null);
T('prevWeekday 월→금 · 화→월 · 일→금', B.prevWeekday('2026-11-02') === '2026-10-30' && B.prevWeekday('2026-11-03') === '2026-11-02' && B.prevWeekday('2026-11-01') === '2026-10-30');
T('shiftDay 월초 경계', B.shiftDay('2026-11-01', -2) === '2026-10-30' && B.shiftDay('2026-12-31', 1) === '2027-01-01');
T('koDate·fmtWon', B.koDate('2026-11-03') === '11월 3일' && B.fmtWon(12000000) === '1,200만 원' && B.fmtWon(123456789) === '1억 2,346만 원' && B.fmtWon(5000) === '5,000 원' && B.fmtWon(0) === '0 원');

// 2) 집계
const TODAY = '2026-11-03';
const cols = {
  approvals: { items: [
    { id: 'a1', status: '대기', to: 'pm', title: '포항 준설 계약 상신', body: '금액 12,000,000원 · 기타', created: '2026-11-01T01:00:00Z' },
    { id: 'a2', status: '대기', to: 'pm', title: '경주 철거 계약', body: '금액 3,000,000원', created: '2026-10-20T01:00:00Z' },
    { id: 'a3', status: '대기', to: 'boss', title: '운반일지 2026-10-31', body: '' },
    { id: 'a4', status: '승인', to: 'pm', title: '끝난 건', body: '금액 99,000,000원' },
    { id: 'a5', status: '대기', to: 'pm', title: '삭제된 건', body: '금액 88,000,000원', del: 1 },
  ] },
  tasks: { items: [{ status: 'open', due: '2026-11-03' }, { status: 'open', due: '2026-10-01' }, { status: 'open', due: '2026-11-09' }, { status: 'open', due: '' }, { status: 'review' }, { status: 'done' }, { status: 'open', due: '2026-11-03', del: 1 }] },
  bids: { items: [{ status: 'new', due: '2026-11-05', created: '2026-11-03' }, { status: '검토', due: '2026-11-06', created: '2026-10-01' }, { status: 'new', due: '2026-11-07', created: '2026-11-02' }, { status: 'new', due: '2026-11-20', created: '2026-10-30' }, { status: '패스', due: '2026-11-04', created: '2026-11-03' }, { status: 'new', due: '', created: '2026-11-02' }] },
  vehicles: { items: [{ state: '운행', insp_due: '2026-11-20', ins_due: '2027-01-01' }, { state: '운행', insp_due: '2026-10-01', ins_due: '2026-11-10' }, { state: '매각', insp_due: '2026-11-05' }, { state: '말소예정', ins_due: '2026-11-05' }, { state: '정비', insp_due: '2026-12-03' }, { state: '운행', insp_due: '2026-12-04' }] },
  licenses: { items: [{ expiry: '2026-11-10' }, { expiry: '해당없음', edu_due: '2027-01-01' }, { expiry: '해당없음', edu_due: '2026-11-30' }, { expiry: '2026-10-01' }] },
};
const abJob = { status: 'done', ts: 1793574071313, log: ['[차량] 52대', '[2026-10-31] 21건 · 486.2톤 · 노선 9종 · 미매칭 0건 · 위탁량 대체 21건 · 잠정(확정 전) 3건', '[2026-11-01] 5건 · 110.03톤 · 노선 2종 · 미매칭 0건 · 위탁량 대체 5건 · 잠정(확정 전) 3건', '[2026-11-02] 6건 · 84.88톤 · 노선 6종'] };
const f = B.computeFacts(cols, abJob, TODAY);
T('집계 결재: PM 큐 2(승인·삭제 제외)·대표 1·최대 금액 1,200만·제목', f.appr_pm === 2 && f.appr_boss === 1 && f.appr_amt === 12000000 && f.appr_title === '포항 준설 계약 상신', JSON.stringify([f.appr_pm, f.appr_boss, f.appr_amt, f.appr_title]));
T('집계 금지 문자열에 대기 결재 제목 전부(끝난 건·삭제 건 제외)', f.forbidden.length === 3 && f.forbidden.indexOf('운반일지 2026-10-31') >= 0 && f.forbidden.indexOf('끝난 건') < 0, JSON.stringify(f.forbidden));
T('집계 지시: 열림 4(삭제 제외)·오늘 기한·경과 2·승인 대기 1', f.task_open === 4 && f.task_due === 2 && f.task_review === 1, JSON.stringify([f.task_open, f.task_due, f.task_review]));
T('집계 입찰: 사흘 안 마감은 검토 표시 건만 1(new 615건 소음 차단 — 11/3 첫 생성)·직전 평일(11/2) 뒤 신규 3', f.bid_soon === 1 && f.bid_new === 3, JSON.stringify([f.bid_soon, f.bid_new]));
T('집계 차량: 30일 안 3(매각·말소 제외, 보험 11/10·정비 12/3 포함, 한 대는 검사 경과+보험 임박 둘 다)·경과 1 · 12/4는 31일이라 제외', f.veh_30 === 3 && f.veh_over === 1, JSON.stringify([f.veh_30, f.veh_over]));
T('집계 인허가: 30일 안 2(해당없음 건너뜀·edu_due 포함·지난 것 제외)', f.lic_30 === 2, String(f.lic_30));
T('집계 운반일지: 그저께(11/1) 5건·110.03톤·잠정 3·수집 시각', f.ab && f.ab.day === '2026-11-01' && f.ab.cnt === 5 && f.ab.ton === 110.03 && f.ab.prov === 3 && f.ab.src_ts === 1793574071313, JSON.stringify(f.ab));
const f0 = B.computeFacts({}, null, TODAY);
T('집계 빈 컬렉션·잡 없음 → 전부 0·ab null', f0.appr_pm === 0 && f0.task_open === 0 && f0.bid_new === 0 && f0.veh_30 === 0 && f0.lic_30 === 0 && f0.ab === null && f0.forbidden.length === 0);

// 3) 템플릿
const tpl = B.templateText(f);
const vt = B.verifyFilled(tpl, f);
T('템플릿: 150~300자·숫자 전부 facts·자리표시 0', vt.ok && tpl.length >= B.LEN_MIN && tpl.length <= B.LEN_MAX && /1,200만 원/.test(tpl) && /11월 1일 기준 5건 110톤, 잠정 3건/.test(tpl), vt.code + ' ' + tpl.length);
const tpl0 = B.templateText(f0);
T('템플릿(전부 0): 길이 안·운반일지 없음 문장', B.verifyFilled(tpl0, f0).ok && /수집 기록이 없어/.test(tpl0), B.verifyFilled(tpl0, f0).code + ' ' + tpl0.length);

// 4) 모델 요청 본문 — 금액·제목·숫자 0(자리표시만), scrubPayload 통과
const body = B.claudeBody(f);
const bs = JSON.stringify(body);
T('요청 본문: 모델 haiku-5-5·effort low·자리표시 16종·있음/없음', body.model === 'claude-haiku-5-5' && body.output_config.effort === 'low' && (bs.match(/\{\{\w+\}\}/g) || []).length >= 16 && /있음/.test(bs));
T('요청 본문: 결재 제목·금액 숫자 0 · scrubPayload 통과', scrubPayload(body, f.forbidden.concat(['12,000,000', '12000000'])).ok && bs.indexOf('포항') < 0 && !/\d{3,}/.test(body.messages[0].content), bs.slice(0, 200));

// 5) 자기검증·채우기
const good = '좋은 아침입니다. {{date}} 브리핑입니다. 결재는 내 차례 {{appr_pm}}건, 대표님 차례 {{appr_boss}}건입니다. 가장 큰 건은 {{appr_title}}, {{appr_amt}}입니다. 지시는 열린 것 {{task_open}}건, 오늘 기한이거나 지난 것 {{task_due}}건, 승인 대기 {{task_review}}건입니다. 입찰은 사흘 안 마감 {{bid_soon}}건, 새 공고 {{bid_new}}건입니다. 차량 만기 한 달 안 {{veh_30}}대, 지난 것 {{veh_over}}대, 인허가 {{lic_30}}건입니다. 운반일지는 {{ab_day}} 기준 {{ab_cnt}}건 {{ab_ton}}, 잠정 {{ab_prov}}건입니다. 이상입니다.';
const filled = B.fillText(good, f);
T('자기검증: 정상 글 통과 → 채움 → 숫자 전부 facts·길이 안', B.verifyModelText(good, f).ok && B.verifyFilled(filled, f).ok && /내 차례 2건/.test(filled) && /1,200만 원/.test(filled) && /11월 1일 기준 5건 110톤/.test(filled), B.verifyFilled(filled, f).code + ' ' + filled.length);
T('자기검증: 숫자 → DIGIT', B.verifyModelText('결재 3건입니다 ' + good, f).code === 'DIGIT');
T('자기검증: 한글 수사 → KO_NUM', B.verifyModelText(good.replace('{{appr_pm}}건', '세 건'), f).code === 'KO_NUM');
T('자기검증: 모르는 자리표시 → UNKNOWN_PLACEHOLDER', B.verifyModelText(good + ' {{nope}}', f).code === 'UNKNOWN_PLACEHOLDER');
T('자기검증: 같은 자리표시 3회 → PLACEHOLDER_REPEAT', B.verifyModelText(good + ' {{appr_pm}} {{appr_pm}}', f).code === 'PLACEHOLDER_REPEAT');
T('자기검증: "그만" → STOP_WORD', B.verifyModelText(good.replace('이상입니다.', '브리핑 그만.'), f).code === 'STOP_WORD');
T('자기검증(채운 뒤): 짧은 글 → LENGTH · facts 밖 숫자 → NUMBER_NOT_IN_FACTS · "30일 안"은 허용', B.verifyFilled('좋은 아침입니다. 이상입니다.', f).code === 'LENGTH' && B.verifyFilled(filled.replace('2건', '7건'), f).code === 'NUMBER_NOT_IN_FACTS' && B.verifyFilled(filled.replace('한 달 안', '30일 안'), f).ok);
T('채우기: 값 없는 자리표시는 빈칸(ab 없음)', B.fillText('운반 {{ab_cnt}}건', f0) === '운반 건');
// C355(12/9) 글 김 수리 — 숫자 묶음·검사 순서·꼴·회차 기록·문장 수 지시
T('C355 숫자 묶음: 값 바로 뒤 마침표·쉼표(단위 없음)는 통과 — "차례 2," · "차례 1."', B.verifyFilled(filled.replace('내 차례 2건,', '내 차례 2,'), f).ok && B.verifyFilled(filled.replace('대표님 차례 1건입니다.', '대표님 차례 1.'), f).ok,
  B.verifyFilled(filled.replace('대표님 차례 1건입니다.', '대표님 차례 1.'), f).code);
const vj = B.verifyFilled(filled.replace('내 차례 2건', '내 차례 24건'), f), vjp = B.verifyFilled(filled.replace('내 차례 2건', '내 차례 2,4건'), f), vo = B.verifyFilled(filled.replace('2건', '7건'), f);
T('C355 꼴: 값끼리 붙음 24 = joined · 2,4 = joined_punct · facts 밖 7 = other (값은 안 남김)', vj.code === 'NUMBER_NOT_IN_FACTS' && vj.shape === 'joined' && vjp.shape === 'joined_punct' && vo.shape === 'other'
  && Object.keys(vj).sort().join(',') === 'code,ok,shape', JSON.stringify([vj, vjp, vo]));
const longBad = filled.replace('이상입니다.', '') + '오늘도 현장 정리 정돈과 보호구 착용을 꼭 확인해 주시고 이동하실 때 안전 운전 부탁드립니다. 점심 뒤에는 사무실 문서 정리도 함께 살펴봐 주시면 좋겠습니다. 결재는 7건 더 있습니다. 이상입니다.';
T('C355 검사 순서: 길면서 facts 밖 숫자 = LENGTH(long) — 재요청 기회가 먼저', longBad.length > B.LEN_MAX && B.verifyFilled(longBad, f).code === 'LENGTH' && B.verifyFilled(longBad, f).dir === 'long', B.verifyFilled(longBad, f).code + ' ' + longBad.length);
T('C355 회차 기록 셈: 문장 수(소수점 제외)·자리표시 수·토큰 나눔(입력 = 입력 + 캐시)', B.sentCount(good) === 9 && B.sentCount('운반 12.5톤입니다. 이상입니다.') === 2 && B.phCount(good) === 17
  && JSON.stringify(B.tokenSplit({ usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 7, cache_creation_input_tokens: 9 } })) === '{"in":116,"out":50}', [B.sentCount(good), B.phCount(good)].join(','));
T('C355 문장 수 지시: 있음 수 = 11항목 + 운반일지(f 12 · f0 0) · 상한 = 있음 + 4(인사·날짜·없음 묶음·맺음), 최소 6 · system에 "n문장 이하" · 김 재요청에도', B.hasCount(f) === 12 && B.sentMax(f) === 16 && B.hasCount(f0) === 0 && B.sentMax(f0) === 6
  && B.claudeBody(f).system.indexOf('모두 16문장 이하') >= 0 && B.claudeBody(f0).system.indexOf('모두 6문장 이하') >= 0
  && String(B.retryBody(f, good, { n: 400, dir: 'long' }).messages[2].content).indexOf('16문장 이하') >= 0 && String(B.retryBody(f, good, { n: 100, dir: 'short' }).messages[2].content).indexOf('문장 이하') < 0);
// 38-T326(v600) mp3 7일 보관 · ElevenLabs 월 상한
const mk = ['brief:mp3:2026-12-02', 'brief:mp3:2026-12-03', 'brief:mp3:2026-12-09', 'brief:mp3:2026-11-03', 'brief:mp3:bad', 'brief:mp3:2026-12-02x', 'brief:day:2026-11-01'];
T('T326 지난 mp3: 오늘 12/9 포함 7일(12/3~) 남기고 12/2·11/3만 · 꼴 다른 키·day 키 안 건드림', JSON.stringify(B.mp3Expired(mk, '2026-12-09')) === JSON.stringify(['brief:mp3:2026-11-03', 'brief:mp3:2026-12-02']) && B.MP3_KEEP_DAYS === 7
  && B.mp3Expired(['brief:mp3:2026-12-31'], '2027-01-06').length === 0 && B.mp3Expired(['brief:mp3:2026-12-30'], '2027-01-06').length === 1, JSON.stringify(B.mp3Expired(mk, '2026-12-09')));
const ce = B.capState({ azure_chars: 0, claude_tokens: 0, eleven_chars: 8000 });
T('T326 ElevenLabs 월 상한 8천 자(무료 1만의 80%) · capState eleven_over·pct', B.CAP_ELEVEN_CHARS === 8000 && ce.eleven_over === true && ce.eleven_pct === 100 && B.capState({ eleven_chars: 4000 }).eleven_over === false);
// 38-C374(v602) 출력 상한 8,000 · 호출 시간 한도 120초 · 생각 블록 수
T('C374 출력 상한 8,000(첫 요청·길이 재요청 둘 다) · 호출 시간 한도 120초 · effort low 그대로 · thinking 칸은 보내지 않음', B.MAX_TOKENS === 8000 && B.TIMEOUT_MS === 120000 && B.claudeBody(f).max_tokens === 8000
  && B.retryBody(f, good, { n: 400, dir: 'long' }).max_tokens === 8000 && B.claudeBody(f).output_config.effort === 'low' && !('thinking' in B.claudeBody(f)) && !('thinking' in B.retryBody(f, good, { n: 400, dir: 'long' })));
T('C374 생각 블록 수: thinking·redacted_thinking만 셈(글이 비어 와도 블록은 셈) · 글 블록·다른 종류 블록·빈 응답 0', B.thinkCount({ content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: 'x' }] }) === 1
  && B.thinkCount({ content: [{ type: 'redacted_thinking', data: 'd' }, { type: 'thinking', thinking: '', signature: 's' }] }) === 2 && B.thinkCount({ content: [{ type: 'text', text: 'x' }, null] }) === 0 && B.thinkCount(null) === 0 && B.thinkCount({}) === 0
  && B.thinkCount({ content: [{ type: 'tool_use', id: 't', name: 'x', input: {} }, { type: 'server_tool_use' }] }) === 0
  && B.thinkCount({ content: 'thinking' }) === 0 && B.thinkCount({ content: { type: 'thinking' } }) === 0);   // 배열이 아닌 content에도 던지지 않음
const t355 = Date.now(), lsh = B.numShape('1'.repeat(34), ['1', '11', '111']), msh = B.numShape('1'.repeat(24), ['1', '11', '111']);
T('C355 꼴 셈이 길게 안 걸림: 34자리 = other(24자 넘음 바로) · 24자리 = joined(기억으로 셈) · 합쳐 1초 안', lsh === 'other' && msh === 'joined' && Date.now() - t355 < 1000, lsh + ' ' + msh + ' ' + (Date.now() - t355) + 'ms');

// 6) SSML·설정·상한
const ss = B.ssmlOf('[R&D 협력] <a> "x" \'y\'', 'ko-KR-SunHiNeural', '+10%');
T('SSML: 엔티티 5종 치환·voice·prosody', /&amp;/.test(ss) && /&lt;a&gt;/.test(ss) && /&quot;x&quot;/.test(ss) && /&apos;y&apos;/.test(ss) && /name="ko-KR-SunHiNeural"/.test(ss) && /rate="\+10%"/.test(ss) && ss.indexOf('<a>') < 0);
T('설정 검증: provider·rate·voice 형식·on', B.settingsValid('provider', 'azure') && !B.settingsValid('provider', 'fish') && B.settingsValid('rate', '-10%') && !B.settingsValid('rate', '5%') && B.settingsValid('voice_azure', 'ko-KR-InJoonNeural') && !B.settingsValid('voice_azure', 'bad voice') && B.settingsValid('voice_elevenlabs', '') && B.settingsValid('on', false) && !B.settingsValid('on', 'yes'));
const nz = B.settingsNormalize({ provider: 'fish', rate: '+10%', on: 'x', voice_azure: 'ko-KR-SunHiNeural' });
T('설정 정규화: 불량 값은 기본값·정상 값 유지', nz.provider === 'azure' && nz.rate === '+10%' && nz.on === true && nz.voice_elevenlabs === '');
const cs = B.capState({ azure_chars: 400000, claude_tokens: 500000 });
T('월 상한: Azure 40만 자 도달 over · Claude 50% · 비율', cs.azure_over === true && cs.claude_over === false && cs.azure_pct === 100 && cs.claude_pct === 50);
T('azureEnv: 키·지역 없으면 ok false(값 노출 없음)', (() => { const k = process.env.AZURE_SPEECH_KEY, r = process.env.AZURE_SPEECH_REGION; delete process.env.AZURE_SPEECH_KEY; delete process.env.AZURE_SPEECH_REGION; const e = B.azureEnv(); if (k) process.env.AZURE_SPEECH_KEY = k; if (r) process.env.AZURE_SPEECH_REGION = r; return e.ok === false && !('key' in e && e.key); })());

// 7) D2 집 PC 재생기(체크 38 D2) — 짝·기기 순수 함수
{
  const S = 'A'.repeat(42) + 'b', h = B.secretHash(S);
  T('D2 secretHash: 43자 base64url만 → 64 hex(sha256) · 형식 틀림(42자·+·/·글자 아님) = 빈 값', /^[0-9a-f]{64}$/.test(h) && h !== S && B.secretHash('A'.repeat(42)) === '' && B.secretHash('A'.repeat(42) + '+') === '' && B.secretHash(123) === '' && B.secretHash(null) === '');
  T('D2 hOk·hEq: 64 hex 소문자만 · 같은 값만 참(형식 틀리면 거짓)', B.hOk(h) && !B.hOk(h.toUpperCase()) && !B.hOk(h.slice(1)) && !B.hOk(['x']) && B.hEq(h, h) && !B.hEq(h, '0'.repeat(64)) && !B.hEq('zz', 'zz'));
  const now = 1000000, live = B.pairLive([{ code: '000001', h, exp: now + 1 }, { code: '000002', h, exp: now }, { code: '000003', h: 'bad', exp: now + 9 }, null], now);
  T('D2 pairLive: 안 지난 것·형식 맞는 것만(exp = now는 지남)', live.length === 1 && live[0].code === '000001');
  let seq = [1, 1, 42]; const rnd = () => seq.shift();
  T('D2 pairNewCode: 6자리 앞 0 채움 · 대기와 겹치면 다시 뽑음 · 끝내 못 뽑으면 빈 값', B.pairNewCode(live, rnd) === '000042' && B.pairNewCode([], () => 7) === '000007' && B.pairNewCode([{ code: '000005' }], () => 5) === '');
  const kst = (hh) => Date.UTC(2026, 10, 30, hh - 9, 0, 0);
  T('D2 quietAt: KST 22시·05시 = 밤 · 06시·21시 = 아님', B.quietAt(kst(22)) && B.quietAt(kst(5)) && !B.quietAt(kst(6)) && !B.quietAt(kst(21)));
  T('D2 devPublic: h 빠짐', !('h' in B.devPublic({ id: 'abcd1234', h, name: '집 PC', created: 1 })) && B.devPublic({ id: 'abcd1234', h }).name === '');
  T('D2 playCodeOk: 대문자·숫자·_ 0~32자만', B.playCodeOk('') && B.playCodeOk('MP3_HTTP_404') && !B.playCodeOk('mp3') && !B.playCodeOk('A'.repeat(33)) && !B.playCodeOk(5));
  let pl = []; for (let i = 0; i < 65; i++) pl = B.playlogPush(pl, { i });
  T('D2 playlogPush: 최근 60개', pl.length === 60 && pl[0].i === 5 && pl[59].i === 64 && B.PLAYLOG_KEEP === 60 && B.DEV_MAX === 5 && B.PAIR_MAX === 3 && B.PAIR_TTL_MS === 600000);
}

// 8) 38-C377(v603) PC 재생기 — 잠금이 풀린 뒤에만 창(tools/brief_pc/brief.ps1). 흐름 시험은 brief_test.ps1(가짜 시계·대역 신호 + 실제 시계·직접 실행 · 결함 사본),
//    갱신 도구 시험은 update_test.ps1(임시 폴더 · 옛 파일 거절 · 되돌림 · 자리 시험 판정).
{
  const PC = join(ROOT, 'tools/brief_pc');
  const scan = ['brief.ps1', 'brief_test.ps1', 'update_brief.ps1', 'update_test.ps1'].map((f) => { const b = readFileSync(join(PC, f)); let non = 0; for (const x of b) if (x > 127) non++; return f + ':' + non; });
  T('C377 PC 스크립트 4종 ASCII만(BOM·한글 없음 — Windows PowerShell 5.1은 BOM 없는 파일을 ANSI로 읽음)', scan.every((s) => /:0$/.test(s)), scan.join(' '));
  if (process.platform === 'win32') {
    const PSA = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'];
    const r = spawnSync('powershell.exe', PSA.concat([join(PC, 'brief_test.ps1'), '-Quiet']), { encoding: 'utf8', windowsHide: true, timeout: 600000 });
    const out = String(r.stdout || ''), m = out.match(/RESULT pass=(\d+) fail=(\d+) mutants=(\d+)\/(\d+)/);
    const bad = out.split(/\r?\n/).filter((l) => /^\s*FAIL /.test(l)).slice(0, 6).map((l) => l.trim());
    const skip = out.split(/\r?\n/).filter((l) => /^\s*skip defect copy/.test(l)).length;
    // 결함 사본 25: 잠긴 PC·크롬 없는 PC에서는 직접 실행으로만 보이는 1개와, 쓰는 중인 PC의 실제 신호로만 보이는 1개를 건너뜀(skip) — 그때는 23
    T('C377 잠금 대기 시험(brief_test.ps1): 48항목 이상 모두 통과 · 결함 사본 23개 이상 모두 잡힘 · 종료 코드 0', r.status === 0 && !!m && Number(m[1]) >= 48 && Number(m[2]) === 0 && m[3] === m[4] && Number(m[4]) + skip >= 25 && Number(m[4]) >= 23,
      (m ? m[0] : '결과 줄 없음') + ' · 건너뜀 ' + skip + ' · exit ' + r.status + (bad.length ? ' | ' + bad.join(' | ') : '') + (r.error ? ' | ' + r.error.message : ''));
    if (m) console.log('    (' + m[0] + (skip ? ' · 건너뜀 ' + skip : '') + ')');
    // 갱신 도구(update_brief.ps1) — 임시 폴더에서만 돌고 작업 자리·잠금 자리는 대역 스크립트가 맡음(PC를 잠그지 않음 — 38-C379 v604). 잠긴 PC에서는 '쓰는 중'이 필요한 17가지를 건너뜀(skip).
    const u = spawnSync('powershell.exe', PSA.concat([join(PC, 'update_test.ps1'), '-Quiet']), { encoding: 'utf8', windowsHide: true, timeout: 600000 });
    const uout = String(u.stdout || ''), um = uout.match(/RESULT pass=(\d+) fail=(\d+) skip=(\d+) mutants=(\d+)\/(\d+)/);
    const ubad = uout.split(/\r?\n/).filter((l) => /^\s*FAIL /.test(l)).slice(0, 6).map((l) => l.trim());
    T('C377 갱신 도구 시험(update_test.ps1): 30가지(통과 + 잠긴 PC라 건너뜀 — C379 스스로 잠금 6가지 포함) · 옛 파일 거절·잠금 보호 확인 등 잠금과 무관한 13가지 이상 통과 · 실패 0 · 종료 코드 0', u.status === 0 && !!um && Number(um[2]) === 0 && Number(um[1]) + Number(um[3]) >= 30 && Number(um[1]) >= 13,
      (um ? um[0] : '결과 줄 없음') + ' · exit ' + u.status + (ubad.length ? ' | ' + ubad.join(' | ') : '') + (u.error ? ' | ' + u.error.message : ''));
    if (um) console.log('    (' + um[0] + ')');
  } else console.log('  (C377 잠금 대기·갱신 도구 시험 건너뜀 — Windows PowerShell에서만 돕니다)');
}

console.log(fail ? '\n실패 ' + fail + ' / 통과 ' + pass : '\n브리핑 순수 함수 전 항목 통과 (' + pass + ')');
process.exit(fail ? 1 : 0);
