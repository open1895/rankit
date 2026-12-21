-- chat_messages: fanclub chat only for members, the creator owner and admins
DROP POLICY IF EXISTS "Anyone can view chat messages" ON public.chat_messages;
CREATE POLICY "Public can view general chat messages" ON public.chat_messages
  FOR SELECT TO anon
  USING (is_fanclub = false);
CREATE POLICY "Members can view fanclub chat messages" ON public.chat_messages
  FOR SELECT TO authenticated
  USING (
    is_fanclub = false
    OR creator_id IN (SELECT fm.creator_id FROM public.fanclub_members fm WHERE fm.user_id = (SELECT auth.uid()))
    OR creator_id IN (SELECT c.id FROM public.creators c WHERE c.user_id = (SELECT auth.uid()))
    OR (SELECT public.has_role((SELECT auth.uid()), 'admin'))
  );

-- creator_feed_likes: only the user's own likes
DROP POLICY IF EXISTS "Anyone can view feed likes" ON public.creator_feed_likes;
CREATE POLICY "Users can view own feed likes" ON public.creator_feed_likes
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));
CREATE INDEX IF NOT EXISTS creator_feed_likes_user_id_idx ON public.creator_feed_likes (user_id);

-- season_awards: own awards or admin
DROP POLICY IF EXISTS "Anyone can view season awards" ON public.season_awards;
CREATE POLICY "Users can view own season awards" ON public.season_awards
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR (SELECT public.has_role((SELECT auth.uid()), 'admin'))
  );

-- referral_codes: no listing; lookup of one known code through a function
DROP POLICY IF EXISTS "Anyone can view referral codes" ON public.referral_codes;
CREATE OR REPLACE FUNCTION public.get_referral_bonus(p_code text)
RETURNS integer
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT bonus_votes_earned
  FROM public.referral_codes
  WHERE code = p_code
  LIMIT 1;
$$;
REVOKE EXECUTE ON FUNCTION public.get_referral_bonus(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_referral_bonus(text) TO anon, authenticated, service_role;

-- board_post_comments: only comments of visible posts; admins see all
DROP POLICY IF EXISTS "Anyone can view board post comments" ON public.board_post_comments;
CREATE POLICY "Public can view comments of active posts" ON public.board_post_comments
  FOR SELECT TO anon
  USING (post_id IN (SELECT p.id FROM public.board_posts p WHERE p.is_active = true));
CREATE POLICY "Signed-in users can view comments of active posts" ON public.board_post_comments
  FOR SELECT TO authenticated
  USING (
    post_id IN (SELECT p.id FROM public.board_posts p WHERE p.is_active = true)
    OR (SELECT public.has_role((SELECT auth.uid()), 'admin'))
  );