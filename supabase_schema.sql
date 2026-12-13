-- Test58MCP 캐릭터 테이블 (Supabase SQL Editor 에 통째로 붙여넣고 Run)
-- 여러 번 실행해도 안전하게 작성됨
--
-- 규칙
--   · 한 계정당 슬롯 0~2 (최대 3개), 같은 슬롯에 두 캐릭터 불가
--   · 캐릭터 이름은 전체에서 하나뿐 (대소문자 무시) — 채팅 닉네임으로도 쓰이기 때문
--   · RLS: 로그인한 사용자는 자기 캐릭터만 보고 / 만들고 / 지울 수 있음 (수정은 지금 없음)
--   · user_id 는 기본값 auth.uid() → 남의 계정으로 캐릭터를 만들 수 없음

create table if not exists public.characters (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  slot        smallint not null check (slot between 0 and 2),
  name        text not null check (char_length(name) between 2 and 12 and name ~ '^[가-힣A-Za-z0-9_]+$'),
  model_id    text not null check (model_id ~ '^[a-z0-9_]{1,40}$'),
  created_at  timestamptz not null default now(),
  constraint characters_user_slot_unique unique (user_id, slot)
);

-- 이름 중복 금지 (대소문자 무시). 서버는 오류 메시지의 'name' 으로 이름 중복을 구분하므로 인덱스 이름에 name 을 넣어 둠
create unique index if not exists characters_name_unique on public.characters (lower(name));

-- RLS 켜기
alter table public.characters enable row level security;

drop policy if exists "own characters: select" on public.characters;
drop policy if exists "own characters: insert" on public.characters;
drop policy if exists "own characters: delete" on public.characters;

create policy "own characters: select" on public.characters
  for select to authenticated using ((select auth.uid()) = user_id);

create policy "own characters: insert" on public.characters
  for insert to authenticated with check ((select auth.uid()) = user_id);

create policy "own characters: delete" on public.characters
  for delete to authenticated using ((select auth.uid()) = user_id);

-- 권한: 로그인한 사용자만 (anon 은 아무것도 못 함). update 는 주지 않음
revoke all on public.characters from anon;
revoke all on public.characters from authenticated;
grant select, insert, delete on public.characters to authenticated;

-- 채팅 닉네임 주인 확인 (2026-12-14): 서버(비밀 키 = service_role)가 캐릭터 이름의 주인만 찾을 수 있게
-- 이름과 주인 ID 두 칸만 읽기 허용 (쓰기·다른 칸은 허용하지 않음)
grant select (user_id, name) on public.characters to service_role;
