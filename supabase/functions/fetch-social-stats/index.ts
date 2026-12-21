import { createClient } from "npm:@supabase/supabase-js@2";
import { isTrustedScheduler, parseYouTubeChannel } from "./youtube.ts";
import { z } from 'npm:zod@3.24.2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';

const requestSchema = z.object({
  scan_all: z.boolean().optional(),
  after_id: z.string().uuid().optional(),
}).passthrough();

const WEIGHTS = {
  youtube: 1.5,
  chzzk: 2.0,
  instagram: 1.2,
  tiktok: 0.8,
};

async function fetchYouTubeChannels(channelIds: string[], apiKey: string): Promise<Map<string, ReturnType<typeof parseYouTubeChannel>>> {
  const channels = new Map<string, ReturnType<typeof parseYouTubeChannel>>();
  if (channelIds.length === 0) return channels;
  try {
    const url = `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&id=${encodeURIComponent(channelIds.join(','))}&key=${apiKey}`;
    const res = await fetch(url);
    if (!res.ok) {
      console.error(`YouTube API error: ${res.status}`);
      return channels;
    }
    const data = await res.json();
    for (const item of data.items || []) channels.set(item.id, parseYouTubeChannel(item));
    return channels;
  } catch (e) {
    console.error("YouTube fetch error:", e);
    return channels;
  }
}

async function fetchChzzkFollowers(channelId: string): Promise<number | null> {
  try {
    const url = `https://api.chzzk.naver.com/service/v1/channels/${channelId}`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    if (!res.ok) {
      console.error(`Chzzk API error: ${res.status}`);
      return null;
    }
    const data = await res.json();
    if (data.content) {
      return data.content.followerCount ?? null;
    }
    return null;
  } catch (e) {
    console.error("Chzzk fetch error:", e);
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const youtubeApiKey = Deno.env.get("YOUTUBE_API_KEY");

    if (!supabaseUrl || !serviceRoleKey) {
      return new Response(JSON.stringify({ error: "Missing server config" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Auth: cron via Authorization Bearer with token from cron_auth_tokens table
    const authHeader = req.headers.get("Authorization");
    const bearer = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
    let isCronCall = isTrustedScheduler(bearer, Deno.env.get("CRON_SECRET"));
    if (bearer && !isCronCall) {
      const adminClient = createClient(supabaseUrl, serviceRoleKey);
      const { data: tokenRow } = await adminClient
        .from("cron_auth_tokens").select("token").eq("name", "default").maybeSingle();
      if (tokenRow?.token && bearer === tokenRow.token) isCronCall = true;
      else if (bearer === serviceRoleKey) isCronCall = true;
    }

    let bodyText = "";
    try { bodyText = await req.text(); } catch { /* empty */ }
    let body: unknown;
    try { body = bodyText ? JSON.parse(bodyText) : {}; } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const validation = requestSchema.safeParse(body);
    if (!validation.success) {
      return new Response(JSON.stringify({ error: validation.error.flatten() }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const parsedBody = validation.data;
    const isInternalCron = false;

    if (!isCronCall && !isInternalCron) {
      // Manual call: require admin role
      if (!authHeader) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
      const authClient = createClient(supabaseUrl, anonKey, {
        global: { headers: { Authorization: authHeader } },
      });
      const { data: { user }, error: authError } = await authClient.auth.getUser();
      if (authError || !user) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey);
      const { data: roleData } = await supabaseAdmin
        .from("user_roles")
        .select("role")
        .eq("user_id", user.id)
        .eq("role", "admin")
        .maybeSingle();

      if (!roleData) {
        return new Response(JSON.stringify({ error: "Forbidden: admin only" }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    console.log(`fetch-social-stats called (cron: ${isCronCall || isInternalCron})`);

    const supabase = createClient(supabaseUrl, serviceRoleKey);

    // Fetch 50 oldest-updated creators to stay within YouTube API quota
    let query = supabase
      .from("creators")
      .select("id, youtube_channel_id, chzzk_channel_id, youtube_subscribers, chzzk_followers, instagram_followers, tiktok_followers, avatar_url")
      .limit(50);
    if (parsedBody.scan_all) {
      query = query.order('id');
      if (parsedBody.after_id) query = query.gt('id', parsedBody.after_id);
    } else query = query.order('last_stats_updated', { ascending: true, nullsFirst: true }).order('id');
    const { data: creators, error: fetchError } = await query;

    if (fetchError) throw fetchError;
    if (!creators || creators.length === 0) {
      if (parsedBody.scan_all) {
        const { error } = await supabase.rpc('batch_recalculate_ranks');
        if (error) throw error;
      }
      return new Response(JSON.stringify({ message: "No creators found", updated: 0, total: 0, next_cursor: null }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let updatedCount = 0;
    const channelIds = creators.map(c => c.youtube_channel_id).filter((id): id is string => Boolean(id));
    const channels = youtubeApiKey ? await fetchYouTubeChannels([...new Set(channelIds)], youtubeApiKey) : new Map<string, ReturnType<typeof parseYouTubeChannel>>();

    for (const creator of creators) {
      let ytSubs = creator.youtube_subscribers;
      let czFollowers = creator.chzzk_followers;
      let changed = false;

      // Fetch YouTube stats if channel ID exists
      const channel = channels.get(creator.youtube_channel_id);
      if (channel) {
        if (channel.subscribers !== null) {
          ytSubs = channel.subscribers;
          changed = true;
        }
        if (channel.avatar) changed = true;
      }

      // Fetch Chzzk stats if channel ID exists
      if (creator.chzzk_channel_id) {
        const followers = await fetchChzzkFollowers(creator.chzzk_channel_id);
        if (followers !== null) {
          czFollowers = followers;
          changed = true;
        }
      }

      if (changed) {
        const rankitScore =
          ytSubs * WEIGHTS.youtube +
          czFollowers * WEIGHTS.chzzk +
          creator.instagram_followers * WEIGHTS.instagram +
          creator.tiktok_followers * WEIGHTS.tiktok;

        const { error: updateError } = await supabase
          .from("creators")
          .update({
            youtube_subscribers: ytSubs,
            chzzk_followers: czFollowers,
            rankit_score: rankitScore,
            last_stats_updated: new Date().toISOString(),
            ...(channel?.avatar && (!creator.avatar_url || creator.avatar_url.includes('placeholder') || creator.avatar_url.includes('yt3.')) ? { avatar_url: channel.avatar } : {}),
          })
          .eq("id", creator.id);

        if (updateError) {
          console.error(`Update error for ${creator.id}:`, updateError);
        } else {
          updatedCount++;
        }
      }
    }

    // Recalculate ranks after stats update
    if ((!parsedBody.scan_all && updatedCount > 0) || (parsedBody.scan_all && creators.length < 50)) {
      const { error } = await supabase.rpc("batch_recalculate_ranks");
      if (error) throw error;
      console.log("Ranks recalculated after stats update");
    }

    return new Response(
      JSON.stringify({ message: `Updated ${updatedCount}/${creators.length} creators`, updated: updatedCount, total: creators.length, next_cursor: parsedBody.scan_all && creators.length === 50 ? creators[creators.length - 1].id : null }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error: any) {
    console.error("fetch-social-stats error:", error);
    return new Response(JSON.stringify({ error: '요청을 처리할 수 없습니다.' }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
