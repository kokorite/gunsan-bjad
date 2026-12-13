// 채팅 기록 영구 저장소 (서버가 재시작·잠들기 해도 최근 기록 유지)
//  - UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN 이 있으면 Upstash Redis (Render 배포용, 무료)
//  - 없고 HISTORY_FILE 이 있으면 그 파일(JSON)에 저장 (로컬 테스트용)
//  - 둘 다 없으면 메모리만 (재시작하면 지워짐)
const fs = require('fs');

const KEY = process.env.HISTORY_KEY || 'koko:history';

function createStore(maxSize) {
  const url = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || '';
  if (url && token) return upstashStore(url, token, maxSize);
  if (process.env.HISTORY_FILE) return fileStore(process.env.HISTORY_FILE, maxSize);
  return { name: '메모리(재시작하면 지워짐)', load: async () => [], append: () => {} };
}

function upstashStore(url, token, maxSize) {
  async function call(path, body) {
    const res = await fetch(url + path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Upstash HTTP ${res.status}`);
    return res.json();
  }
  // 저장 순서를 지키려고 한 줄로 이어서 보냄
  let chain = Promise.resolve();
  return {
    name: 'Upstash Redis',
    async load() {
      const out = await call('', ['LRANGE', KEY, String(-maxSize), '-1']);
      return (out.result || []).map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
    },
    append(msg) {
      chain = chain
        .then(() => call('/pipeline', [['RPUSH', KEY, JSON.stringify(msg)], ['LTRIM', KEY, String(-maxSize), '-1']]))
        .catch((e) => console.error('기록 저장 실패:', e.message));
    },
  };
}

function fileStore(file, maxSize) {
  let items = [];
  let timer = null;
  return {
    name: `파일(${file})`,
    async load() {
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

module.exports = { createStore };
