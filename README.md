# gunsan-bjad
군산에 백제광고CT서버

## Koko 채팅 서버

게임(Test58MCP)의 인터넷 채팅용 WebSocket 서버입니다.

## 로컬 실행
- `Start_ChatServer.bat` 더블클릭 (처음 한 번은 `ws` 패키지를 자동 설치)
- 주소: `ws://127.0.0.1:8080`, 상태 확인: http://127.0.0.1:8080/health
- 테스트 봇: `node test_client.js 친구 "안녕"` / 귓속말 `node test_client.js 친구 "/w 닉네임 내용"` / 접속자 `"/who"`
  (Git Bash 에서는 `/w` 가 경로로 바뀌므로 `MSYS_NO_PATHCONV=1` 을 앞에 붙이세요)

## 외부 배포 (wss 암호화 연결)
게임 쪽은 주소만 바꾸면 됩니다. 아래 중 하나를 고르세요.

| 방법 | 비용 | 특징 |
|---|---|---|
| Render (render.yaml) | 무료 플랜 있음 | GitHub 저장소 연결만 하면 HTTPS/WSS 자동. 무료는 15분 동안 접속이 없으면 잠들어 첫 접속이 30~60초 느림 |
| Fly.io (Dockerfile) | 소액 | 항상 켜 둘 수 있음, `fly launch` → `fly deploy` |
| 직접 VPS | 월 몇천 원~ | Dockerfile 또는 `node server.js` + Caddy/Nginx 로 HTTPS. 또는 `TLS_CERT`/`TLS_KEY` 환경변수로 이 서버가 직접 wss 처리 |

### Render 예시
1. 이 `ChatServer` 폴더를 GitHub 저장소로 올림
2. Render → New → Blueprint → 저장소 선택 (render.yaml 자동 인식)
3. 배포가 끝나면 주소가 `https://koko-chat-xxxx.onrender.com` 형태로 나옴 → 게임 주소는 `wss://koko-chat-xxxx.onrender.com`

## 채팅 기록 영구 저장 (Upstash Redis, 무료)
서버가 재시작하거나 잠들었다 깨어나도 최근 50개 기록이 남습니다.
1. https://upstash.com 가입 → Redis → Create Database (이름 아무거나, 지역 가까운 곳, Free)
2. 만든 DB 화면의 **REST API** 부분에서 `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` 두 값 복사
3. Render → koko-chat → **Environment** → 두 값을 같은 이름으로 추가 → Save (자동 재배포)
4. Render Logs 에 `기록 N개 (Upstash Redis)` 가 보이면 성공

토큰은 비밀번호와 같으니 저장소(GitHub)에 넣지 마세요. 로컬 테스트는 `HISTORY_FILE=history.json node server.js` 로 파일에 저장할 수 있습니다.

## 게임에서 서버 주소 바꾸기
- `Config/DefaultGame.ini` 의 `[/Script/Test58MCP.KokoChatSubsystem]` → `ServerUrl=wss:koko-chat-xxxx.onrender.com`
  (ini 는 `//` 를 주석으로 처리하므로 `wss:` 뒤에 `//` 없이 적음. 게임이 `wss://` 로 고쳐 줌)
- 실행 옵션: `Test58MCP.exe -KokoChatUrl=wss:koko-chat-xxxx.onrender.com`
- 게임 채팅창에서 바로: `/connect wss://koko-chat-xxxx.onrender.com`

## 채팅창 명령
`/w 닉네임 내용`(귓속말) · `/r 내용`(마지막 귓속말에 답장) · `/who`(접속자) · `/block 닉네임` · `/unblock 닉네임` · `/blocklist` · `/nick 새이름` · `/connect 주소` · `/disconnect` · `/help`
차단 목록과 닉네임은 PC에 저장됩니다(세이브 슬롯 KokoChat).

## 금칙어 · 도배 방지 (moderation.js)

- **금칙어**는 `*`로 가립니다. 대소문자, 글자 사이 기호(`씨.발`), 한 글자씩 띄우기(`씨 발`, `ㅅ ㅂ`)도 잡습니다.
  `다시 발견`, `시발점`처럼 정상 문장은 가리지 않습니다.
- **코드 수정 없이 단어 추가**: Render → koko-chat → Environment에 아래 변수를 넣고 저장하면 됩니다(쉼표로 구분).
  - `BAD_WORDS_EXTRA` = `단어1,단어2` (추가로 가릴 단어)
  - `ALLOW_WORDS_EXTRA` = `단어` (잘못 가려지는 정상 단어)
- **도배 방지**(막힌 메시지는 보내지 않고 본인에게만 안내):
  - 5초에 5개 초과, 30초 안에 같은 말 3번째 → 위반
  - 60초 안에 위반 3번 → 채팅 금지 30초 → 60초 → 120초 … 최대 10분 (접속 주소 기준, 재접속해도 유지)
  - 같은 글자 반복은 8개까지만 남김, 닉네임 변경은 1분에 3번까지
- `/status`의 `moderation`에서 단어 수와 가림/차단/채팅금지 횟수를 볼 수 있습니다.

## 채팅 기록 비우기

`server.js`의 `HISTORY_RESET_ID` 값을 다른 문자열로 바꿔 push 하면, Render가 다시 배포될 때 저장된 기록(Upstash)을 한 번 모두 지웁니다.
같은 값으로 재시작할 때는 지우지 않습니다. `/status`의 `resetApplied`가 `true`면 이번 실행에서 지운 것입니다.

## 닉네임 고정 (nick_registry.js)

- 게임은 PC마다 비밀 ID를 만들어 저장하고 접속할 때 함께 보냅니다. 서버는 ID의 해시만 Upstash(`koko:nicks`, `koko:nickof`)에 저장합니다.
- 한 번 쓴 닉네임은 그 PC만 쓸 수 있습니다. 다른 사람이 같은 이름으로 접속하면 임시 이름(`플레이어1234`)으로 바뀌고 안내가 나갑니다.
- `/nick 새이름`으로 바꾸면 이전 이름은 풀려서 다른 사람이 쓸 수 있습니다.
- 같은 PC가 다시 접속하면(게임 재시작·튕김) 남아 있던 이전 연결을 끊고 이름을 그대로 넘겨받습니다.
- ID를 보내지 않는 예전 게임 빌드와 테스트 봇은 손님으로 취급합니다. 주인 없는 이름만 쓸 수 있고, 등록되지 않습니다.
- `/status`의 `nicks`에서 등록된 이름 수와 거절/넘겨받기 횟수를 볼 수 있습니다.

## 계정 / 캐릭터 API (account.js, 2026-12-14)
게임은 Supabase 에 직접 붙지 않고 이 서버의 `/account/...` 주소를 부릅니다.
- Render 환경변수: `SUPABASE_URL`, `SUPABASE_SECRET_KEY` (비밀 키는 Render 에만. 코드/깃허브/게임 파일에 넣지 않음)
- 아이디는 Supabase Auth 에 `아이디@koko.local` 이메일로 저장 (Supabase 의 Confirm email 은 꺼 둠)
- 캐릭터 요청은 플레이어 로그인 토큰으로 보내므로 RLS 가 적용됨 → 자기 캐릭터만
- 테이블: `supabase_schema.sql` 을 Supabase SQL Editor 에 붙여넣고 실행
- 비밀번호 변경: POST `/account/password` {currentPassword, newPassword} → 새 세션을 돌려주고 다른 PC 의 로그인 유지는 끊음
- 비밀번호 분실 대비(복구 코드): `supabase_account_recovery.sql` 실행 필요. 가입 때 코드를 한 번 보여 주고, POST `/account/recover` {loginId, code, newPassword} 로 비밀번호를 다시 정함. 코드는 scrypt 해시로만 저장
- 회원 탈퇴: POST `/account/delete` {password} → 계정·캐릭터·저장 모두 삭제 (SQL 추가 필요 없음)
- 캐릭터별 저장(인벤토리): `supabase_character_saves.sql` 도 실행. API: GET/PUT `/account/characters/<id>/save` (version 이 맞을 때만 덮어씀)
- 캐릭터 이름 바꾸기: `supabase_character_rename.sql` 실행 필요 (자기 캐릭터의 name 칸만 update 허용). API: PATCH `/account/characters/<id>` {name}. 중복이면 409 name_taken
- 시도 제한: 로그인/본인 확인 실패는 아이디당 10분에 5번(성공하면 초기화), 실패 전체는 IP 당 10분에 100번, 가입은 IP 당 10분에 10번, 복구 코드 실패는 아이디당 1시간에 10번. 현재 값은 `/status` 의 `account.limits`
- 게임 버전 확인: Render 환경 변수 `MIN_GAME_VERSION`(이보다 오래된 게임은 426 update_required, 버전을 안 보내는 옛 게임 포함), `LATEST_GAME_VERSION`(새 버전 안내만), `GAME_DOWNLOAD_URL`(선택). 비워 두면 막지 않음. 게임은 `X-Koko-Game-Version` 헤더로 자기 버전(DefaultGame.ini ProjectVersion)을 보냄. GET `/account/version` 으로 확인
- 상태 확인: `/status` 의 `account` (configured, 가입/로그인 수, 마지막 오류)
