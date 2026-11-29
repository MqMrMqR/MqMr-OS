-- Apply after the deployed homepage uses read_public_profile.
drop policy profile_is_public on public.profile_homepage;
revoke select on public.profile_homepage from anon;
