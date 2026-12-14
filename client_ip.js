// 요청을 보낸 플레이어의 실제 IP
// Render 앞에는 Cloudflare 가 있음. Cloudflare 가 CF-Connecting-IP / True-Client-IP 를 직접 채우고
// 요청자가 보낸 값은 덮어쓰거나(True-Client-IP) 거부함(CF-Connecting-IP) → 위조 불가 (2026-12-14 확인)
// X-Forwarded-For 의 맨 앞 값은 요청자가 마음대로 넣을 수 있으므로 위 헤더가 없을 때(로컬 실행)만 씀
function clientIp(req) {
  const h = (req && req.headers) || {};
  const first = (v) => String(v || '').split(',')[0].trim();
  return first(h['cf-connecting-ip']) || first(h['true-client-ip']) || first(h['x-forwarded-for']) || (req && req.socket && req.socket.remoteAddress) || 'unknown';
}
module.exports = { clientIp };
