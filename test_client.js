// 채팅 서버 테스트용 봇 클라이언트
// 사용: node test_client.js [닉네임] [보낼 메시지...]
//   메시지를 주면 보내고 2초 뒤 종료, 없으면 계속 접속해서 받은 메시지를 출력 (Ctrl+C 종료)
//   메시지가 "/w 닉 내용" 이면 귓속말, "/who" 면 접속자 목록
// 서버 주소: 환경변수 CHAT_URL (기본 ws://127.0.0.1:8080, 외부 서버는 wss://도메인)

const WebSocket = require('ws');

const url = process.env.CHAT_URL || 'ws://127.0.0.1:8080';
const nick = process.argv[2] || '테스트봇';
const texts = process.argv.slice(3);

function toPacket(t) {
  const w = t.match(/^\/w\s+(\S+)\s+(.+)$/);
  if (w) return { type: 'whisper', to: w[1], text: w[2] };
  if (t === '/who') return { type: 'who' };
  return { type: 'chat', text: t };
}

const ws = new WebSocket(url);
ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', nick })));
ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === 'welcome') {
    console.log(`[welcome] ${m.nick} (접속자 ${m.online}명, 기록 ${m.history.length}개)`);
    for (const t of texts) ws.send(JSON.stringify(toPacket(t)));
    if (texts.length) setTimeout(() => ws.close(), 2000);
  } else if (m.type === 'chat') {
    console.log(`[chat] ${m.nick}: ${m.text}`);
  } else if (m.type === 'whisper') {
    console.log(`[whisper] ${m.from} -> ${m.to}: ${m.text}`);
  } else if (m.type === 'who') {
    console.log(`[who] ${m.users.join(', ')}`);
  } else {
    console.log(`[${m.type}] ${m.text}`);
  }
});
ws.on('error', (e) => { console.error('연결 실패:', e.message); process.exit(1); });
