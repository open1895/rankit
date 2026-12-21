export function isTrustedScheduler(token: string | null, secret: string | undefined): boolean {
  return Boolean(token && secret && token === secret);
}

export function parseYouTubeChannel(item: any): { subscribers: number | null; avatar: string | null } {
  const count = item?.statistics?.subscriberCount;
  const parsed = count === undefined ? NaN : Number(count);
  const thumbnails = item?.snippet?.thumbnails;
  return {
    subscribers: Number.isFinite(parsed) && parsed >= 0 ? parsed : null,
    avatar: thumbnails?.high?.url || thumbnails?.medium?.url || thumbnails?.default?.url || null,
  };
}