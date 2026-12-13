// 채팅 관리: 금칙어 가리기 + 도배 방지
//
// 금칙어
//   - 대소문자 무시, 글자 사이에 넣은 기호(씨.발, 씨*발)와 한 글자씩 띄운 것(씨 발, ㅅ ㅂ)도 잡음
//   - "다시 발견"처럼 단어가 우연히 이어지는 경우는 잡지 않음 (한 글자 토막끼리만 이어 붙임)
//   - ALLOW_WORDS 안에 든 부분은 가리지 않음 (시발점 등)
//   - Render 환경변수로 코드 수정 없이 추가 가능: BAD_WORDS_EXTRA="단어1,단어2", ALLOW_WORDS_EXTRA="단어"
//
// 도배 방지 (위반하면 메시지를 보내지 않고 본인에게만 안내)
//   - 5초에 5개 넘게 보냄
//   - 30초 안에 같은 말을 3번째 보냄
//   - 같은 글자 반복(ㅋㅋㅋㅋ…)은 8개까지만 남기고 줄임 (위반 아님)
//   - 60초 안에 위반 3번 → 채팅 금지 30초, 다시 걸리면 60초, 120초 … 최대 10분
//   - 채팅 금지는 접속 주소(IP) 기준이라 다시 접속해도 풀리지 않음
//   - 닉네임 변경은 1분에 3번까지

const env = (k) => String(process.env[k] || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

const BAD_WORDS = [
  '씨발', '시발', '씨빨', '씨바', '씨팔', '시팔', '시바새', 'ㅅㅂ', 'ㅆㅂ', 'ㅅㅃ', '썅', '쌍놈', '쌍년',
  '병신', '븅신', '빙신', 'ㅂㅅ', '개새끼', '개새기', '개색기', '개색끼', '개섀끼', '십새', '씹새', '씹년', '씹놈',
  '좆', '좃', '존나', '졸라', 'ㅈㄴ', '지랄', 'ㅈㄹ', '미친놈', '미친년', '미친새끼', '엠창', '니애미', '느금마', '느금',
  '애미뒤', '애비뒤', '창녀', '걸레년', '썅년', '18놈', '18년',
  'fuck', 'fuk', 'shit', 'bitch', 'asshole', 'motherfucker', 'cunt', 'nigger',
  ...env('BAD_WORDS_EXTRA'),
];
const ALLOW_WORDS = ['시발점', '시발역', '시발택시', 'shitake', ...env('ALLOW_WORDS_EXTRA')];

const RATE_WINDOW_MS = 5000, RATE_MAX = 5;
const DUP_WINDOW_MS = 30000, DUP_MAX = 2;          // 같은 말은 30초에 2번까지
const STRIKE_WINDOW_MS = 60000, STRIKE_MAX = 3;
const MUTE_BASE_MS = 30000, MUTE_MAX_MS = 600000, MUTE_RESET_MS = 600000;
const NICK_WINDOW_MS = 60000, NICK_MAX = 3;
const MAX_REPEAT_CHAR = 8;

const stats = { masked: 0, blocked: 0, mutes: 0 };

// ---------- 금칙어 ----------
const isSkippable = (ch) => /[\p{P}\p{S}]/u.test(ch);   // 문장부호·기호 (글자 사이에 끼워 넣는 것)

/** 원문 글자 목록 → 검사용 문자열 + 원문 위치 */
function project(chars) {
  let s = ''; const pos = [];
  for (const { ch, i } of chars) {
    if (isSkippable(ch)) continue;
    s += ch.toLowerCase(); pos.push(i);
  }
  return { s, pos };
}

function markMatches({ s, pos }, mask) {
  if (!s) return;
  const allowed = new Array(s.length).fill(false);
  for (const a of ALLOW_WORDS) {
    for (let k = s.indexOf(a); k !== -1; k = s.indexOf(a, k + 1)) for (let j = k; j < k + a.length; j++) allowed[j] = true;
  }
  for (const w of BAD_WORDS) {
    for (let k = s.indexOf(w); k !== -1; k = s.indexOf(w, k + 1)) {
      let ok = false;
      for (let j = k; j < k + w.length; j++) if (allowed[j]) { ok = true; break; }
      if (ok) continue;
      for (let j = k; j < k + w.length; j++) mask[pos[j]] = true;
    }
  }
}

/** 금칙어를 * 로 가린 문자열과 가렸는지 여부 */
function maskBad(text) {
  const chars = Array.from(String(text ?? ''));
  const mask = new Array(chars.length).fill(false);
  // 공백 기준 토막: [{ chars:[{ch,i}] }]
  const tokens = []; let cur = null;
  chars.forEach((ch, i) => {
    if (/\s/u.test(ch)) { cur = null; return; }
    if (!cur) { cur = []; tokens.push(cur); }
    cur.push({ ch, i });
  });
  // ① 토막 하나 안에서 (기호 무시): 씨.발, 개*새*끼
  for (const t of tokens) markMatches(project(t), mask);
  // ② 한 글자 토막이 이어진 부분은 붙여서: 씨 발, ㅅ ㅂ, f u c k
  let run = [];
  const flush = () => { if (run.length > 1) markMatches(project(run.flat()), mask); run = []; };
  for (const t of tokens) {
    if (project(t).s.length === 1) run.push(t);
    else if (project(t).s.length === 0 && run.length) continue;   // 기호만 있는 토막은 건너뜀
    else flush();
  }
  flush();
  const hit = mask.some(Boolean);
  if (hit) stats.masked++;
  return { text: hit ? chars.map((ch, i) => (mask[i] ? '*' : ch)).join('') : chars.join(''), hit };
}

/** 같은 글자가 너무 많이 반복되면 줄임: ㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋ → ㅋㅋㅋㅋㅋㅋㅋㅋ */
function squeezeRepeats(text) {
  const out = []; let last = null, n = 0;
  for (const ch of Array.from(text)) {
    n = ch === last ? n + 1 : 1; last = ch;
    if (n <= MAX_REPEAT_CHAR) out.push(ch);
  }
  return out.join('');
}

// ---------- 도배 방지 ----------
const offenders = new Map();   // ip → { strikes:[ts], mutedUntil, muteCount, lastMuteAt }

function offender(ip) {
  let o = offenders.get(ip);
  if (!o) { o = { strikes: [], mutedUntil: 0, muteCount: 0, lastMuteAt: 0 }; offenders.set(ip, o); }
  return o;
}

function muteLeftSec(ip, t = Date.now()) {
  const o = offenders.get(ip);
  return o && o.mutedUntil > t ? Math.ceil((o.mutedUntil - t) / 1000) : 0;
}

/** 위반 1회 기록. 채팅 금지가 시작되면 금지 초를 돌려줌 */
function strike(ip, t) {
  const o = offender(ip);
  o.strikes = o.strikes.filter(s => t - s < STRIKE_WINDOW_MS);
  o.strikes.push(t);
  if (o.strikes.length < STRIKE_MAX) return 0;
  if (t - o.lastMuteAt > MUTE_RESET_MS) o.muteCount = 0;
  const ms = Math.min(MUTE_BASE_MS * 2 ** o.muteCount, MUTE_MAX_MS);
  o.muteCount++; o.lastMuteAt = t; o.mutedUntil = t + ms; o.strikes = [];
  stats.mutes++;
  return Math.round(ms / 1000);
}

/**
 * 메시지를 보내도 되는지 검사. ws.sent / ws.recent 를 사용
 * @returns {{ok:true}|{ok:false, reason:string}}
 */
function checkSend(ws, text, t = Date.now()) {
  const left = muteLeftSec(ws.ip, t);
  if (left) { stats.blocked++; return { ok: false, reason: `도배로 채팅이 잠시 금지되었습니다. ${left}초 후에 다시 보낼 수 있습니다.` }; }

  let reason = null;
  ws.sent = ws.sent.filter(s => t - s < RATE_WINDOW_MS);
  if (ws.sent.length >= RATE_MAX) reason = '메시지를 너무 빨리 보내고 있습니다. 잠시 후 다시 보내세요.';

  const key = text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  ws.recent = ws.recent.filter(r => t - r.t < DUP_WINDOW_MS);
  if (!reason && ws.recent.filter(r => r.key === key).length >= DUP_MAX) reason = '같은 말을 반복해서 보낼 수 없습니다.';

  if (reason) {
    stats.blocked++;
    const mute = strike(ws.ip, t);
    if (mute) reason = `도배가 계속되어 ${mute}초 동안 채팅이 금지됩니다.`;
    return { ok: false, reason };
  }
  ws.sent.push(t);
  ws.recent.push({ key, t });
  return { ok: true };
}

/** 닉네임 변경 허용 여부 */
function checkNick(ws, t = Date.now()) {
  ws.nickChanges = ws.nickChanges.filter(s => t - s < NICK_WINDOW_MS);
  if (ws.nickChanges.length >= NICK_MAX) return { ok: false, reason: '닉네임은 1분에 3번까지만 바꿀 수 있습니다.' };
  ws.nickChanges.push(t);
  return { ok: true };
}

/** 새 연결에 필요한 상태 준비 */
function initClient(ws, req) {
  const fwd = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  ws.ip = fwd || req?.socket?.remoteAddress || 'unknown';
  ws.sent = []; ws.recent = []; ws.nickChanges = [];
}

// 오래된 위반 기록 정리 (메모리 누수 방지)
setInterval(() => {
  const t = Date.now();
  for (const [ip, o] of offenders) if (o.mutedUntil < t && t - o.lastMuteAt > MUTE_RESET_MS && !o.strikes.some(s => t - s < STRIKE_WINDOW_MS)) offenders.delete(ip);
}, 60000).unref();

module.exports = { maskBad, squeezeRepeats, checkSend, checkNick, initClient, muteLeftSec, stats, wordCount: () => BAD_WORDS.length };
