// 채팅 기록 영구 저장소 (서버가 재시작·잠들기 해도 최근 기록 유지)
//  - UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN 이 있으면 Upstash Redis (Render 배포용, 무료)
//  - 없고 HISTORY_FILE 이 있으면 그 파일(JSON)에 저장 (로컬 테스트용)
//  - 둘 다 없으면 메모리만 (재시작하면 지워짐)
const fs = require('fs');

const KEY = process.env.HISTORY_KEY || 'koko:history';
const RESET_KEY = KEY + ':reset';   // 마지막으로 적용한 기록 초기화 번호

// /status 에 보여 줄 상태 (비밀값은 넣지 않음)
const info = { lastError: null, lastErrorAt: null, saved: 0, loaded: 0, resetId: null, resetApplied: false };
function fail(where, e) { info.lastError = `${where}: ${e.message}`; info.lastErrorAt = new Date().toISOString(); console.error(info.lastError); }

/**
 * @param maxSize 보관할 최근 메시지 수
 * @param resetId 기록 초기화 번호. 저장소에 기록된 번호와 다르면 켜질 때 기록을 한 번 비움
 */
function createStore(maxSize, resetId) {
  info.resetId = resetId || null;
  const url = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || '';
  if (url && token) return upstashStore(url, token, maxSize, resetId);
  if (url || token) info.lastError = `Upstash 설정 불완전: URL ${url ? '있음' : '없음'}, TOKEN ${token ? '있음' : '없음'}`;
  if (process.env.HISTORY_FILE) return fileStore(process.env.HISTORY_FILE, maxSize, resetId);
  return { name: '메모리(재시작하면 지워짐)', load: async () => [], append: () => {}, kv: memoryKv() };
}

function upstashStore(url, token, maxSize, resetId) {
  async function call(path, body) {
    const res = await fetch(url + path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Upstash HTTP ${res.status} ${text.slice(0, 120)}`);
    const out = JSON.parse(text);
    const errs = (Array.isArray(out) ? out : [out]).filter((r) => r && r.error).map((r) => r.error);
    if (errs.length) throw new Error(`Upstash 오류: ${errs.join(' / ').slice(0, 160)}`);
    return out;
  }
  // 저장 순서를 지키려고 한 줄로 이어서 보냄
  let chain = Promise.resolve();
  const r = async (...cmd) => (await call('', cmd)).result;
  return {
    name: 'Upstash Redis',
    // 닉네임 주인 기록용 해시 (nick_registry.js)
    kv: {
      hget: (h, f) => r('HGET', h, f),
      hsetnx: async (h, f, v) => Number(await r('HSETNX', h, f, v)) === 1,
      hset: (h, f, v) => r('HSET', h, f, v),
      hdel: (h, f) => r('HDEL', h, f),
      hlen: async (h) => Number(await r('HLEN', h)),
    },
    host: (() => { try { return new URL(url).host; } catch { return '(주소 형식 오류)'; } })(),
    async load() {
      if (resetId) {
        const cur = (await call('', ['GET', RESET_KEY])).result;
        if (cur !== resetId) {
          // 초기화 번호가 바뀜 → 기록을 비우고 새 번호를 저장 (한 번만 일어남)
          await call('/pipeline', [['DEL', KEY], ['SET', RESET_KEY, resetId]]);
          info.resetApplied = true;
          console.log(`기록 초기화 적용: ${cur || '(없음)'} → ${resetId}`);
          return [];
        }
      }
      const out = await call('', ['LRANGE', KEY, String(-maxSize), '-1']);
      const items = (out.result || []).map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
      info.loaded = items.length;
      return items;
    },
    append(msg) {
      chain = chain
        .then(() => call('/pipeline', [['RPUSH', KEY, JSON.stringify(msg)], ['LTRIM', KEY, String(-maxSize), '-1']]))
        .then(() => { info.saved++; })
        .catch((e) => fail('기록 저장 실패', e));
    },
  };
}

function fileStore(file, maxSize, resetId) {
  let items = [];
  let timer = null;
  return {
    name: `파일(${file})`,
    kv: memoryKv(),
    async load() {
      let cur = null;
      try { cur = fs.readFileSync(file + '.reset', 'utf8').trim(); } catch {}
      if (resetId && cur !== resetId) {
        fs.writeFileSync(file, '[]'); fs.writeFileSync(file + '.reset', resetId);
        info.resetApplied = true;
        return [];
      }
      try { items = JSON.parse(fs.readFileSync(file, 'utf8')).slice(-maxSize); } catch { items = []; }
      return items.slice();
    },
    append(msg) {
      items.push(msg);
      if (items.length > maxSize) items.splice(0, items.length - maxSize);
      clearTimeout(timer);   // 몰아서 0.5초 뒤 한 번에 저장
      timer = setTimeout(() => fs.writeFile(file, JSON.stringify(items), (e) => e && console.error('기록 저장 실패:', e.message)), 500);
    },
  };
}

/** 메모리 해시 (Upstash 없이 실행할 때. 재시작하면 지워짐) */
function memoryKv() {
  const m = new Map();
  const h = (k) => { if (!m.has(k)) m.set(k, new Map()); return m.get(k); };
  return {
    hget: async (k, f) => h(k).get(f) ?? null,
    hsetnx: async (k, f, v) => { if (h(k).has(f)) return false; h(k).set(f, v); return true; },
    hset: async (k, f, v) => { h(k).set(f, v); },
    hdel: async (k, f) => { h(k).delete(f); },
    hlen: async (k) => h(k).size,
  };
}

module.exports = { createStore, info };
