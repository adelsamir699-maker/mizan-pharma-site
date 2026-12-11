-- ============================================================
-- ترحيل ٥١: فلاج «النسخة المكتبية» لكل شركة (desktop_allowed)
-- ============================================================
-- المشكلة (فحص الكود 11/12): زرار تنزيل النسخة المكتبية في لوحة «الاشتراك» عند العميل
-- كان بيظهر لأي شركة اشتراكها ساري، لأن الشرط الوحيد كان licEntitled(acc) = allowed من
-- mizan_access، و organizations.plan_status افتراضي 'active' ⇒ شركة جديدة (حتى تجريبية)
-- ما فعّلهاش عادل من لوحة الترخيص كانت بتشوف الزرار.
--
-- الحل: عمود صريح على الشركة + ثلاث دوال صغيرة:
--   • mizan_desktop_allowed()        → للتطبيق: هل شركة المستخدم الحالي مفعّلة للنسخة المكتبية؟
--   • mizan_admin_desktop_list()     → للمالك: فلاج كل الشركات (لوحة الترخيص)
--   • mizan_admin_set_desktop(org,on)→ للمالك فقط: فتح/قفل الفلاج
-- **مافيش أي لمس لـ mizan_access ولا mizan_admin_set_sub** (توقيعاتهم وأجسامهم زي ما هي)
-- ولا لأي جدول/سطر بيانات تاني. الافتراضي false ⇒ مفيش شركة هتشوف الزرار غير لما عادل يفعّلها.
-- عادل نفسه (is_superadmin) بيشوف الزرار دايمًا من الواجهة، زي ما هو.
--
-- ⚠️ ما ينفّذش غير بأمر عادل الصريح.
-- ============================================================

alter table public.organizations add column if not exists desktop_allowed boolean not null default false;

-- ١) للتطبيق: فلاج شركة المستخدم الحالي (بلا وسائط، بلا كشف أي شركة تانية)
create or replace function public.mizan_desktop_allowed()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(o.desktop_allowed, false)
  from public.profiles p
  join public.organizations o on o.id = p.org_id
  where p.id = auth.uid()
  limit 1;
$$;
revoke all on function public.mizan_desktop_allowed() from public, anon;
grant execute on function public.mizan_desktop_allowed() to authenticated;

-- ٢) للمالك: قراءة الفلاج لكل الشركات (لوحة الترخيص)
create or replace function public.mizan_admin_desktop_list()
returns table (org_id uuid, desktop_allowed boolean)
language sql
stable
security definer
set search_path = public
as $$
  select o.id, coalesce(o.desktop_allowed, false)
  from public.organizations o
  where exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_superadmin is true)
  order by o.created_at desc;
$$;
revoke all on function public.mizan_admin_desktop_list() from public, anon;
grant execute on function public.mizan_admin_desktop_list() to authenticated;

-- ٣) للمالك فقط: فتح/قفل الفلاج لشركة
create or replace function public.mizan_admin_set_desktop(p_org uuid, p_on boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and is_superadmin is true) then
    raise exception 'غير مصرح';
  end if;
  update public.organizations set desktop_allowed = coalesce(p_on, false) where id = p_org;
  if not found then
    raise exception 'الشركة غير موجودة';
  end if;
end $$;
revoke all on function public.mizan_admin_set_desktop(uuid, boolean) from public, anon;
grant execute on function public.mizan_admin_set_desktop(uuid, boolean) to authenticated;

-- فحص بعد التنفيذ (قراءة فقط):
--   select count(*) filter (where desktop_allowed) as مفعّلة, count(*) as الكل from public.organizations;
-- المتوقع بعد الترحيل: مفعّلة = 0 (مفيش شركة بتشوف الزرار لحد ما عادل يفعّلها).
