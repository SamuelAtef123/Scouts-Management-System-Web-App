import webpush from 'web-push';
import { config } from '../config.js';
import { PushSubscription } from '../models/PushSubscription.js';

/*
 * Phone notifications (web push). A member turns them on from the app on each phone; the phone's
 * push service (Google, Apple, Mozilla or Microsoft) gives an address that this server sends short,
 * encrypted messages to. Only those services are accepted as addresses, so the server never sends
 * requests anywhere else.
 */

let ready = false;
let setupError = '';
if (config.push.publicKey && config.push.privateKey) {
  // The push services want an https: or mailto: contact; a computer used for testing has http://localhost.
  const subject = /^(https:|mailto:)/.test(config.push.subject) ? config.push.subject : 'mailto:scouts@localhost';
  try {
    webpush.setVapidDetails(subject, config.push.publicKey, config.push.privateKey);
    ready = true;
  } catch (err) {
    setupError = err.message;
  }
}

export const isPushEnabled = () => ready;

const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;

/** True for an address of a real push service (https). A computer used for testing also allows localhost. */
export function isPushEndpoint(endpoint) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol === 'https:' && PUSH_HOSTS.test(url.hostname)) return true;
  return !config.isProduction && ['localhost', '127.0.0.1'].includes(url.hostname);
}

export function checkPushSetup() {
  if (isPushEnabled()) console.log('Phone notifications are on');
  else if (setupError) console.warn(`Warning: phone notifications are off, the VAPID keys are not right (${setupError}). Make new ones with npm run push-keys`);
  else if (config.isProduction) console.warn('Warning: phone notifications are off (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY not set, see README)');
}

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function deliver(s, m) {
  const payload = JSON.stringify({ title: cut(m.title, 120), body: cut(m.body || '', 240), url: m.url || '/', tag: m.tag, lang: s.lang });
  try {
    await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, payload, { TTL: 2 * 24 * 3600, timeout: 10_000 });
    return true;
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) await PushSubscription.deleteOne({ endpoint: s.endpoint });
    else console.error(`Phone notification failed (${err.statusCode || err.code || 'error'}): ${err.body || err.message}`);
    return false;
  }
}

/** A first notification right after a phone turns them on, so the member sees it works. */
export async function sendWelcome(sub, name) {
  if (!isPushEnabled()) return;
  const first = String(name || '').trim().split(/\s+/)[0];
  await deliver(
    sub,
    sub.lang === 'ar'
      ? { title: `🎉 الإشعارات شغالة يا ${first}!`, body: 'هيوصلك هنا كل جديد: أحداث، مهام، ملفات وأوسمة. كن مستعدًا! ⚜️', url: '/', tag: 'welcome' }
      : { title: `🎉 You're all set, ${first}!`, body: "New events, tasks, file reviews and badges will pop up here. Be prepared! ⚜️", url: '/', tag: 'welcome' }
  );
}

/**
 * Sends a notification to every phone of the given members. `build(lang)` returns
 * { title, body, url, tag } in that phone's language. Phones whose address no longer works
 * (the app was removed or notifications turned off) are forgotten.
 */
export async function sendPush(userIds, build) {
  if (!userIds.length) return 0;
  const subs = await PushSubscription.find({ user: { $in: userIds } }).lean();
  if (!subs.length) return 0;
  if (!isPushEnabled()) {
    if (!config.isProduction) for (const s of subs) console.log(`[push not sent, no VAPID keys] To: ${s.user} | ${build(s.lang).title}`);
    return 0;
  }
  let sent = 0;
  for (let i = 0; i < subs.length; i += 20) {
    await Promise.all(
      subs.slice(i, i + 20).map(async (s) => {
        if (await deliver(s, build(s.lang))) sent += 1;
      })
    );
  }
  return sent;
}
