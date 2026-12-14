-- 캐릭터 이름 바꾸기 허용 (2026-12-14)
-- Supabase 대시보드 → SQL Editor 에 붙여 넣고 Run. 여러 번 실행해도 됨.
-- 로그인한 사람은 "자기 캐릭터의 name 칸"만 바꿀 수 있음 (슬롯·모델·주인은 못 바꿈).
-- 이름 규칙(2~12자, 한글/영문/숫자/_)과 이름 중복 금지는 기존 check 제약과 unique index 가 그대로 지킴.

drop policy if exists "own characters: update" on public.characters;
create policy "own characters: update" on public.characters
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- 열 단위 권한: name 만 update 가능
grant update (name) on public.characters to authenticated;
