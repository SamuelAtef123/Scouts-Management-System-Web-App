import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import { User } from '../models/User.js';
import { requireAuth, signToken } from '../middleware/auth.js';
import { asyncHandler, badRequest, HttpError } from '../utils/httpError.js';
import { loginFilter, normalizePhone } from '../utils/phone.js';
import { normalizeEmail } from '../utils/email.js';
import { inBackground, sendEmailConfirmCode, sendPasswordReset } from '../services/notify.js';
import { explain } from '../services/mailer.js';
import crypto from 'node:crypto';
import { hasGlobalAccess, isReviewer, canManageUsers, canViewAllTeams, canViewMembers, memberTeams, attendanceTeamOf, attendanceTeamsOf, visibleTeams, canExportAttendance, leaderTeams, ownTeams } from '../utils/access.js';
import { TEAMS } from '../constants.js';
import { ATTENDANCE_ASSIGNMENTS } from '../attendanceAssignments.js';
import { config } from '../config.js';

const router = Router();

// Per internet address. Only failed attempts count: leaders on the same church Wi-Fi share one
// address, so counting successful sign-ins would lock people out at a meeting.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 50,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { message: 'Too many sign-in attempts, please try again in a few minutes' },
});

/** The user object the client works with, including what they are allowed to do. */
export function publicUser(user) {
  return {
    ...user.toJSON(),
    maxUploadMb: config.maxUploadMb, // checked in the browser before a file is uploaded
    permissions: {
      allTeams: hasGlobalAccess(user), // manage events and tasks of every team
      viewAllTeams: canViewAllTeams(user), // see every team's events
      teams: visibleTeams(user, TEAMS), // teams whose events they see (plus whole-group events)
      attendanceTeam: attendanceTeamOf(user), // the team they take attendance for, if any
      attendanceTeams: attendanceTeamsOf(user), // every kadr they take attendance for (Michael: also Morsha7een)
      ownTeams: ownTeams(user), // their own kadrs: their kadr, plus the one they take attendance for
      viewMembers: canViewMembers(user), // Members page: details and attendance %
      memberTeams: memberTeams(user), // teams whose members they can view there
      leadTeams: leaderTeams(user), // kadrs they lead as Kadr Leader (Gawala's also leads Morsha7een)
      manageUsers: canManageUsers(user), // add / edit / deactivate members
      // username -> kadr from attendanceAssignments.js, so the member form can show it while typing
      attendanceAssignments: canManageUsers(user) ? ATTENDANCE_ASSIGNMENTS : undefined,
      reviewMaterials: isReviewer(user), // reviews uploaded files before they go to Google Drive
      exportAttendance: canExportAttendance(user), // saves this year's attendance file to Google Drive
    },
  };
}

// A second limit per username, whatever address the attempts come from (stops password
// guessing spread over many IPs). Only failed attempts count.
const accountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  // The same account typed as a mobile number in different ways (+20…, 01…) counts once.
  keyGenerator: (req) => `user:${JSON.stringify(loginFilter(req.body?.username))}`,
  message: { message: 'Too many wrong passwords for this account. Try again in 15 minutes.' },
});

// Compared against when the username does not exist, so a wrong username takes as long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

router.post(
  '/login',
  loginLimiter,
  accountLimiter,
  asyncHandler(async (req, res) => {
    // The mobile number, the username or a confirmed email: whichever the person remembers.
    const login = String(req.body.username || '').trim();
    const password = String(req.body.password || '');
    if (!login || !password) throw badRequest('Enter your mobile number and password');

    const user = await User.findOne(loginFilter(login)).select('+passwordHash');
    const ok = user ? await user.checkPassword(password) : (await bcrypt.compare(password, DUMMY_HASH), false);
    if (!ok) {
      throw new HttpError(401, 'Wrong mobile number, username or password');
    }
    if (!user.isActive) throw new HttpError(403, 'Your account has been deactivated');

    res.json({ token: signToken(user), user: publicUser(user) });
  })
);

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

router.put(
  '/me/password',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { currentPassword = '', newPassword = '' } = req.body;
    if (String(newPassword).length < 8) throw badRequest('The new password must be at least 8 characters');

    const user = await User.findById(req.user._id).select('+passwordHash');
    if (!(await user.checkPassword(String(currentPassword)))) throw badRequest('Your current password is wrong');

    await user.setPassword(String(newPassword));
    user.mustChangePassword = false;
    await user.save();
    // Other sessions are now signed out; this device gets a fresh session.
    res.json({ ok: true, token: signToken(user) });
  })
);

// Update your own mobile number and/or email (asked on first sign-in, editable on the Profile page).
router.put(
  '/me/profile',
  requireAuth,
  asyncHandler(async (req, res) => {
    if (req.body.phone === undefined && req.body.email === undefined && req.body.newPassword === undefined) throw badRequest('Nothing to update');
    if (req.body.phone !== undefined) {
      const phone = normalizePhone(req.body.phone, { required: true });
      if (phone !== req.user.phone && (await User.exists({ phone, _id: { $ne: req.user._id } }))) {
        throw badRequest('This mobile number is already used by another member');
      }
      req.user.phone = phone;
    }
    // A new (or not yet confirmed) email is not saved yet: a code is sent to it first.
    let codeFor;
    if (req.body.email !== undefined) {
      const email = normalizeEmail(req.body.email, { required: true });
      if (email !== req.user.email || !req.user.emailVerified) {
        if (await User.exists({ email, _id: { $ne: req.user._id } })) throw badRequest('This email is already used by another member');
        codeFor = email;
      }
    }
    // First sign-in with a password someone else set: the person chooses their own here.
    let token;
    if (req.body.newPassword !== undefined) {
      if (!req.user.mustChangePassword) throw badRequest('Use Change password on your Profile page');
      const newPassword = String(req.body.newPassword);
      if (newPassword.length < 8) throw badRequest('The new password must be at least 8 characters');
      if (newPassword === config.defaultMemberPassword) throw badRequest('Choose a password different from the one you were given');
      await req.user.setPassword(newPassword);
      req.user.mustChangePassword = false;
      token = signToken(req.user); // the password change signs out other sessions, this one continues
    }
    await req.user.save();
    if (codeFor) await sendEmailCode(req.user, codeFor);
    res.json({ user: publicUser(req.user), ...(token ? { token } : {}) });
  })
);

// ---------- Confirming an email with a code ----------
const CODE_MINUTES = 15;
const CODE_TRIES = 5;
const RESEND_SECONDS = 60;
const hashCode = (user, code) => crypto.createHash('sha256').update(`${user._id}:${code}`).digest('hex');

/** Emails a new 6-digit code to `email` and remembers it as the address waiting to be confirmed. */
async function sendEmailCode(user, email) {
  const fresh = await User.findById(user._id).select('+emailCodeSentAt');
  if (fresh.emailCodeSentAt && fresh.pendingEmail === email && Date.now() - fresh.emailCodeSentAt < RESEND_SECONDS * 1000) {
    user.pendingEmail = email; // a code for this address was sent a moment ago: keep it
    return;
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await User.updateOne(
    { _id: user._id },
    { pendingEmail: email, emailCodeHash: hashCode(user, code), emailCodeExpires: new Date(Date.now() + CODE_MINUTES * 60 * 1000), emailCodeSentAt: new Date(), emailCodeTries: 0 }
  );
  user.pendingEmail = email;
  try {
    await sendEmailConfirmCode({ name: user.name, email }, code, CODE_MINUTES);
  } catch (err) {
    console.error(`Confirmation code to ${email} failed: ${explain(err)}`);
    throw new HttpError(502, 'The code could not be sent. Please try again in a few minutes.');
  }
}

// POST /api/auth/me/email-code/resend: a new code to the address waiting to be confirmed.
router.post(
  '/me/email-code/resend',
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id).select('+emailCodeSentAt');
    if (!user.pendingEmail) throw badRequest('There is no email waiting to be confirmed');
    if (user.emailCodeSentAt && Date.now() - user.emailCodeSentAt < RESEND_SECONDS * 1000) {
      throw badRequest('Please wait a minute before asking for another code');
    }
    await sendEmailCode(user, user.pendingEmail);
    res.json({ user: publicUser(user) });
  })
);

// POST /api/auth/me/email-code { code }: confirms the waiting email; it becomes the account's email.
router.post(
  '/me/email-code',
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id).select('+emailCodeHash +emailCodeExpires +emailCodeTries');
    if (!user.pendingEmail || !user.emailCodeHash) throw badRequest('There is no email waiting to be confirmed');
    if (user.emailCodeExpires < new Date() || user.emailCodeTries >= CODE_TRIES) {
      throw badRequest('This code has expired. Ask for a new one.');
    }
    const code = String(req.body.code || '').replace(/\D/g, '');
    if (hashCode(user, code) !== user.emailCodeHash) {
      user.emailCodeTries += 1;
      await user.save();
      throw badRequest(user.emailCodeTries >= CODE_TRIES ? 'Too many wrong codes. Ask for a new one.' : 'This code is not correct');
    }
    if (await User.exists({ email: user.pendingEmail, _id: { $ne: user._id } })) throw badRequest('This email is already used by another member');
    user.email = user.pendingEmail;
    user.emailVerified = true;
    user.pendingEmail = undefined;
    user.emailCodeHash = undefined;
    user.emailCodeExpires = undefined;
    user.emailCodeSentAt = undefined;
    user.emailCodeTries = 0;
    await user.save();
    res.json({ user: publicUser(user) });
  })
);

// DELETE /api/auth/me/email-code: stop waiting for a code (e.g. the address was mistyped).
router.delete(
  '/me/email-code',
  requireAuth,
  asyncHandler(async (req, res) => {
    await User.updateOne({ _id: req.user._id }, { $unset: { pendingEmail: '', emailCodeHash: '', emailCodeExpires: '', emailCodeSentAt: '' } });
    res.json({ user: publicUser(await User.findById(req.user._id)) });
  })
);


// ---------- Forgot password ----------
// A one-time link, valid for RESET_MINUTES, is emailed to the account's address. The link holds a
// random secret; only its hash is stored, so the database alone cannot be used to reset a password.
const RESET_MINUTES = 60;
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

// Per internet address (leaders at church share one), every 15 minutes. The link's secret cannot
// be guessed, so these limits only stop someone flooding inboxes or the server.
const limitPer15Min = (limit) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { message: 'Too many requests. Try again in 15 minutes.' },
  });
const forgotLimiter = limitPer15Min(10);
const resetLimiter = limitPer15Min(20);

// POST /api/auth/forgot { login: username or email }. Always answers the same, so it does not
// reveal which usernames or emails exist.
router.post(
  '/forgot',
  forgotLimiter,
  asyncHandler(async (req, res) => {
    const login = String(req.body.login || '').trim();
    if (!login) throw badRequest('Enter your mobile number, username or email');
    // The account the person typed, and only if it has a confirmed email (both conditions must hold).
    const user = await User.findOne({ $and: [loginFilter(login), { isActive: true, email: { $type: 'string' }, emailVerified: true }] });
    if (user) {
      const token = crypto.randomBytes(32).toString('hex');
      user.resetTokenHash = hashToken(token);
      user.resetTokenExpires = new Date(Date.now() + RESET_MINUTES * 60 * 1000);
      await user.save();
      inBackground(sendPasswordReset(user, token, RESET_MINUTES));
    }
    res.json({ ok: true });
  })
);

// POST /api/auth/reset { token, newPassword }: sets the new password and signs the person in.
router.post(
  '/reset',
  resetLimiter,
  asyncHandler(async (req, res) => {
    const token = String(req.body.token || '');
    const newPassword = String(req.body.newPassword || '');
    if (newPassword.length < 8) throw badRequest('The new password must be at least 8 characters');
    const user = token
      ? await User.findOne({ resetTokenHash: hashToken(token), resetTokenExpires: { $gt: new Date() }, isActive: true }).select('+passwordHash')
      : null;
    if (!user) throw badRequest('This link is not valid or has expired. Ask for a new one.');
    await user.setPassword(newPassword); // also cancels the link and signs out other devices
    user.mustChangePassword = false;
    await user.save();
    res.json({ token: signToken(user), user: publicUser(user) });
  })
);

export default router;
