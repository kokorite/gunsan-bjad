-- Test58MCP 비밀번호 분실 대비: 복구 코드 (2026-12-14). Supabase SQL Editor 에 통째로 붙여넣고 Run
-- 여러 번 실행해도 안전하게 작성됨
--
-- 규칙
--   · 계정 하나당 복구 코드 1개. 가입할 때 게임 화면에 한 번만 보여 줌 (플레이어가 적어 둠)
--   · 코드는 그대로 저장하지 않음: Render 서버가 scrypt 해시(소금 포함)로 바꿔서 저장
--   · 복구 코드로 비밀번호를 다시 정하면 그 코드는 버리고 새 코드를 줌 (한 번만 쓸 수 있음)
--   · 이 표는 Render 서버(비밀 키 = service_role)만 읽고 씀. 게임 / 로그인한 사용자 / 익명은 접근 불가
--   · 계정을 지우면(탈퇴) 같이 지워짐

create table if not exists public.account_recovery (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  login_id    text not null unique check (login_id = lower(login_id) and char_length(login_id) between 4 and 20),
  code_hash   text not null,
  updated_at  timestamptz not null default now()
);

-- RLS 를 켜고 정책은 만들지 않음 → anon / authenticated 는 한 줄도 못 봄 (service_role 은 RLS 를 무시)
alter table public.account_recovery enable row level security;

revoke all on public.account_recovery from anon;
revoke all on public.account_recovery from authenticated;
grant select, insert, update, delete on public.account_recovery to service_role;
