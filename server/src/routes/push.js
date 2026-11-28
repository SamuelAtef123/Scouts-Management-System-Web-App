import { Router } from 'express';
import { PushSubscription } from '../models/PushSubscription.js';
import { asyncHandler, badRequest } from '../utils/httpError.js';
import { config } from '../config.js';
import { isPushEnabled, isPushEndpoint, sendWelcome } from '../services/push.js';

/* Turning phone notifications on and off for the signed-in member, one phone at a time. */
const router = Router();

const MAX_PHONES = 10;
const isKey = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max && /^[A-Za-z0-9_\-=]+$/.test(s);

// The public key the phone needs to subscribe (null when notifications are not set up).
router.get('/key', (_req, res) => res.json({ publicKey: isPushEnabled() ? config.push.publicKey : null }));

router.post(
  '/subscribe',
  asyncHandler(async (req, res) => {
    if (!isPushEnabled()) throw badRequest('Phone notifications are not set up yet');
    const { endpoint, keys } = req.body.subscription || {};
    if (typeof endpoint !== 'string' || endpoint.length > 1000 || !isPushEndpoint(endpoint)) throw badRequest('This browser cannot get notifications');
    if (!isKey(keys?.p256dh, 200) || !isKey(keys?.auth, 100)) throw badRequest('This browser cannot get notifications');
    const lang = req.body.lang === 'ar' ? 'ar' : 'en';
    const before = await PushSubscription.findOne({ endpoint }).select('user').lean();
    // The same phone signed in as someone else now notifies that person.
    const sub = await PushSubscription.findOneAndUpdate(
      { endpoint },
      { user: req.user._id, keys: { p256dh: keys.p256dh, auth: keys.auth }, lang },
      { upsert: true, setDefaultsOnInsert: true, returnDocument: 'after' }
    );
    // A welcome notification when this phone is new for this member (not on every app start).
    if (!before || !before.user.equals(req.user._id)) sendWelcome(sub, req.user.name).catch(() => {});
    // Keep only the newest phones of each member.
    const old = await PushSubscription.find({ user: req.user._id }).sort({ updatedAt: -1 }).skip(MAX_PHONES).select('_id');
    if (old.length) await PushSubscription.deleteMany({ _id: { $in: old.map((s) => s._id) } });
    res.json({ ok: true });
  })
);

// Turn notifications off for one phone (also done when signing out).
router.post(
  '/unsubscribe',
  asyncHandler(async (req, res) => {
    const { endpoint } = req.body;
    if (typeof endpoint === 'string') await PushSubscription.deleteOne({ endpoint, user: req.user._id });
    res.json({ ok: true });
  })
);

export default router;
