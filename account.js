// 계정 / 캐릭터 API (게임 → 이 서버 → Supabase)
//
// 게임은 Supabase 주소나 키를 모름. 이 서버만 Render 환경변수의 키를 씀:
//   SUPABASE_URL         https://xxxx.supabase.co
//   SUPABASE_SECRET_KEY  비밀 키 (절대 코드/깃허브/게임 파일에 넣지 않음)
//
// 아이디는 Supabase Auth 에 '아이디@koko.local' 이메일로 저장 (Confirm email 꺼 둠)
// 캐릭터 요청은 플레이어의 로그인 토큰(access_token)으로 Supabase 에 보냄
//   → 비밀 키가 있어도 RLS 가 그대로 적용되어 자기 캐릭터만 보고/만들고/지울 수 있음
//
// 주소 (JSON)
//   POST   /account/signup      {loginId, password}         → {ok, user, session}
//   POST   /account/login       {loginId, password}         → {ok, user, session}
//   POST   /account/refresh     {refresh_token}             → {ok, user, session}  (게임을 다시 켰을 때 로그인 유지)
//   POST   /account/logout      (Authorization: Bearer 토큰) → {ok}   이 기기의 세션(refresh 토큰) 무효화
//   GET    /account/characters  (Authorization: Bearer 토큰) → {ok, characters}
//   POST   /account/characters  {slot, name, modelId}       → {ok, character}
//   DELETE /account/characters/<id>                         → {ok}
//   GET    /account/version   (헤더 X-Koko-Game-Version)     → {updateRequired, updateAvailable, minVersion, latestVersion, downloadUrl}
//   PATCH  /account/characters/<id>   {name}                → {character}   (이름 바꾸기, supabase_character_rename.sql 필요)
//   GET    /account/characters/<id>/save                    → {ok, save: {data, version, updatedAt} | null}
//   PUT    /account/characters/<id>/save {data, baseVersion} → {ok, version, updatedAt}
//          baseVersion = 불러온 version (처음이면 0). 그 사이 다른 곳에서 저장했으면 409 save_conflict
//          표: supabase_character_saves.sql
//   POST   /account/password {currentPassword, newPassword} → {ok, user, session}  다른 기기 로그인 유지는 끊김
//   POST   /account/delete   {password}                      → {ok}   계정·캐릭터·저장 삭제
//   POST   /account/recover  {loginId, code, newPassword}    → {ok, user, session, recoveryCode}  복구 코드로 비밀번호 다시 정하기
//   POST   /account/recovery-code {password}                 → {ok, recoveryCode}  복구 코드 새로 받기 (옛 코드 무효)
//          가입 응답에도 recoveryCode 가 옴 (표: supabase_account_recovery.sql. 없으면 null)
// 실패: {ok:false, code, error:"한국어 안내"}   토큰 만료: 401 code "token_expired" (게임이 refresh 후 다시 시도)

const crypto = require('crypto');
const { clientIp } = require('./client_ip');

// 붙여넣기 실수(앞뒤 공백, 따옴표, 줄바꿈)는 정리
const clean = (v) => String(v || '').trim().replace(/^['"]|['"]$/g, '').trim();
const SUPABASE_URL = clean(process.env.SUPABASE_URL).replace(/\/+$/, '');
const SECRET_KEY = clean(process.env.SUPABASE_SECRET_KEY);

// ── 게임 버전 확인 (Render 환경 변수로 조절. 비어 있으면 막지 않음) ──
// MIN_GAME_VERSION   : 이보다 오래된 게임은 계정 기능을 못 씀 (426 update_required)
// LATEST_GAME_VERSION: 이보다 오래됐으면 "새 버전이 있습니다" 안내만
// GAME_DOWNLOAD_URL  : 안내에 보여 줄 받는 곳 (선택)
const VERSION_RE = /^\d+(\.\d+){0,3}$/;
const cleanVersion = (v) => { const t = clean(v); return VERSION_RE.test(t) ? t : ''; };
const MIN_GAME_VERSION = cleanVersion(process.env.MIN_GAME_VERSION);
const LATEST_GAME_VERSION = cleanVersion(process.env.LATEST_GAME_VERSION);
const GAME_DOWNLOAD_URL = clean(process.env.GAME_DOWNLOAD_URL);
/** a < b 면 음수. "1.2" 와 "1.2.0" 은 같음. 형식이 틀린 값은 0.0 으로 봄 */
function compareVersions(a, b) {
  const pa = (VERSION_RE.test(a || '') ? a : '0').split('.').map(Number), pb = (VERSION_RE.test(b || '') ? b : '0').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
  return 0;
}
function versionInfo(gameVersion) {
  const v = VERSION_RE.test(gameVersion || '') ? gameVersion : null;
  return {
    yourVersion: v,
    minVersion: MIN_GAME_VERSION || null,
    latestVersion: LATEST_GAME_VERSION || null,
    downloadUrl: GAME_DOWNLOAD_URL || null,
    updateRequired: !!MIN_GAME_VERSION && compareVersions(v, MIN_GAME_VERSION) < 0,	// 버전을 안 보내는 옛 게임도 여기 걸림
    updateAvailable: !!LATEST_GAME_VERSION && compareVersions(v, LATEST_GAME_VERSION) < 0,
  };
}

// 키 '모양'만 알려 줌 (값은 절대 노출하지 않음): 어떤 종류의 키를 넣었는지 확인용
function keyShape(k) {
  if (!k) return 'missing';
  if (k.startsWith('sb_secret_')) return 'sb_secret';
  if (k.startsWith('sb_publishable_')) return 'sb_publishable (공개 키 — 비밀 키가 아님)';
  if (/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(k)) {
    try { return 'legacy_jwt:' + JSON.parse(Buffer.from(k.split('.')[1], 'base64url').toString()).role; } catch { return 'legacy_jwt'; }
  }
  return 'unknown';
}
const EMAIL_DOMAIN = 'koko.local';
const MAX_SLOTS = 3;
const MAX_BODY = 4096;
const MAX_SAVE_BODY = 70 * 1024;	// 캐릭터 저장 요청 (data 는 64KB 까지)
const MAX_SAVE_DATA = 60 * 1024;

const stats = { signups: 0, logins: 0, failedLogins: 0, created: 0, deleted: 0, rateLimited: 0, lastError: null, lastErrorAt: null };

function configured() {
  return Boolean(SUPABASE_URL && SECRET_KEY);
}

// ── 입력 형식 (게임과 같은 규칙) ──
function checkLoginId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_]{4,20}$/.test(id)) return '아이디는 영문, 숫자, _ 로 4~20자입니다.';
  return null;
}
function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 6 || pw.length > 64) return '비밀번호는 6자 이상으로 입력하세요.';
  return null;
}
function checkName(name) {
  if (typeof name !== 'string' || name.length < 2 || name.length > 12) return '캐릭터 이름은 2~12자로 입력하세요.';
  if (!/^[가-힣A-Za-z0-9_]+$/.test(name)) return '캐릭터 이름은 한글, 영문, 숫자, _ 만 쓸 수 있습니다. (띄어쓰기 불가)';
  return null;
}
const toEmail = (loginId) => `${loginId.toLowerCase()}@${EMAIL_DOMAIN}`;
const toLoginId = (email) => String(email || '').replace(new RegExp(`@${EMAIL_DOMAIN.replace('.', '\\.')}$`), '');

// ── 시도 제한 ──
// PC방·학교처럼 여럿이 같은 IP 를 써도 서로 막지 않도록 "실패"만 세고, 주로 아이디별로 제한
// - 로그인/본인 확인 실패: 아이디당 10분에 5번 (성공하면 0으로)
// - 실패 전체: IP 당 10분에 100번 (여러 아이디를 돌아가며 찍어 보는 것 방지)
// - 가입: IP 당 10분에 10번 (계정 대량 생성 방지. 성공도 셈)
const TEN_MIN = 10 * 60 * 1000;
const LIMITS = { idFails: 5, ipFails: 100, ipSignups: 10 };
function slidingWindow(ms) {
  const m = new Map();
  const live = (k) => { const now = Date.now(); const l = (m.get(k) || []).filter((t) => now - t < ms); if (l.length) m.set(k, l); else m.delete(k); return l; };
  return {
    count: (k) => live(k).length,
    add: (k) => { if (m.size > 20000) m.clear(); m.set(k, [...live(k), Date.now()]); },
    clear: (k) => m.delete(k),
  };
}
const loginFails = slidingWindow(TEN_MIN);	// 키: 아이디(소문자)
const ipFails = slidingWindow(TEN_MIN);	// 키: IP
const ipSignups = slidingWindow(TEN_MIN);	// 키: IP
function limited(message) { stats.rateLimited++; return new ApiError(429, 'rate_limited', message); }
function checkFailLimits(ip, id) {
  if (ipFails.count(ip) >= LIMITS.ipFails) throw limited('이 인터넷(IP)에서 실패한 시도가 너무 많습니다. 10분 뒤에 다시 해 주세요.');
  if (id && loginFails.count(id) >= LIMITS.idFails) throw limited('이 아이디로 비밀번호를 너무 많이 틀렸습니다. 10분 뒤에 다시 해 주세요.');
}
function noteFail(ip, id) { ipFails.add(ip); if (id) loginFails.add(id); }
// 실패 응답은 시작 후 최소 1초 뒤에 보냄: 있는 아이디(비밀번호 해시 검사)와 없는 아이디(바로 거절)의
// 응답 시간 차이로 아이디가 있는지 알아내지 못하게
const FAIL_FLOOR_MS = 1000;
async function failFloor(t0) { const wait = FAIL_FLOOR_MS - (Date.now() - t0); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); }

// ── Supabase 호출 ──
async function supa(path, { method = 'GET', body, userToken, prefer } = {}) {
  const headers = { apikey: SECRET_KEY, 'Content-Type': 'application/json' };
  if (userToken) headers.Authorization = `Bearer ${userToken}`;	// RLS 는 이 사용자 기준
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(`${SUPABASE_URL}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text.slice(0, 200) }; }
  return { status: res.status, json };
}

function sessionOf(j) {
  return { access_token: j.access_token, refresh_token: j.refresh_token, expires_in: j.expires_in };
}
function userOf(u) {
  return { id: u.id, loginId: toLoginId(u.email) };
}
function charOf(r) {
  return { id: r.id, name: r.name, modelId: r.model_id, slot: r.slot, createdAt: r.created_at };
}
function isExpired(r) {
  const m = JSON.stringify(r.json || '');
  return r.status === 401 || /JWT expired|PGRST30[1-3]|bad_jwt|invalid JWT/i.test(m);
}

class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function noteError(where, r) {
  stats.lastError = `${where}: ${r.status} ${JSON.stringify(r.json).slice(0, 160)}`;
  stats.lastErrorAt = new Date().toISOString();
  console.warn('[account]', stats.lastError);
}

// ── 각 기능 ──
async function signup(body, ip) {
  const e = checkLoginId(body.loginId) || checkPassword(body.password);
  if (e) throw new ApiError(400, 'invalid', e);
  if (ipSignups.count(ip) >= LIMITS.ipSignups) throw limited('이 인터넷(IP)에서 가입 시도가 너무 많습니다. 10분 뒤에 다시 해 주세요.');
  ipSignups.add(ip);
  const r = await supa('/auth/v1/signup', { method: 'POST', body: { email: toEmail(body.loginId), password: body.password } });
  if (r.status >= 400) {
    const code = r.json && (r.json.error_code || r.json.code);
    if (code === 'user_already_exists' || /already registered/i.test(JSON.stringify(r.json))) throw new ApiError(409, 'id_taken', '이미 사용 중인 아이디입니다.');
    if (code === 'weak_password') throw new ApiError(400, 'weak_password', '비밀번호가 너무 약합니다. 더 길게 만들어 주세요.');
    if (r.status === 429) throw new ApiError(429, 'rate_limited', '가입 요청이 너무 많습니다. 잠시 후 다시 해 주세요.');
    noteError('signup', r);
    throw new ApiError(502, 'server', '가입에 실패했습니다. 잠시 후 다시 해 주세요.');
  }
  if (!r.json || !r.json.access_token) {
    // Confirm email 이 켜져 있으면 토큰 없이 user 만 옴
    noteError('signup(no session)', r);
    throw new ApiError(502, 'confirm_on', '가입은 됐지만 바로 로그인할 수 없습니다. (Supabase 의 Confirm email 설정 확인 필요)');
  }
  stats.signups++;
  // 비밀번호 분실 대비 복구 코드 (실패해도 가입은 됨 → 나중에 계정 관리에서 새로 받기)
  const recoveryCode = await issueRecoveryCode(r.json.user.id, body.loginId).catch(() => null);
  return { user: userOf(r.json.user), session: sessionOf(r.json), recoveryCode };
}

async function login(body, ip) {
  if (checkLoginId(body.loginId) || typeof body.password !== 'string' || !body.password) throw new ApiError(400, 'invalid', '아이디와 비밀번호를 입력하세요.');
  const id = body.loginId.toLowerCase();
  checkFailLimits(ip, id);
  const t0 = Date.now();
  const r = await supa('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: toEmail(body.loginId), password: body.password } });
  if (r.status >= 400) {
    if (r.status === 400) { stats.failedLogins++; noteFail(ip, id); await failFloor(t0); throw new ApiError(401, 'bad_credentials', '아이디 또는 비밀번호가 맞지 않습니다.'); }
    if (r.status === 429) throw new ApiError(429, 'rate_limited', '로그인 요청이 너무 많습니다. 잠시 후 다시 해 주세요.');
    noteError('login', r);
    throw new ApiError(502, 'server', '로그인에 실패했습니다. 잠시 후 다시 해 주세요.');
  }
  stats.logins++;
  loginFails.clear(id);
  return { user: userOf(r.json.user), session: sessionOf(r.json) };
}

async function refresh(body) {
  if (typeof body.refresh_token !== 'string' || !body.refresh_token) throw new ApiError(400, 'invalid', 'refresh_token 이 없습니다.');
  const r = await supa('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: body.refresh_token } });
  if (r.status >= 400) throw new ApiError(401, 'session_expired', '로그인이 만료되었습니다. 다시 로그인해 주세요.');
  return { user: userOf(r.json.user), session: sessionOf(r.json) };
}

async function logout(token) {
  // scope=local: 이 기기 세션만 끝냄 (다른 PC 의 로그인은 유지)
  const r = await supa('/auth/v1/logout?scope=local', { method: 'POST', userToken: token });
  if (r.status >= 400 && r.status !== 401 && r.status !== 403) noteError('logout', r);
  stats.logouts = (stats.logouts || 0) + 1;
  return {};
}

// ── 비밀번호 변경 · 회원 탈퇴 (둘 다 현재 비밀번호를 다시 확인) ──
// 토큰 주인의 이메일로 비밀번호 로그인을 한 번 더 해서 본인 확인 → 새로 받은 세션으로 처리
async function reauth(token, password, ip) {
  if (typeof password !== 'string' || !password) throw new ApiError(400, 'invalid', '현재 비밀번호를 입력하세요.');
  const u = await supa('/auth/v1/user', { userToken: token });
  if (u.status === 401 || u.status === 403) throw new ApiError(401, 'token_expired', '로그인이 만료되었습니다.');
  if (u.status >= 400 || !u.json || !u.json.email) { noteError('reauth user', u); throw new ApiError(502, 'server', '계정 정보를 확인하지 못했습니다.'); }
  const id = toLoginId(u.json.email).toLowerCase();
  checkFailLimits(ip, id);
  const r = await supa('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: u.json.email, password } });
  if (r.status === 400) { stats.failedLogins++; noteFail(ip, id); throw new ApiError(401, 'bad_password', '현재 비밀번호가 맞지 않습니다.'); }
  if (r.status === 429) throw new ApiError(429, 'rate_limited', '요청이 너무 많습니다. 잠시 후 다시 해 주세요.');
  if (r.status >= 400 || !r.json || !r.json.access_token) { noteError('reauth', r); throw new ApiError(502, 'server', '본인 확인에 실패했습니다. 잠시 후 다시 해 주세요.'); }
  if (r.json.user.id !== u.json.id) throw new ApiError(401, 'bad_password', '현재 비밀번호가 맞지 않습니다.');
  loginFails.clear(id);
  return r.json;	// 새 세션 (access_token, refresh_token, user)
}

// ── 복구 코드 (비밀번호 분실 대비. 표: supabase_account_recovery.sql) ──
// 코드: 헷갈리는 글자(0 O 1 I)를 뺀 32글자 중 16자 = 80비트. "ABCD-EFGH-JKLM-NPQR"
// 저장: scrypt(코드, 소금) 해시만. 코드 원문은 만들 때 게임에 한 번 보내고 서버에는 남기지 않음
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newRecoveryCode() {
  const b = crypto.randomBytes(16);
  let s = '';
  for (let i = 0; i < 16; i++) s += CODE_ALPHABET[b[i] & 31];
  return s.match(/.{4}/g).join('-');
}
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function hashCode(code) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(normCode(code), salt, 32).toString('hex')}`;
}
function codeMatches(code, stored) {
  const [kind, salt, hex] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !salt || !hex) return false;
  const want = Buffer.from(hex, 'hex');
  const got = crypto.scryptSync(normCode(code), salt, want.length);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
// 없는 아이디일 때도 같은 시간이 걸리도록 비교할 가짜 해시 (원문은 아무도 모름)
const DUMMY_CODE_HASH = hashCode(crypto.randomBytes(16).toString('hex'));
const recoveryMissing = (r) => r.status === 404 || /PGRST205|account_recovery/.test(JSON.stringify(r.json || ''));

/** 새 코드를 만들어 저장하고 코드 원문을 돌려줌. 표가 없거나 실패하면 null (가입 자체는 막지 않음) */
async function issueRecoveryCode(userId, loginId) {
  const code = newRecoveryCode();
  const r = await supa('/rest/v1/account_recovery?on_conflict=user_id', {
    method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
    body: { user_id: userId, login_id: loginId.toLowerCase(), code_hash: hashCode(code), updated_at: new Date().toISOString() },
  });
  if (r.status >= 400) { noteError('recovery issue', r); return null; }
  return code;
}

// 아이디별 복구 실패 횟수 (IP 제한과 별도로, 한 계정을 여러 곳에서 찍어 보는 것 방지): 1시간에 10번
const recoverFails = new Map();
function recoverLocked(id) {
  const now = Date.now();
  const list = (recoverFails.get(id) || []).filter((t) => now - t < 60 * 60 * 1000);
  recoverFails.set(id, list);
  return list.length >= 10;
}
function noteRecoverFail(id) {
  if (recoverFails.size > 5000) recoverFails.clear();
  recoverFails.set(id, [...(recoverFails.get(id) || []), Date.now()]);
}

async function recoverPassword(body, ip) {
  const id = String(body.loginId || '').toLowerCase();
  if (checkLoginId(id) || !normCode(body.code)) throw new ApiError(400, 'invalid', '아이디와 복구 코드를 입력하세요.');
  const e = checkPassword(body.newPassword);
  if (e) throw new ApiError(400, 'invalid', '새 ' + e);
  checkFailLimits(ip, null);	// 아이디별은 아래 복구 전용 제한 (1시간에 10번)
  if (recoverLocked(id)) throw new ApiError(429, 'rate_limited', '이 아이디로 복구 시도가 너무 많습니다. 1시간 뒤에 다시 해 주세요.');
  const t0 = Date.now();
  const r = await supa(`/rest/v1/account_recovery?select=user_id,code_hash&login_id=eq.${encodeURIComponent(id)}`);
  if (r.status >= 400) {
    noteError('recovery read', r);
    if (recoveryMissing(r)) throw new ApiError(503, 'recovery_not_ready', '복구 기능이 아직 준비되지 않았습니다. (서버 관리자: supabase_account_recovery.sql 실행 필요)');
    throw new ApiError(502, 'server', '복구에 실패했습니다. 잠시 후 다시 해 주세요.');
  }
  const row = Array.isArray(r.json) ? r.json[0] : null;
  const matched = codeMatches(body.code, row ? row.code_hash : DUMMY_CODE_HASH) && !!row;	// 없는 아이디도 해시 비교는 함
  if (!matched) {
    noteRecoverFail(id);
    noteFail(ip, null);
    await failFloor(t0);
    stats.recoverFailed = (stats.recoverFailed || 0) + 1;
    // 아이디가 없는지 코드가 틀렸는지는 알려 주지 않음
    throw new ApiError(401, 'bad_recovery', '아이디 또는 복구 코드가 맞지 않습니다.');
  }
  const u = await supa(`/auth/v1/admin/users/${encodeURIComponent(row.user_id)}`, { method: 'PUT', body: { password: body.newPassword } });
  if (u.status >= 400) {
    const code = u.json && (u.json.error_code || u.json.code);
    if (code === 'weak_password') throw new ApiError(400, 'weak_password', '비밀번호가 너무 약합니다. 더 길게 만들어 주세요.');
    noteError('recovery set password', u);
    throw new ApiError(502, 'server', '비밀번호를 바꾸지 못했습니다. 잠시 후 다시 해 주세요.');
  }
  // 새 비밀번호로 로그인 → 다른 기기의 세션(로그인 유지)은 모두 끊음
  const s = await supa('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: toEmail(id), password: body.newPassword } });
  if (s.status >= 400 || !s.json || !s.json.access_token) { noteError('recovery login', s); throw new ApiError(502, 'server', '비밀번호는 바뀌었습니다. 새 비밀번호로 로그인해 주세요.'); }
  const o = await supa('/auth/v1/logout?scope=others', { method: 'POST', userToken: s.json.access_token });
  if (o.status >= 400) noteError('recovery logout others', o);
  // 쓴 코드는 버리고 새 코드 (한 번만 쓸 수 있음)
  const recoveryCode = await issueRecoveryCode(row.user_id, id);
  recoverFails.delete(id);
  stats.recovered = (stats.recovered || 0) + 1;
  return { user: userOf(s.json.user), session: sessionOf(s.json), recoveryCode };
}

async function newRecoveryCodeFor(token, body, ip) {
  const s = await reauth(token, body.password, ip);
  // 본인 확인용으로 만든 세션은 바로 끝냄 (게임은 원래 토큰을 계속 씀)
  supa('/auth/v1/logout?scope=local', { method: 'POST', userToken: s.access_token }).catch(() => {});
  const recoveryCode = await issueRecoveryCode(s.user.id, toLoginId(s.user.email));
  if (!recoveryCode) throw new ApiError(503, 'recovery_not_ready', '복구 코드를 만들지 못했습니다. 잠시 후 다시 해 주세요.');
  stats.recoveryIssued = (stats.recoveryIssued || 0) + 1;
  return { recoveryCode };
}

async function changePassword(token, body, ip) {
  const e = checkPassword(body.newPassword);
  if (e) throw new ApiError(400, 'invalid', '새 ' + e);
  if (body.newPassword === body.currentPassword) throw new ApiError(400, 'same_password', '새 비밀번호가 지금 비밀번호와 같습니다.');
  const s = await reauth(token, body.currentPassword, ip);
  const r = await supa('/auth/v1/user', { method: 'PUT', userToken: s.access_token, body: { password: body.newPassword } });
  if (r.status >= 400) {
    const code = r.json && (r.json.error_code || r.json.code);
    if (code === 'same_password') throw new ApiError(400, 'same_password', '새 비밀번호가 지금 비밀번호와 같습니다.');
    if (code === 'weak_password') throw new ApiError(400, 'weak_password', '비밀번호가 너무 약합니다. 더 길게 만들어 주세요.');
    noteError('password', r);
    throw new ApiError(502, 'server', '비밀번호를 바꾸지 못했습니다. 잠시 후 다시 해 주세요.');
  }
  // 다른 PC·예전 세션의 로그인 유지(refresh token)를 모두 끊음. 이 요청에서 받은 새 세션만 남김
  const o = await supa('/auth/v1/logout?scope=others', { method: 'POST', userToken: s.access_token });
  if (o.status >= 400) noteError('password logout others', o);
  stats.passwordChanges = (stats.passwordChanges || 0) + 1;
  return { user: userOf(s.user), session: sessionOf(s) };
}

async function deleteAccount(token, body, ip) {
  const s = await reauth(token, body.password, ip);
  // 관리자 삭제 (비밀 키). characters → character_saves 는 on delete cascade 로 함께 지워짐
  const r = await supa(`/auth/v1/admin/users/${encodeURIComponent(s.user.id)}`, { method: 'DELETE' });
  if (r.status >= 400) { noteError('delete account', r); throw new ApiError(502, 'server', '탈퇴 처리에 실패했습니다. 잠시 후 다시 해 주세요.'); }
  tokenCache.clear();
  stats.accountsDeleted = (stats.accountsDeleted || 0) + 1;
  return {};
}

async function listCharacters(token) {
  const r = await supa('/rest/v1/characters?select=id,name,model_id,slot,created_at&order=slot.asc', { userToken: token });
  if (isExpired(r)) throw new ApiError(401, 'token_expired', '로그인이 만료되었습니다.');
  if (r.status >= 400) { noteError('list', r); throw new ApiError(502, 'server', '캐릭터 목록을 불러오지 못했습니다.'); }
  return { characters: (r.json || []).map(charOf) };
}

async function createCharacter(token, body) {
  const slot = Number(body.slot);
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_SLOTS) throw new ApiError(400, 'invalid', '슬롯 번호가 잘못되었습니다.');
  const e = checkName(body.name);
  if (e) throw new ApiError(400, 'invalid', e);
  if (typeof body.modelId !== 'string' || !/^[a-z0-9_]{1,40}$/.test(body.modelId)) throw new ApiError(400, 'invalid', '모델을 골라 주세요.');
  // user_id 는 보내지 않음 → 테이블 기본값 auth.uid() (남의 계정으로 만들 수 없음)
  const r = await supa('/rest/v1/characters', { method: 'POST', userToken: token, prefer: 'return=representation', body: { slot, name: body.name, model_id: body.modelId } });
  if (isExpired(r)) throw new ApiError(401, 'token_expired', '로그인이 만료되었습니다.');
  if (r.status >= 400) {
    const msg = JSON.stringify(r.json || '');
    if (r.json && r.json.code === '23505') {
      if (/name/i.test(msg)) throw new ApiError(409, 'name_taken', '이미 사용 중인 캐릭터 이름입니다.');
      throw new ApiError(409, 'slot_taken', '이미 캐릭터가 있는 슬롯입니다.');
    }
    noteError('create', r);
    throw new ApiError(502, 'server', '캐릭터를 만들지 못했습니다.');
  }
  stats.created++;
  return { character: charOf(r.json[0]) };
}

async function deleteCharacter(token, id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(400, 'invalid', '캐릭터 ID 가 잘못되었습니다.');
  const r = await supa(`/rest/v1/characters?id=eq.${id}`, { method: 'DELETE', userToken: token, prefer: 'return=representation' });
  if (isExpired(r)) throw new ApiError(401, 'token_expired', '로그인이 만료되었습니다.');
  if (r.status >= 400) { noteError('delete', r); throw new ApiError(502, 'server', '캐릭터를 삭제하지 못했습니다.'); }
  if (!Array.isArray(r.json) || r.json.length === 0) throw new ApiError(404, 'not_found', '캐릭터를 찾을 수 없습니다.');
  stats.deleted++;
  return {};
}

async function renameCharacter(token, id, body) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(400, 'invalid', '캐릭터 ID 가 잘못되었습니다.');
  const e = checkName(body.name);
  if (e) throw new ApiError(400, 'invalid', e);
  // 사용자 토큰으로 → RLS: 자기 캐릭터만, 열 권한: name 만
  const r = await supa(`/rest/v1/characters?id=eq.${id}`, { method: 'PATCH', userToken: token, prefer: 'return=representation', body: { name: body.name } });
  if (isExpired(r)) throw new ApiError(401, 'token_expired', '로그인이 만료되었습니다.');
  if (r.status >= 400) {
    if (r.json && r.json.code === '23505') throw new ApiError(409, 'name_taken', '이미 사용 중인 캐릭터 이름입니다.');
    if (r.json && r.json.code === '42501') throw new ApiError(503, 'rename_not_ready', '이름 바꾸기가 아직 준비되지 않았습니다. (서버 설정 필요)');
    noteError('rename', r);
    throw new ApiError(502, 'server', '캐릭터 이름을 바꾸지 못했습니다.');
  }
  if (!Array.isArray(r.json) || r.json.length === 0) throw new ApiError(404, 'not_found', '캐릭터를 찾을 수 없습니다.');
  stats.renamed = (stats.renamed || 0) + 1;
  return { character: charOf(r.json[0]) };
}

// ── 캐릭터별 저장 데이터 (character_saves) ──
const checkCharId = (id) => { if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(400, 'invalid', '캐릭터 ID 가 잘못되었습니다.'); };
const saveOf = (r) => ({ data: r.data, version: r.version, updatedAt: r.updated_at });

async function getSave(token, id) {
  checkCharId(id);
  const r = await supa(`/rest/v1/character_saves?character_id=eq.${id}&select=data,version,updated_at`, { userToken: token });
  if (isExpired(r)) throw new ApiError(401, 'token_expired', '로그인이 만료되었습니다.');
  if (r.status >= 400) { noteError('getSave', r); throw new ApiError(502, 'server', '저장 데이터를 불러오지 못했습니다.'); }
  stats.saveLoads = (stats.saveLoads || 0) + 1;
  return { save: Array.isArray(r.json) && r.json.length ? saveOf(r.json[0]) : null };
}

async function putSave(token, id, body) {
  checkCharId(id);
  const base = Number(body.baseVersion);
  if (!Number.isInteger(base) || base < 0) throw new ApiError(400, 'invalid', 'baseVersion 이 잘못되었습니다.');
  if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) throw new ApiError(400, 'invalid', '저장 데이터 형식이 잘못되었습니다.');
  if (Buffer.byteLength(JSON.stringify(body.data)) > MAX_SAVE_DATA) throw new ApiError(413, 'too_large', '저장 데이터가 너무 큽니다.');
  let r;
  if (base === 0) {
    // 처음 저장: user_id 는 기본값 auth.uid(). 남의 캐릭터 ID 면 RLS(insert 정책)가 막음
    r = await supa('/rest/v1/character_saves', { method: 'POST', userToken: token, prefer: 'return=representation', body: { character_id: id, data: body.data, version: 1 } });
    if (r.json && r.json.code === '23505') throw new ApiError(409, 'save_conflict', '다른 곳에서 먼저 저장된 데이터가 있습니다.');
    if (r.json && (r.json.code === '42501' || r.json.code === '23503')) throw new ApiError(404, 'not_found', '캐릭터를 찾을 수 없습니다.');
  } else {
    // 내가 읽은 version 일 때만 덮어씀 (아니면 0줄 → 충돌)
    r = await supa(`/rest/v1/character_saves?character_id=eq.${id}&version=eq.${base}`, { method: 'PATCH', userToken: token, prefer: 'return=representation', body: { data: body.data, version: base + 1, updated_at: new Date().toISOString() } });
  }
  if (isExpired(r)) throw new ApiError(401, 'token_expired', '로그인이 만료되었습니다.');
  if (r.status >= 400) { noteError('putSave', r); throw new ApiError(502, 'server', '저장하지 못했습니다.'); }
  if (!Array.isArray(r.json) || r.json.length === 0) {
    stats.saveConflicts = (stats.saveConflicts || 0) + 1;
    throw new ApiError(409, 'save_conflict', '다른 곳에서 더 새로 저장된 데이터가 있어 저장하지 않았습니다.');
  }
  stats.saves = (stats.saves || 0) + 1;
  return { version: r.json[0].version, updatedAt: r.json[0].updated_at };
}

// ── HTTP 연결 ──
function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new ApiError(413, 'too_large', '요청이 너무 큽니다.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new ApiError(400, 'invalid', 'JSON 형식이 잘못되었습니다.')); }
    });
    req.on('error', reject);
  });
}

function reply(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

/** /account/ 으로 시작하는 요청이면 처리하고 true */
function handle(req, res) {
  const url = (req.url || '').split('?')[0];
  if (!url.startsWith('/account/')) return false;
  (async () => {
    const gameVersion = clean(req.headers['x-koko-game-version']);
    // 버전 확인은 항상 답함 (게임이 시작할 때 물어봄)
    if (req.method === 'GET' && url === '/account/version') return versionInfo(gameVersion);
    const vi = versionInfo(gameVersion);
    if (vi.updateRequired) {
      stats.oldGameBlocked = (stats.oldGameBlocked || 0) + 1;
      throw new ApiError(426, 'update_required', `게임 버전이 너무 오래되었습니다. 새 버전(${MIN_GAME_VERSION} 이상)을 받아 주세요.` + (GAME_DOWNLOAD_URL ? ` 받는 곳: ${GAME_DOWNLOAD_URL}` : ''));
    }
    if (!configured()) throw new ApiError(503, 'not_configured', '계정 서버가 아직 설정되지 않았습니다.');
    const ip = clientIp(req);
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const needToken = () => { if (!token) throw new ApiError(401, 'no_token', '로그인이 필요합니다.'); return token; };

    if (req.method === 'POST' && url === '/account/signup') return signup(await readBody(req), ip);
    if (req.method === 'POST' && url === '/account/login') return login(await readBody(req), ip);
    if (req.method === 'POST' && url === '/account/refresh') return refresh(await readBody(req));
    if (req.method === 'POST' && url === '/account/logout') return logout(needToken());
    if (req.method === 'GET' && url === '/account/characters') return listCharacters(needToken());
    if (req.method === 'POST' && url === '/account/characters') return createCharacter(needToken(), await readBody(req));
    if (req.method === 'POST' && url === '/account/password') return changePassword(needToken(), await readBody(req), ip);
    if (req.method === 'POST' && url === '/account/recover') return recoverPassword(await readBody(req), ip);
    if (req.method === 'POST' && url === '/account/recovery-code') return newRecoveryCodeFor(needToken(), await readBody(req), ip);
    if (req.method === 'POST' && url === '/account/delete') return deleteAccount(needToken(), await readBody(req), ip);
    const m = url.match(/^\/account\/characters\/([^/]+)$/);
    if (req.method === 'DELETE' && m) return deleteCharacter(needToken(), m[1]);
    if (req.method === 'PATCH' && m) return renameCharacter(needToken(), m[1], await readBody(req));
    const ms = url.match(/^\/account\/characters\/([^/]+)\/save$/);
    if (req.method === 'GET' && ms) return getSave(needToken(), ms[1]);
    if (req.method === 'PUT' && ms) return putSave(needToken(), ms[1], await readBody(req, MAX_SAVE_BODY));
    throw new ApiError(404, 'not_found', '없는 주소입니다.');
  })().then(
    (data) => reply(res, 200, { ok: true, ...data }),
    (err) => {
      if (err instanceof ApiError) return reply(res, err.status, { ok: false, code: err.code, error: err.message });
      stats.lastError = `exception: ${err && err.message}`;
      stats.lastErrorAt = new Date().toISOString();
      console.warn('[account]', stats.lastError);
      reply(res, 502, { ok: false, code: 'server', error: '계정 서버에 연결하지 못했습니다. 잠시 후 다시 해 주세요.' });
    });
  return true;
}

// ── 채팅 닉네임 주인 확인 (server.js 에서 사용) ──
// 캐릭터 이름과 같은 닉네임은 그 캐릭터를 가진 계정만 쓸 수 있음.
// - 이름 주인 찾기: 비밀 키(서버 전용, RLS 우회)로 characters 를 이름으로 조회 → user_id
// - 접속한 사람 확인: 게임이 보낸 로그인 토큰(access_token)으로 /auth/v1/user → user id
const tokenCache = new Map();	// 토큰 → { id, until }  (같은 토큰을 5분 동안 다시 묻지 않음)
async function userIdOfToken(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 4096) return null;
  const hit = tokenCache.get(token);
  if (hit && hit.until > Date.now()) return hit.id;
  const r = await supa('/auth/v1/user', { userToken: token });
  if (r.status === 401 || r.status === 403) return null;	// 만료·가짜 토큰
  if (r.status >= 400 || !r.json || !r.json.id) throw new Error(`auth user ${r.status}`);
  if (tokenCache.size > 500) tokenCache.clear();
  tokenCache.set(token, { id: r.json.id, until: Date.now() + 5 * 60 * 1000 });
  return r.json.id;
}

/**
 * @returns {Promise<{character:boolean, verified?:boolean, userId?:string|null}>}
 *   character=false: 캐릭터 이름이 아님(일반 닉네임 규칙)  / verified: 토큰 주인이 그 캐릭터 주인
 *   Supabase 오류면 throw (호출한 쪽이 일반 규칙으로 처리)
 */
async function checkCharacterNick(nick, token) {
  if (!configured() || checkName(nick)) return { character: false };	// 캐릭터 이름 규칙에 안 맞으면 캐릭터일 수 없음
  const pattern = nick.replace(/[\\%_]/g, (c) => '\\' + c);	// ilike 와일드카드 이스케이프 (대소문자만 무시하고 정확히 일치)
  const r = await supa(`/rest/v1/characters?select=user_id,name&name=ilike.${encodeURIComponent(pattern)}&limit=5`);
  if (r.status >= 400 || !Array.isArray(r.json)) throw new Error(`characters ${r.status}`);
  const row = r.json.find((x) => String(x.name).toLowerCase() === nick.toLowerCase());
  if (!row) return { character: false };
  const userId = token ? await userIdOfToken(token) : null;
  stats.nickChecks = (stats.nickChecks || 0) + 1;
  const verified = !!userId && userId === row.user_id;
  if (!verified) stats.nickRejected = (stats.nickRejected || 0) + 1;
  return { character: true, verified, userId };
}

function info() {
  // 상태 확인용. 키 값은 절대 보여 주지 않음
  let host = null;
  try { host = SUPABASE_URL ? new URL(SUPABASE_URL).host : null; } catch { host = 'invalid url'; }
  return { configured: configured(), supabaseHost: host, key: { shape: keyShape(SECRET_KEY), length: SECRET_KEY.length }, limits: LIMITS, gameVersion: { min: MIN_GAME_VERSION || null, latest: LATEST_GAME_VERSION || null, downloadUrl: GAME_DOWNLOAD_URL || null }, ...stats };
}

module.exports = { handle, info, checkLoginId, checkName, toEmail, checkCharacterNick };
