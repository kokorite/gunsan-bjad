-- Test58MCP 캐릭터별 저장 데이터 (2026-12-14). Supabase SQL Editor 에 통째로 붙여넣고 Run
-- 여러 번 실행해도 안전하게 작성됨 (supabase_schema.sql 을 먼저 실행한 상태여야 함)
--
-- 규칙
--   · 캐릭터 하나당 저장 1개 (character_id 가 기본키). 캐릭터를 지우면 저장도 같이 지워짐
--   · data: 게임이 보내는 JSON (지금은 인벤토리: 아이템 개수, 방탄조끼 착용, 퀵바). 최대 64KB
--   · version: 저장할 때마다 1씩 증가. 서버는 "내가 읽은 version 일 때만" 덮어씀
--       → 두 PC 에서 같은 캐릭터로 놀 때 옛날 데이터가 새 데이터를 덮어쓰지 않음
--   · RLS: 로그인한 사용자는 자기 캐릭터의 저장만 읽고 / 만들고 / 고칠 수 있음 (삭제는 캐릭터 삭제로만)

create table if not exists public.character_saves (
  character_id  uuid primary key references public.characters (id) on delete cascade,
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  data          jsonb not null default '{}'::jsonb,
  version       integer not null default 1 check (version >= 1),
  updated_at    timestamptz not null default now(),
  constraint character_saves_size check (octet_length(data::text) <= 65536)
);

alter table public.character_saves enable row level security;

drop policy if exists "own saves: select" on public.character_saves;
drop policy if exists "own saves: insert" on public.character_saves;
drop policy if exists "own saves: update" on public.character_saves;

create policy "own saves: select" on public.character_saves
  for select to authenticated using ((select auth.uid()) = user_id);

-- 만들 때와 고칠 때: 자기 계정 + 자기 캐릭터여야 함 (남의 캐릭터 ID 로 저장 불가)
create policy "own saves: insert" on public.character_saves
  for insert to authenticated with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.characters c where c.id = character_id and c.user_id = (select auth.uid()))
  );

create policy "own saves: update" on public.character_saves
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.characters c where c.id = character_id and c.user_id = (select auth.uid()))
  );

-- 권한: 로그인한 사용자만. delete 는 주지 않음 (캐릭터를 지우면 cascade 로 지워짐)
revoke all on public.character_saves from anon;
revoke all on public.character_saves from authenticated;
grant select, insert, update on public.character_saves to authenticated;
