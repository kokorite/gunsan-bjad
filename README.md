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
