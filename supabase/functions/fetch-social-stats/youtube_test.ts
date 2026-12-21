import { isTrustedScheduler, parseYouTubeChannel } from './youtube.ts';

Deno.test('scheduled update requires the exact configured secret', () => {
  if (!isTrustedScheduler('test-secret', 'test-secret')) throw new Error('Valid scheduler rejected');
  if (isTrustedScheduler('wrong-secret', 'test-secret')) throw new Error('Invalid scheduler accepted');
  if (isTrustedScheduler(null, undefined)) throw new Error('Unauthenticated scheduler accepted');
});

Deno.test('hidden subscriber counts do not replace existing counts with zero', () => {
  if (parseYouTubeChannel({ statistics: {} }).subscribers !== null) throw new Error('Missing count overwritten');
  if (parseYouTubeChannel({ statistics: { subscriberCount: '0' } }).subscribers !== 0) throw new Error('Valid zero lost');
  if (parseYouTubeChannel({ statistics: { subscriberCount: '2500000' } }).subscribers !== 2500000) throw new Error('Subscriber limit applied');
});

Deno.test('channel photo prefers the high resolution thumbnail', () => {
  const channel = parseYouTubeChannel({ snippet: { thumbnails: { high: { url: 'high' }, default: { url: 'small' } } } });
  if (channel.avatar !== 'high') throw new Error('Incorrect thumbnail');
});