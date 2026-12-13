// Test58MCP 게임 채팅 서버
// 실행: node server.js
//   PORT          포트 (기본 8080. Render/Fly.io 같은 호스팅은 자동으로 넣어 줌)
//   TLS_CERT/TLS_KEY  인증서 파일 경로를 주면 이 서버가 직접 wss:// 로 동작
//                 (호스팅 서비스가 HTTPS 를 대신 처리하면 필요 없음 → 게임은 wss://도메인 으로 접속)
//   http://주소:포트/health  → "ok" (호스팅의 상태 확인용)
//
// 프로토콜 (모두 JSON 텍스트 1줄)
//   클라이언트 → 서버
//     {"type":"hello","nick":"코코","id":"PC별 비밀ID","token":"로그인 토큰"}  접속 직후 1회. 닉네임 등록
//         id 가 있으면 닉네임 주인 확인 (nick_registry.js)
//         캐릭터 이름과 같은 닉네임은 token(계정 로그인 access_token)의 주인이 그 캐릭터를 가진 경우에만 사용 가능 (account.js)
//     {"type":"chat","text":"안녕"}                  전체 채팅
//     {"type":"whisper","to":"친구","text":"안녕"}    귓속말 (보낸 사람과 받는 사람에게만 전달)
//     {"type":"nick","nick":"새이름","id":"...","token":"..."}       닉네임 변경 (규칙은 hello 와 같음)
//     {"type":"who"}                                 접속자 목록 요청
//   서버 → 클라이언트
//     {"type":"welcome","nick":"코코","online":3,"history":[...]}   등록 완료 + 최근 메시지
//     {"type":"chat","nick":"코코","text":"안녕","ts":1765580000000}
//     {"type":"whisper","from":"코코","to":"친구","text":"안녕","ts":...}
//     {"type":"system","text":"코코 님이 접속했습니다.","online":3,"ts":...}
//     {"type":"who","users":["코코","친구"],"online":2}
//     {"type":"error","text":"..."}
// 차단은 게임(클라이언트)이 저장한 목록으로 화면에서 가립니다.
// 금칙어·도배 방지 규칙은 moderation.js 맨 위 설명 참고.

const fs = require('fs');
const http = require('http');
const https = require('https');
const { WebSocketServer } = require('ws');
const { createStore, info: storeInfo } = require('./history_store');
const mod = require('./moderation');
const { createRegistry, hashId } = require('./nick_registry');
const account = require('./account');

const PORT = Number(process.env.PORT) || 8080;
const MAX_TEXT = 200;          // 메시지 최대 글자 수
const MAX_NICK = 16;           // 닉네임 최대 글자 수
const HISTORY_SIZE = 50;       // 새 접속자에게 보여줄 최근 메시지 수
const HEARTBEAT_MS = 30000;    // 끊긴 연결 정리 주기
// 기록 초기화 번호: 이 값을 다른 문자열로 바꿔 배포하면, 서버가 켜질 때 저장된 채팅 기록을 한 번 모두 지움
//   (예: 테스트 메시지 정리). 같은 값으로 다시 켜지면 아무것도 지우지 않음
const HISTORY_RESET_ID = '2026-12-14-테스트기록정리2';


const history = [];
// 기록 저장소 (Upstash Redis / 파일 / 메모리). 서버가 다시 켜지면 여기서 최근 기록을 불러옴
const store = createStore(HISTORY_SIZE, HISTORY_RESET_ID);
// 닉네임 주인 기록 (같은 저장소 사용)
const registry = createRegistry(store.kv);
const nickInfo = { registered: null, taken: 0, replaced: 0, lastError: null };

// ① HTTP(S) 서버 + 상태 확인 주소. WebSocket 은 같은 포트를 공유
function onHttp(req, res) {
  // 계정 / 캐릭터 API (account.js) — 게임은 Supabase 대신 여기로 요청
  if (account.handle(req, res)) return;
  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }
  if (req.url === '/status') {
    // 저장소 상태 확인용 (토큰 등 비밀값은 보여 주지 않음)
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ store: store.name, host: store.host || null, history: history.length, online: onlineCount(), ...storeInfo, moderation: { words: mod.wordCount(), ...mod.stats }, nicks: nickInfo, account: account.info(), uptimeSec: Math.round(process.uptime()) }, null, 2));
    return;
  }
  res.writeHead(404);
  res.end();
}
const useTls = process.env.TLS_CERT && process.env.TLS_KEY;
const server = useTls
  ? https.createServer({ cert: fs.readFileSync(process.env.TLS_CERT), key: fs.readFileSync(process.env.TLS_KEY) }, onHttp)
  : http.createServer(onHttp);
const wss = new WebSocketServer({ server });

function now() { return Date.now(); }

function clean(text, maxLen) {
  // 제어문자 제거 + 앞뒤 공백 정리 + 길이 제한
  return String(text ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

/** 금칙어 가리기 + 같은 글자 반복 줄이기 */
function filterBad(text) {
  return mod.maskBad(mod.squeezeRepeats(text)).text;
}

function users() {
  return [...wss.clients].filter(c => c.nick).map(c => c.nick);
}

function onlineCount() { return users().length; }

function findByNick(nick) {
  const lower = String(nick ?? '').toLowerCase();
  for (const c of wss.clients) if (c.nick && c.nick.toLowerCase() === lower) return c;
  return null;
}

function uniqueNick(wanted, self) {
  let base = clean(wanted, MAX_NICK).replace(/\s+/g, '_') || '플레이어';   // 귓속말 명령을 위해 공백 금지
  base = filterBad(base);
  const taken = new Set([...wss.clients].filter(c => c !== self && c.nick).map(c => c.nick.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; i < 1000; i++) {
    const cand = (base.slice(0, MAX_NICK - String(i).length) + i);
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  return base + now() % 1000;
}

function refreshNickCount() { registry.count().then((n) => { nickInfo.registered = n; }).catch(() => {}); }

/** 손님용 임시 닉네임 (주인 있는 이름·접속 중인 이름 피함) */
async function guestNick(self) {
  for (let i = 0; i < 20; i++) {
    const cand = `플레이어${1000 + Math.floor(Math.random() * 9000)}`;
    if (!findByNick(cand) && !(await registry.ownerOf(cand))) return cand;
  }
  return uniqueNick('플레이어' + (now() % 100000), self);
}

/**
 * 캐릭터 이름 확인: 'normal'(캐릭터 이름 아님) / 'owner'(이 계정의 캐릭터) / 'denied'(다른 계정의 캐릭터)
 * Supabase 오류면 'normal' (채팅이 멈추지 않게. /status 의 nicks.lastError 에 남김)
 */
async function characterGate(ws, nick, token) {
  try {
    const c = await account.checkCharacterNick(nick, token);
    if (!c.character) return 'normal';
    if (c.verified) { ws.accountUserId = c.userId; return 'owner'; }
    return 'denied';
  } catch (e) {
    nickInfo.lastError = 'character check: ' + e.message;
    console.error('캐릭터 이름 확인 실패:', e.message);
    return 'normal';
  }
}

/** 캐릭터 주인이 접속하면, 그 이름을 쓰던 다른 연결을 정리 (같은 계정/PC 의 예전 연결은 끊고, 남이면 임시 이름으로) */
async function takeOverNick(ws, nick) {
  if (ws.idHash) await registry.force(nick, ws.idHash).catch((e) => { nickInfo.lastError = e.message; });
  const live = findByNick(nick);
  if (!live || live === ws) return;
  if ((live.accountUserId && live.accountUserId === ws.accountUserId) || (ws.idHash && live.idHash === ws.idHash)) {
    nickInfo.replaced++;
    send(live, { type: 'error', text: '다른 곳에서 같은 닉네임으로 접속해 이 연결을 끊습니다.' });
    live.replaced = true;
    live.nick = null;
    live.terminate();
    return;
  }
  const old = live.nick;
  live.nick = await guestNick(live);
  nickInfo.evicted = (nickInfo.evicted || 0) + 1;
  send(live, { type: 'welcome', nick: live.nick, online: onlineCount(), history: [] });
  send(live, { type: 'error', text: `'${old}' 은(는) 다른 계정의 캐릭터 이름이라 닉네임을 ${live.nick}(으)로 바꿨습니다.` });
  system(`${old} 님의 닉네임이 ${live.nick}(으)로 바뀌었습니다.`);
}

const characterTakenNote = (name) => `'${name}' 은(는) 다른 계정의 캐릭터 이름이라 쓸 수 없습니다. 그 캐릭터로 로그인해야 쓸 수 있습니다.`;

/**
 * 닉네임 정하기 (주인 확인 포함)
 * @returns {Promise<{nick:string, note:string|null, taken:boolean}>}
 */
async function assignNick(ws, wanted, token) {
  const base = filterBad(clean(wanted, MAX_NICK).replace(/\s+/g, '_'));   // 귓속말 명령을 위해 공백 금지
  if (!base || base.replace(/\*/g, '') === '') return { nick: await guestNick(ws), note: null, taken: false };
  const gate = await characterGate(ws, base, token);
  if (gate === 'denied') {
    nickInfo.taken++;
    return { nick: await guestNick(ws), note: characterTakenNote(base) + ' (임시 닉네임으로 접속했습니다)', taken: true };
  }
  if (gate === 'owner') {
    await takeOverNick(ws, base);
    refreshNickCount();
    return { nick: base, note: null, taken: false };
  }
  let status;
  try { status = await registry.claim(base, ws.idHash); }
  catch (e) { nickInfo.lastError = e.message; console.error('닉네임 확인 실패:', e.message); return { nick: uniqueNick(base, ws), note: null, taken: false }; }
  refreshNickCount();
  if (status === 'taken') {
    nickInfo.taken++;
    return { nick: await guestNick(ws), note: `'${base}' 닉네임은 다른 사람이 쓰고 있어서 임시 닉네임으로 접속했습니다. (/nick 으로 다른 이름 정하기)`, taken: true };
  }
  const live = findByNick(base);
  if (live && live !== ws && ws.idHash && live.idHash === ws.idHash) {
    // 같은 PC 의 이전 연결(게임 재시작·튕김 후 남은 것) → 끊고 이름을 넘겨받음
    nickInfo.replaced++;
    send(live, { type: 'error', text: '다른 곳에서 같은 닉네임으로 접속해 이 연결을 끊습니다.' });
    live.replaced = true;
    live.nick = null;
    live.terminate();
    return { nick: base, note: null, taken: false };
  }
  return { nick: uniqueNick(base, ws), note: null, taken: false };
}

function send(ws, obj) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}

function broadcast(obj) {
  const data = JSON.stringify(obj);
  for (const c of wss.clients) {
    if (c.readyState === c.OPEN && c.nick) c.send(data);
  }
}

function pushHistory(msg) {
  history.push(msg);
  if (history.length > HISTORY_SIZE) history.shift();
  store.append(msg);
}

function system(text) {
  const msg = { type: 'system', text, online: onlineCount(), ts: now() };
  pushHistory(msg);
  broadcast(msg);
  console.log(`[system] ${text}`);
}

/** 도배 방지 검사. 막히면 본인에게만 안내하고 false */
function allowSend(ws, text) {
  const r = mod.checkSend(ws, text);
  if (!r.ok) send(ws, { type: 'error', text: r.reason });
  return r.ok;
}

wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.nick = null;
  mod.initClient(ws, req);   // 접속 주소(IP) + 도배 방지용 기록
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return send(ws, { type: 'error', text: '잘못된 메시지 형식' }); }

    if (msg.type !== 'hello' && !ws.nick) {
      return send(ws, { type: 'error', text: '먼저 hello 를 보내야 합니다' });
    }

    switch (msg.type) {
      case 'hello': {
        if (ws.nick || ws.helloPending) return;   // 이미 등록됨 / 처리 중
        ws.helloPending = true;
        ws.idHash = hashId(msg.id);
        assignNick(ws, msg.nick, msg.token).then(({ nick, note }) => {
          ws.helloPending = false;
          if (ws.readyState !== ws.OPEN) return;
          ws.nick = nick;
          send(ws, { type: 'welcome', nick: ws.nick, online: onlineCount(), history });
          if (note) send(ws, { type: 'error', text: note });
          system(`${ws.nick} 님이 접속했습니다.`);
        });
        break;
      }
      case 'nick': {
        const nr = mod.checkNick(ws);
        if (!nr.ok) return send(ws, { type: 'error', text: nr.reason });
        if (msg.id && !ws.idHash) ws.idHash = hashId(msg.id);
        const wanted = filterBad(clean(msg.nick, MAX_NICK).replace(/\s+/g, '_'));
        if (!wanted || wanted.toLowerCase() === ws.nick.toLowerCase()) {
          return send(ws, { type: 'welcome', nick: ws.nick, online: onlineCount(), history: [] });
        }
        characterGate(ws, wanted, msg.token).then(async (gate) => {
          if (gate === 'denied') return 'denied';
          if (gate === 'owner') { await takeOverNick(ws, wanted); return 'own'; }
          return registry.claim(wanted, ws.idHash);
        }).then((status) => {
          if (ws.readyState !== ws.OPEN || !ws.nick) return;
          if (status === 'denied') {
            nickInfo.taken++;
            return send(ws, { type: 'error', text: characterTakenNote(wanted) });
          }
          if (status === 'taken') {
            nickInfo.taken++;
            return send(ws, { type: 'error', text: `'${wanted}' 닉네임은 다른 사람이 쓰고 있습니다. 다른 이름을 골라 주세요.` });
          }
          refreshNickCount();
          const old = ws.nick;
          ws.nick = uniqueNick(wanted, ws);
          send(ws, { type: 'welcome', nick: ws.nick, online: onlineCount(), history: [] });
          if (old !== ws.nick) system(`${old} 님이 닉네임을 ${ws.nick}(으)로 바꿨습니다.`);
        }).catch((e) => { nickInfo.lastError = e.message; send(ws, { type: 'error', text: '닉네임 확인에 실패했습니다. 잠시 후 다시 시도하세요.' }); });
        break;
      }
      case 'chat': {
        const text = filterBad(clean(msg.text, MAX_TEXT));
        if (!text || !allowSend(ws, text)) return;
        const out = { type: 'chat', nick: ws.nick, text, ts: now() };
        pushHistory(out);
        broadcast(out);
        console.log(`[chat] ${ws.nick}: ${text}`);
        break;
      }
      case 'whisper': {
        // ② 귓속말: 기록(history)에 남기지 않고 두 사람에게만 전달
        const text = filterBad(clean(msg.text, MAX_TEXT));
        if (!text) return;
        const target = findByNick(msg.to);
        if (!target) return send(ws, { type: 'error', text: `'${clean(msg.to, MAX_NICK)}' 님은 접속해 있지 않습니다.` });
        if (target === ws) return send(ws, { type: 'error', text: '자기 자신에게는 귓속말을 보낼 수 없습니다.' });
        if (!allowSend(ws, text)) return;
        const out = { type: 'whisper', from: ws.nick, to: target.nick, text, ts: now() };
        send(target, out);
        send(ws, out);
        console.log(`[whisper] ${ws.nick} -> ${target.nick}`);   // 내용은 서버 로그에 남기지 않음
        break;
      }
      case 'who': {
        send(ws, { type: 'who', users: users(), online: onlineCount() });
        break;
      }
      default:
        send(ws, { type: 'error', text: `알 수 없는 type: ${msg.type}` });
    }
  });

  ws.on('close', () => {
    if (ws.nick && !ws.replaced) {
      const nick = ws.nick;
      ws.nick = null;
      system(`${nick} 님이 나갔습니다.`);
    }
  });
});

// 응답 없는 연결 정리
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_MS);
wss.on('close', () => clearInterval(heartbeat));

server.on('error', (e) => { console.error('서버 오류:', e.message); process.exit(1); });
// 저장된 기록을 먼저 불러온 뒤 접속을 받음 (불러오기 실패해도 서버는 켜짐)
store.load()
  .then((items) => { history.push(...items.slice(-HISTORY_SIZE)); })
  .catch((e) => { storeInfo.lastError = `기록 불러오기 실패: ${e.message}`; storeInfo.lastErrorAt = new Date().toISOString(); console.error(storeInfo.lastError); })
  .then(() => registry.count().then((n) => { nickInfo.registered = n; }).catch(() => {}))
  .finally(() => {
    server.listen(PORT, () => console.log(`Koko 채팅 서버 실행 중: ${useTls ? 'wss' : 'ws'}://0.0.0.0:${PORT} · 기록 ${history.length}개 (${store.name})`));
  });
