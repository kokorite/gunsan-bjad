// 닉네임 주인 기록 (닉네임 고정)
//
// - 게임은 PC마다 비밀 ID(GUID)를 하나 만들어 저장하고 hello / nick 때 함께 보냄
// - 서버는 ID 를 그대로 저장하지 않고 해시(sha256)만 저장: 닉네임(소문자) → 주인 해시
// - 주인이 있는 닉네임은 그 ID 로만 쓸 수 있음 (꺼져 있는 동안 사칭 방지)
// - 한 ID 는 닉네임을 하나만 가짐: 다른 이름으로 바꾸면 이전 이름은 풀려서 다른 사람이 쓸 수 있음
// - ID 를 안 보내는 손님(예전 게임 빌드, 테스트 봇)은 주인 없는 닉네임만 쓸 수 있고 등록되지 않음
// - 캐릭터 이름과 같은 닉네임은 이 기록보다 계정(캐릭터 주인)이 우선 (server.js characterGate)
// - 저장소: Upstash 해시 koko:nicks / koko:nickof (기록 초기화와 무관하게 유지)

const crypto = require('crypto');

const NICKS = 'koko:nicks';    // 닉네임(소문자) → 주인 해시
const NICKOF = 'koko:nickof';  // 주인 해시 → 닉네임(소문자)

function hashId(id) {
  const s = String(id ?? '').trim();
  if (s.length < 16 || s.length > 64) return null;   // 너무 짧거나 긴 ID 는 손님 취급
  return crypto.createHash('sha256').update('koko-nick:' + s).digest('hex').slice(0, 32);
}

function createRegistry(kv) {
  /** 닉네임 주인 해시 (없으면 null) */
  async function ownerOf(nick) {
    return kv.hget(NICKS, nick.toLowerCase());
  }

  /**
   * 닉네임 사용 요청
   * @returns {Promise<'own'|'free'|'taken'>} own=내 것(등록됨), free=주인 없음(손님이 그냥 씀), taken=다른 사람 것
   */
  async function claim(nick, idHash) {
    const key = nick.toLowerCase();
    let owner = await kv.hget(NICKS, key);
    if (!idHash) return owner ? 'taken' : 'free';
    if (owner && owner !== idHash) return 'taken';
    if (!owner) {
      if (!(await kv.hsetnx(NICKS, key, idHash))) {
        owner = await kv.hget(NICKS, key);   // 거의 동시에 누가 먼저 가져감
        if (owner !== idHash) return 'taken';
      }
    }
    // 이전에 쓰던 닉네임은 풀어 줌 (한 사람 한 이름)
    const prev = await kv.hget(NICKOF, idHash);
    if (prev && prev !== key && (await kv.hget(NICKS, prev)) === idHash) await kv.hdel(NICKS, prev);
    if (prev !== key) await kv.hset(NICKOF, idHash, key);
    return 'own';
  }

  /** 캐릭터 주인으로 확인된 사람에게 닉네임을 넘김 (예전에 다른 PC 가 등록했어도) */
  async function force(nick, idHash) {
    if (!idHash) return;
    const key = nick.toLowerCase();
    await kv.hset(NICKS, key, idHash);
    const prev = await kv.hget(NICKOF, idHash);
    if (prev && prev !== key && (await kv.hget(NICKS, prev)) === idHash) await kv.hdel(NICKS, prev);
    if (prev !== key) await kv.hset(NICKOF, idHash, key);
  }

  const count = () => kv.hlen(NICKS);
  return { ownerOf, claim, force, count };
}

module.exports = { createRegistry, hashId };
