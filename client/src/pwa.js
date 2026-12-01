import { useEffect, useState } from 'react';
import { api, tokenStore } from './api.js';
import { getLang } from './i18n.jsx';

/*
 * Installing the app on the phone's home screen, and phone notifications (web push).
 * Android/Chrome offers its own "Install" prompt, which we keep and show from our own button; iPhones
 * have no prompt, so they get the "Share, then Add to Home Screen" tip. On iPhone, notifications only
 * work in the app opened from the home screen (iOS 16.4 or newer).
 */

let deferredPrompt = null;
const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn());

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    emit();
  });
}

/**
 * A phone keeps the app from its home screen open in the background for days, so after an update it
 * would go on showing the old version. When the app comes back to the screen, it checks (at most every
 * few minutes) whether the site has a newer version and reloads, unless a form is open.
 */
export function watchForNewVersion() {
  const current = document.querySelector('script[type="module"][src*="/assets/"]')?.getAttribute('src');
  if (!current) return; // the development server
  let lastCheck = Date.now();
  const check = async () => {
    if (document.visibilityState !== 'visible' || Date.now() - lastCheck < 5 * 60 * 1000) return;
    lastCheck = Date.now();
    try {
      const html = await (await fetch('/', { cache: 'no-store' })).text();
      const latest = html.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/)?.[1] || html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
      const busy = document.querySelector('.modal') || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
      if (latest && latest !== current && !busy) window.location.reload();
    } catch {
      /* offline: try again next time */
    }
  };
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
}

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

export const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** { canInstall, install }: canInstall is true when the browser offers its install prompt. */
export function useInstall() {
  const [, tick] = useState(0);
  useEffect(() => {
    const fn = () => tick((n) => n + 1);
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, []);
  const install = async () => {
    const prompt = deferredPrompt;
    if (!prompt) return false;
    deferredPrompt = null;
    emit();
    prompt.prompt();
    const choice = await prompt.userChoice.catch(() => null);
    return choice?.outcome === 'accepted';
  };
  return { canInstall: Boolean(deferredPrompt) && !isStandalone(), install };
}

// ---------- phone notifications ----------

const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;

let keyPromise = null;
const serverKey = () => {
  keyPromise ||= api.get('/push/key').then((d) => d.publicKey).catch(() => ((keyPromise = null), null));
  return keyPromise;
};

/** The service worker, or null when it is not running (waits a few seconds at most). */
async function worker() {
  if (!('serviceWorker' in navigator)) return null;
  return Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 4000))]);
}

async function currentSubscription() {
  const reg = await worker();
  return reg ? reg.pushManager.getSubscription() : null;
}

function keyBytes(base64) {
  const s = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

/**
 * 'hidden' (not set up on the server), 'unsupported', 'install-first' (iPhone, not opened from the
 * home screen), 'blocked', 'on' or 'off'.
 */
export async function pushState() {
  if (!(await serverKey())) return 'hidden';
  // iPhones only allow notifications in the app opened from the home screen.
  if (isIOS() && !isStandalone()) return 'install-first';
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return (await currentSubscription()) && Notification.permission === 'granted' ? 'on' : 'off';
}

const save = (sub) => api.post('/push/subscribe', { subscription: sub.toJSON(), lang: getLang() });

/** Asks for permission and turns notifications on for this phone. Returns the new state. */
export async function turnOnPush() {
  const key = await serverKey();
  if (!key || !pushSupported()) return pushState();
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'blocked' : 'off';
  const reg = await worker();
  if (!reg) return 'unsupported';
  const options = { userVisibleOnly: true, applicationServerKey: keyBytes(key) };
  let sub;
  try {
    sub = await reg.pushManager.subscribe(options);
  } catch {
    // Made with older server keys: start again.
    await (await reg.pushManager.getSubscription())?.unsubscribe();
    sub = await reg.pushManager.subscribe(options);
  }
  await save(sub);
  return 'on';
}

/**
 * Turns notifications off for this phone. Used on sign-out too, so it calls the server directly
 * (an expired session must not sign out again) and always forgets the phone's address.
 */
export async function turnOffPush(token = tokenStore.get()) {
  const sub = await currentSubscription().catch(() => null);
  if (!sub) return 'off';
  if (token) {
    await fetch('/api/push/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => {});
  }
  await sub.unsubscribe().catch(() => {});
  return 'off';
}

/** After signing in or changing the language: keeps the server's copy (and its language) up to date. */
export async function syncPush() {
  if (!pushSupported() || Notification.permission !== 'granted' || !(await serverKey())) return;
  const sub = await currentSubscription();
  if (sub) await save(sub).catch(() => {});
}
