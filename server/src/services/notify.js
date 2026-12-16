import { config } from '../config.js';
import { User } from '../models/User.js';
import { ATTENDANCE_ASSIGNMENTS, SEPARATE_ATTENDANCE } from '../attendanceAssignments.js';
import { ATTENDANCE_EVENT_TYPES, LED_BY, SEPARATE_TEAMS } from '../constants.js';
import { explain, sendEmail, sendToMany } from './mailer.js';
import { sendPush } from './push.js';

/*
 * The automatic emails: short, upbeat, in English with friendly Egyptian Arabic below, and a button
 * that opens the app.
 * The same news also goes as a short phone notification to members who turned those on (in their
 * phone's language; see push.js). Emails need a confirmed email, notifications do not.
 * They are sent in the background: saving an event or task never waits for them, and a failed
 * email is only logged.
 */

const KADR_AR = { Ashbal: 'أشبال', Zahrat: 'زهرات', Kashafeen: 'كشافين', Morshedat: 'مرشدات', Gawala: 'جوالة', Morsha7een: 'مرشحين' };
const TYPE = {
  team_session: ['Kadr Session', 'جلسة كدر'],
  preparation_meeting: ['Preparation Meeting', 'اجتماع تحضيري'],
  gawala_session: ['Gawala Session', 'جلسة الجوالة'],
  other: ['Others', 'أخرى'],
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Names, titles, file names and notes keep their own direction inside a sentence in the other
// language (an English title inside an Arabic sentence), like the app's <bdi>: Unicode isolates.
const iso = (s) => `\u2068${esc(s)}\u2069`;
const TZ = process.env.TZ || 'Africa/Cairo';
const when = (date, locale) =>
  date ? new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TZ }).format(new Date(date)) : '';
const dayOnly = (date, locale) => new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ }).format(new Date(date));
const AR = 'ar-EG-u-nu-latn';
const firstName = (name) => String(name || '').trim().split(/\s+/)[0];
const link = (path) => `${config.email.appUrl}${path}`;

/**
 * One email: a big emoji badge, the English part, a dashed line, the Arabic part (right to left),
 * a button, and the scout footer. `en` / `ar` are lists of lines; the first line is the greeting.
 */
function layout({ icon, en, ar, button }) {
  const block = (lines, dir) =>
    `<div dir="${dir}" style="text-align:${dir === 'rtl' ? 'right' : 'left'};font-size:15px;line-height:1.65;color:#1a1f36">` +
    lines.map((l, i) => (i === 0 ? `<p style="margin:0 0 10px;font-size:19px;font-weight:bold;color:#1f2a5e">${l}</p>` : `<p style="margin:0 0 8px">${l}</p>`)).join('') +
    '</div>';
  const html = `<!doctype html><html><body style="margin:0;background:#f1ebfa;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 4px 18px rgba(31,42,94,0.12)">
<div style="background:#1f2a5e;color:#ffffff;padding:14px 22px;font-weight:bold;font-size:15px">Light of the World ⚜️ <span style="float:right">نور العالم</span></div>
<div style="height:5px;background:linear-gradient(90deg,#e3a400,#6d3fb5,#1e9e4a,#d7262e)"></div>
<div style="padding:24px 24px 8px">
<div style="text-align:center;margin:0 0 14px"><span style="display:inline-block;width:64px;height:64px;line-height:64px;border-radius:50%;background:#f1ebfa;font-size:32px">${icon}</span></div>
${block(en, 'ltr')}
<hr style="border:none;border-top:2px dashed #cfc6ea;margin:18px 0">
${block(ar, 'rtl')}
${button ? `<p style="text-align:center;margin:24px 0 10px"><a href="${esc(button.href)}" style="display:inline-block;background:#6d3fb5;color:#ffffff;text-decoration:none;padding:13px 26px;border-radius:999px;font-weight:bold;font-size:15px">${esc(button.label)}</a></p>` : ''}
</div>
<div style="background:#f8f9fc;color:#6b7190;font-size:12px;text-align:center;padding:12px 16px">⚜️ Light of the World · St. Mary Church, Garden City Scouts · Be prepared! · كن مستعدًا!</div>
</div></body></html>`;
  const strip = (l) => l.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const text = [...en.map(strip), '', ...ar.map(strip), ...(button ? ['', `${button.label}: ${button.href}`] : []), '', '⚜️ Light of the World · Be prepared!'].join('\n');
  return { html, text };
}

const b = (s) => `<b>${iso(s)}</b>`;
const note = (s, dir) => `💬 <i>${dir === 'rtl' ? `«${iso(s)}»` : `“${iso(s)}”`}</i>`;

/** People to tell about a new event: its kadr (or everyone for a whole-group event), plus the
 *  Database member who takes that kadr's attendance, the Group Leader and the Group Leader Helpers.
 *  Never the person who created it. */
async function eventRecipients(event, creatorId) {
  const base = { isActive: true, _id: { $ne: creatorId } };
  // Whole-group Others events: everyone except Morsha7een, who do not see them.
  // Gawala Sessions: everyone, Morsha7een included.
  if (!event.team && event.type === 'gawala_session') return User.find(base).select('name email emailVerified');
  if (!event.team) return User.find({ ...base, team: { $nin: SEPARATE_TEAMS } }).select('name email emailVerified');
  // Morsha7een's attendance is taken by Michael (SEPARATE_ATTENDANCE): he hears about its events.
  const extra = SEPARATE_ATTENDANCE[event.team] ? [{ role: 'database_team', username: SEPARATE_ATTENDANCE[event.team] }] : [];
  // A kadr led by another kadr's Kadr Leader (Morsha7een: the Gawala Kadr Leader) tells that leader too.
  if (LED_BY[event.team]) extra.push({ role: 'team_leader', team: LED_BY[event.team] });
  const recorders = ATTENDANCE_EVENT_TYPES.includes(event.type)
    ? Object.entries(ATTENDANCE_ASSIGNMENTS).filter(([, team]) => team === event.team).map(([u]) => u)
    : [];
  return User.find({ ...base, $or: [{ team: event.team }, { username: { $in: recorders } }, { role: { $in: ['scout_leader', 'scout_leader_helper'] } }, ...extra] }).select('name email emailVerified');
}

const canEmail = (p) => Boolean(p.email && p.emailVerified);
const P = 'name email emailVerified';
/** The member, if still active and not the person who did the action. */
async function person(id, actorId) {
  const p = await User.findOne({ _id: id, isActive: true }).select(P);
  return p && !(actorId && p._id.equals(actorId)) ? p : null;
}
const pushLog = (n, what) => n && console.log(`Sent ${n} phone notification(s) about ${what}`);

export async function notifyEventCreated(event, creator) {
  const everyone = await eventRecipients(event, creator._id);
  const people = everyone.filter(canEmail);
  const [typeEn, typeAr] = TYPE[event.type] || TYPE.other;
  const whoEn = event.team ? `${event.team}` : 'everyone';
  const whoAr = event.team ? `كدر ${KADR_AR[event.team] || event.team}` : 'كل المجموعة';
  const place = event.location ? ` · 📍 ${iso(event.location)}` : '';
  const sent = await sendToMany(people, (p) => ({
    subject: `⛺ Heads up, ${whoEn}! ${event.title} is coming · حدث جديد لـ${whoAr}`,
    ...layout({
      icon: '⛺',
      en: [
        `Hey ${iso(firstName(p.name))}! 👋`,
        `Something new just landed on the ${event.team ? `${iso(event.team)} ` : 'group '}calendar:`,
        `⛺ ${b(event.title)} (${typeEn})`,
        `🗓️ ${esc(when(event.startDate, 'en-GB'))}${place}`,
        `Added by ${iso(creator.name)}. See you there, be prepared! 💪`,
      ],
      ar: [
        `أهلًا يا ${iso(firstName(p.name))}! 👋`,
        `فيه حاجة جديدة على جدول ${whoAr}:`,
        `⛺ ${b(event.title)} (${typeAr})`,
        `🗓️ ${esc(when(event.startDate, AR))}${place}`,
        `أضافها ${iso(creator.name)}. مستنيينك، كن مستعدًا! 💪`,
      ],
      button: { label: 'See the event → شوف الحدث', href: link(`/events/${event._id}`) },
    }),
  }));
  if (sent) console.log(`Emailed ${sent} member(s) about the new event "${event.title}"`);
  const where = event.location ? ` · ${event.location}` : '';
  pushLog(
    await sendPush(everyone.map((p) => p._id), (lang) =>
      lang === 'ar'
        ? { title: `⛺ حدث جديد: ${event.title}`, body: `${whoAr} · ${when(event.startDate, AR)}${where}`, url: `/events/${event._id}`, tag: `event-${event._id}` }
        : { title: `⛺ New event: ${event.title}`, body: `${event.team || 'Whole group'} · ${when(event.startDate, 'en-GB')}${where}`, url: `/events/${event._id}`, tag: `event-${event._id}` }
    ),
    `the new event "${event.title}"`
  );
}

export async function notifyTaskAssigned(task, event, assigner) {
  const p = await person(task.assignee, assigner._id);
  if (!p) return;
  const due = (lang) => (task.dueDate ? (lang === 'ar' ? ` · التسليم: ${dayOnly(task.dueDate, AR)}` : ` · due ${dayOnly(task.dueDate, 'en-GB')}`) : '');
  pushLog(
    await sendPush([p._id], (lang) =>
      lang === 'ar'
        ? { title: `🎯 مهمة جديدة: ${task.title}`, body: `لـ ${event.title}${due(lang)}`, url: `/events/${event._id}`, tag: `task-${task._id}` }
        : { title: `🎯 New mission: ${task.title}`, body: `For ${event.title}${due(lang)}`, url: `/events/${event._id}`, tag: `task-${task._id}` }
    ),
    `the task "${task.title}"`
  );
  if (!canEmail(p)) return;
  await sendEmail({
    to: p.email,
    subject: `🎯 New mission for you: ${task.title} · مهمة جديدة ليك`,
    ...layout({
      icon: '🎯',
      en: [
        `Mission incoming, ${iso(firstName(p.name))}! 🎯`,
        `${iso(assigner.name)} picked you for this one:`,
        `📝 ${b(task.title)}, for <i>${iso(event.title)}</i>`,
        ...(task.dueDate ? [`⏰ Due ${esc(dayOnly(task.dueDate, 'en-GB'))}`] : []),
        "You've got this! Upload your file in the app when it's ready.",
      ],
      ar: [
        `مهمة جديدة يا ${iso(firstName(p.name))}! 🎯`,
        `${iso(assigner.name)} اختارك للمهمة دي:`,
        `📝 ${b(task.title)}، لـ <i>${iso(event.title)}</i>`,
        ...(task.dueDate ? [`⏰ التسليم: ${esc(dayOnly(task.dueDate, AR))}`] : []),
        'قدّها وقدود! ارفع ملفك في التطبيق لما يجهز.',
      ],
      button: { label: 'Open my task → افتح المهمة', href: link(`/events/${event._id}`) },
    }),
  });
  console.log(`Emailed the assignee about the task "${task.title}"`);
}

export async function notifyFileReviewed(task, material, reviewer, approved) {
  const p = await person(material.uploadedBy, reviewer._id);
  if (!p) return;
  const url = `/events/${task.event}`;
  pushLog(
    await sendPush([p._id], (lang) => {
      const tag = `file-${material._id}`;
      if (approved)
        return lang === 'ar'
          ? { title: `✅ تم اعتماد ${material.fileName}`, body: material.reviewNote ? `${reviewer.name}: «${material.reviewNote}»` : `عاش! ${reviewer.name} اعتمد ملفك لمهمة ${task.title}.`, url, tag }
          : { title: `✅ ${material.fileName} is approved`, body: material.reviewNote ? `${reviewer.name}: “${material.reviewNote}”` : `Nailed it! ${reviewer.name} approved your file for ${task.title}.`, url, tag };
      return lang === 'ar'
        ? { title: `🔁 تعديل بسيط على ${material.fileName}`, body: `${reviewer.name}: «${material.reviewNote}»`, url, tag }
        : { title: `🔁 A small change on ${material.fileName}`, body: `${reviewer.name}: “${material.reviewNote}”`, url, tag };
    }),
    `the review of "${material.fileName}"`
  );
  if (!canEmail(p)) return;
  const name = iso(firstName(p.name));
  const button = { label: 'Open the task → افتح المهمة', href: link(`/events/${task.event}`) };
  if (approved) {
    await sendEmail({
      to: p.email,
      subject: `✅ Nailed it! ${material.fileName} is approved · تم اعتماد ملفك`,
      ...layout({
        icon: '✅',
        en: [`Nailed it, ${name}! 🎉`, `${iso(reviewer.name)} approved ${b(material.fileName)} for <i>${iso(task.title)}</i>.`, ...(material.reviewNote ? [note(material.reviewNote, 'ltr')] : []), "It's now safe in the group's Google Drive. ✨ Great work, keep it up!"],
        ar: [`عاش يا ${name}! 🎉`, `${iso(reviewer.name)} اعتمد ${b(material.fileName)} لمهمة <i>${iso(task.title)}</i>.`, ...(material.reviewNote ? [note(material.reviewNote, 'rtl')] : []), 'الملف دلوقتي محفوظ في Google Drive بتاع المجموعة. ✨ شغل جميل، كمّل كده!'],
        button,
      }),
    });
    console.log(`Emailed the uploader that "${material.fileName}" is approved`);
  } else {
    await sendEmail({
      to: p.email,
      subject: `🔁 Almost there! A small change on ${material.fileName} · تعديل بسيط على ملفك`,
      ...layout({
        icon: '🔁',
        en: [`Almost there, ${name}! 🔁`, `${iso(reviewer.name)} looked at ${b(material.fileName)} and left you a note:`, note(material.reviewNote, 'ltr'), "Make the change and upload the new version. You're one step away! 🚀"],
        ar: [`قربت يا ${name}! 🔁`, `${iso(reviewer.name)} شاف ${b(material.fileName)} وساب لك ملاحظة:`, note(material.reviewNote, 'rtl'), 'عدّل وارفع النسخة الجديدة، فاضلك خطوة! 🚀'],
        button,
      }),
    });
    console.log(`Emailed the uploader that "${material.fileName}" was sent back`);
  }
}

export async function notifyBadge(badge, member, giver) {
  const p = await person(member._id);
  if (!p) return;
  pushLog(
    await sendPush([p._id], (lang) =>
      lang === 'ar'
        ? { title: `🏅 حصلت على وسام ${badge.title}!`, body: badge.reason ? `${giver.name}: «${badge.reason}»` : `من ${giver.name}. فخورين بيك!`, url: '/profile', tag: `badge-${badge._id}` }
        : { title: `🏅 You earned the ${badge.title} badge!`, body: badge.reason ? `${giver.name}: “${badge.reason}”` : `From ${giver.name}. So proud of you!`, url: '/profile', tag: `badge-${badge._id}` }
    ),
    `the badge "${badge.title}"`
  );
  if (!canEmail(p)) return;
  const name = iso(firstName(p.name));
  await sendEmail({
    to: p.email,
    subject: `🏅 You earned a badge: ${badge.title}! · حصلت على وسام!`,
    ...layout({
      icon: '🏅',
      en: [`Look at you, ${name}! 🏅✨`, `${iso(giver.name)} just gave you the ${b(badge.title)} badge:`, ...(badge.reason ? [note(badge.reason, 'ltr')] : []), "It's shining on your profile now. So proud of you! ⚜️"],
      ar: [`إيه الجمال ده يا ${name}! 🏅✨`, `${iso(giver.name)} منحك وسام ${b(badge.title)}:`, ...(badge.reason ? [note(badge.reason, 'rtl')] : []), 'الوسام بيلمع في ملفك دلوقتي. فخورين بيك! ⚜️'],
      button: { label: 'See my badges → شوف أوسمتك', href: link('/profile') },
    }),
  });
  console.log(`Emailed ${p.name} about the badge "${badge.title}"`);
}

export async function sendEmailConfirmCode(person, code, minutes) {
  const name = iso(firstName(person.name));
  const big = `<span style="display:inline-block;font-size:30px;font-weight:bold;color:#6d3fb5;background:#f1ebfa;border-radius:10px;padding:6px 16px;letter-spacing:6px" dir="ltr">${code}</span>`;
  const bigAr = `<span style="display:inline-block;font-size:30px;font-weight:bold;color:#6d3fb5;background:#f1ebfa;border-radius:10px;padding:6px 16px" dir="ltr">${code}</span>`;
  await sendEmail({
    to: person.email,
    subject: `🔐 Your code: ${code} · رمز التأكيد`,
    ...layout({
      icon: '🔐',
      en: [`One quick step, ${name}! 🔐`, "Here's your code to confirm this email:", big, `It's good for ${minutes} minutes. Not you? Just ignore this.`],
      ar: [`خطوة صغيرة يا ${name}! 🔐`, 'ده رمز تأكيد بريدك:', bigAr, `صالح لمدة ${minutes} دقيقة. مش إنت؟ تجاهل الرسالة.`],
    }),
  });
}

export async function sendPasswordReset(user, token, minutes) {
  const name = iso(firstName(user.name));
  await sendEmail({
    to: user.email,
    subject: "🗝️ Let's get you back in · استرجع كلمة المرور",
    ...layout({
      icon: '🗝️',
      en: [`No worries, ${name}! 🗝️`, `Tap below to choose a new password for ${b(user.username)}.`, `The link works once, for ${minutes === 60 ? '1 hour' : `${minutes} minutes`}. Didn't ask for this? Ignore it and nothing changes.`],
      ar: [`ولا يهمك يا ${name}! 🗝️`, `اضغط تحت عشان تختار كلمة مرور جديدة لحساب ${b(user.username)}.`, `الرابط صالح مرة واحدة ولمدة ${minutes === 60 ? 'ساعة' : `${minutes} دقيقة`}. ما طلبتش ده؟ تجاهل الرسالة ومفيش حاجة هتتغير.`],
      button: { label: 'Choose a new password → اختار كلمة مرور جديدة', href: link(`/reset-password?token=${token}`) },
    }),
  });
}

/** Runs a notification in the background: never delays or breaks the request that caused it. */
export const inBackground = (promise) => promise.catch((err) => console.error(`Notification failed: ${explain(err)}`));
