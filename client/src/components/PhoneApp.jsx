import { useEffect, useState } from 'react';
import { Bell, BellOff, Share, Smartphone, X } from 'lucide-react';
import { t as tr } from '../i18n.jsx';
import { isIOS, isStandalone, pushState, turnOffPush, turnOnPush, useInstall } from '../pwa.js';
import { ErrorBox, useToast } from './ui.jsx';

/* "Add the app to your home screen" and "Phone notifications": the Home page tip and the Profile card. */

const TIP_KEY = (name) => `scouts_tip_${name}`;
const tipClosed = (name) => {
  try {
    return localStorage.getItem(TIP_KEY(name)) === '1';
  } catch {
    return false;
  }
};
const closeTip = (name) => {
  try {
    localStorage.setItem(TIP_KEY(name), '1');
  } catch {
    /* private mode: the tip comes back next visit */
  }
};

function usePushState() {
  const [state, setState] = useState(null);
  useEffect(() => {
    let live = true;
    pushState()
      .then((s) => live && setState(s))
      .catch(() => live && setState('hidden'));
    return () => {
      live = false;
    };
  }, []);
  return [state, setState];
}

/** Turning notifications on, with a friendly message for each outcome. */
function useTurnOn(setState) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const turnOn = async () => {
    setBusy(true);
    setError('');
    try {
      const next = await turnOnPush();
      setState(next);
      if (next === 'on') toast(tr('Notifications turned on'));
      return next;
    } catch {
      setError(tr('Could not turn on notifications. Try again.'));
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, turnOn };
}

/** On the Home page: first "add the app to your home screen", then "get notifications". */
export function PhoneTips() {
  const { canInstall, install } = useInstall();
  const [push, setPush] = usePushState();
  const [closed, setClosed] = useState(() => ({ install: tipClosed('install'), push: tipClosed('push') }));
  const { busy, error, turnOn } = useTurnOn(setPush);
  const close = (name) => {
    closeTip(name);
    setClosed((c) => ({ ...c, [name]: true }));
  };

  const iosTip = isIOS() && !isStandalone();
  if (!closed.install && (canInstall || iosTip)) {
    return (
      <div className="review-banner phone-tip">
        <span className="review-banner-icon">{iosTip && !canInstall ? <Share size={20} /> : <Smartphone size={20} />}</span>
        <span className="phone-tip-text">
          <strong>{tr('Add the app to your home screen')}</strong>
          <span className="muted">
            {iosTip && !canInstall ? tr('In Safari, tap Share, then “Add to Home Screen”.') : tr('It opens full screen, like a normal app.')}
          </span>
        </span>
        {canInstall && (
          <button type="button" className="btn btn-primary btn-sm" onClick={async () => (await install()) && close('install')}>
            {tr('Install')}
          </button>
        )}
        <button type="button" className="icon-btn" onClick={() => close('install')} aria-label={tr('Not now')} title={tr('Not now')}>
          <X size={18} />
        </button>
      </div>
    );
  }
  if (!closed.push && push === 'off') {
    return (
      <div className="review-banner phone-tip">
        <span className="review-banner-icon">
          <Bell size={20} />
        </span>
        <span className="phone-tip-text">
          <strong>{tr('Get notifications on this phone')}</strong>
          <span className="muted">{tr('New events, tasks assigned to you, file reviews and badges.')}</span>
          {error && <span className="phone-tip-error">{error}</span>}
        </span>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={async () => (await turnOn()) === 'on' && close('push')}>
          {tr('Turn on')}
        </button>
        <button type="button" className="icon-btn" onClick={() => close('push')} aria-label={tr('Not now')} title={tr('Not now')}>
          <X size={18} />
        </button>
      </div>
    );
  }
  return null;
}

/** On the Profile page: notifications on/off for this phone, and the install button when offered. */
export function NotificationsCard() {
  const { canInstall, install } = useInstall();
  const [state, setState] = usePushState();
  const { busy, error, turnOn } = useTurnOn(setState);
  const toast = useToast();
  const [offBusy, setOffBusy] = useState(false);

  if (!state || (state === 'hidden' && !canInstall)) return null;

  const turnOff = async () => {
    setOffBusy(true);
    setState(await turnOffPush());
    setOffBusy(false);
    toast(tr('Notifications turned off'));
  };

  const text = {
    on: tr('On for this phone: new events, tasks assigned to you, file reviews and badges.'),
    off: tr('Get a notification on this phone for new events, tasks assigned to you, file reviews and badges.'),
    blocked: tr('Notifications are blocked for this app. Allow them in your phone settings, then come back.'),
    'install-first': tr('On iPhone, first add the app to your home screen (in Safari: Share, then “Add to Home Screen”), then open it from there.'),
    unsupported: tr('This browser cannot show notifications.'),
  }[state];

  return (
    <section className="card">
      <h2 className="card-title">
        {state === 'on' ? <Bell size={18} /> : <BellOff size={18} />} {tr('Phone notifications')}
      </h2>
      {text && <p className="muted notify-text">{text}</p>}
      {error && <ErrorBox message={error} />}
      <div className="notify-actions">
        {state === 'off' && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={turnOn}>
            <Bell size={18} /> {busy ? tr('Turning on…') : tr('Turn on')}
          </button>
        )}
        {state === 'on' && (
          <button type="button" className="btn btn-ghost" disabled={offBusy} onClick={turnOff}>
            <BellOff size={18} /> {tr('Turn off')}
          </button>
        )}
        {canInstall && (
          <button type="button" className="btn btn-ghost" onClick={install}>
            <Smartphone size={18} /> {tr('Add to home screen')}
          </button>
        )}
      </div>
    </section>
  );
}
