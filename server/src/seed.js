/*
 * Creates the first accounts on a new database:
 * - the Group Leader (SEED_ADMIN_USERNAME / SEED_ADMIN_PASSWORD / SEED_ADMIN_NAME / SEED_ADMIN_EMAIL);
 * - the 2 Group Leader Helpers (SEED_HELPER1_USERNAME / SEED_HELPER1_NAME / SEED_HELPER1_EMAIL, and the same with HELPER2);
 * - the whole Database / Attendance team: the 5 usernames in attendanceAssignments.js, with
 *   michael.gamil and ramez.samy as the 2 privileged members (SEED_DB_NAMES and SEED_DB_EMAILS can give
 *   their real names and emails).
 *   The privileged ones then add everyone else from the Members page.
 * Helpers and Database members start with SEED_MEMBERS_PASSWORD (or DEFAULT_MEMBER_PASSWORD, scouts123)
 * and choose their own password, email and mobile the first time they sign in.
 *
 *   npm run seed                 -> creates those accounts (existing ones are left unchanged)
 *   npm run seed -- --demo       -> also adds demo members, events and tasks (for trying the app)
 */
import mongoose from 'mongoose';
import { config } from './config.js';
import { User } from './models/User.js';
import { Event } from './models/Event.js';
import { Task } from './models/Task.js';
import { GAWALA_SESSION_TEAMS, LED_BY, MEMBER_ROLE_TEAMS, ROLES, ROLE_LIMITS, TEAMS } from './constants.js';
import { ATTENDANCE_ASSIGNMENTS } from './attendanceAssignments.js';

// The 2 privileged Database / Attendance members (they manage every kadr and every member).
const PRIVILEGED_DB = ['michael.gamil', 'ramez.samy'];

const DEMO_PASSWORD = 'scouts123';

/** An optional email from server/.env for a first account (otherwise it is asked on first sign-in). */
function seedEmail(name) {
  const value = String(process.env[name] || '').trim().toLowerCase();
  if (!value) return undefined;
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(value)) throw new Error(`${name} is not a valid email address`);
  return value;
}

/** "michael.gamil" -> "Michael Gamil" (a first name until the real one is given). */
const nameFromUsername = (username) => username.split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

/**
 * A per-member value of the Database team, from a variable like
 * SEED_DB_NAMES="michael.gamil=Michael Gamil Fawzy, lavy.hani=Lavy Hani" (or SEED_DB_EMAILS with emails).
 */
function seedDbValues(variable) {
  const values = {};
  for (const pair of String(process.env[variable] || '').split(',')) {
    const [username, value] = pair.split('=').map((v) => v?.trim());
    if (!username || !value) continue;
    if (!ATTENDANCE_ASSIGNMENTS[username.toLowerCase()]) throw new Error(`${variable}: "${username}" is not in attendanceAssignments.js`);
    values[username.toLowerCase()] = value;
  }
  return values;
}

/** SEED_DB_EMAILS, each checked like the emails in seedEmail. */
function seedDbEmails() {
  const emails = seedDbValues('SEED_DB_EMAILS');
  for (const [username, email] of Object.entries(emails)) {
    emails[username] = email.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) throw new Error(`SEED_DB_EMAILS: "${email}" (${username}) is not a valid email address`);
  }
  return emails;
}

/** Creates the account unless it exists, keeping to the role's limit of active accounts. */
async function seedMember(fields, password, limit) {
  if (await User.exists({ username: fields.username })) return console.log(`Account "${fields.username}" already exists, left unchanged.`);
  const active = await User.countDocuments({ role: fields.role, isActive: true });
  if (active >= limit) return console.log(`Skipped "${fields.username}": there are already ${limit} active accounts with this role.`);
  if (fields.email && (await User.exists({ email: fields.email }))) {
    console.log(`The email ${fields.email} is already used by another account, so "${fields.username}" is created without it.`);
    delete fields.email;
  }
  const { user } = await upsertUser({ ...fields, password, mustChangePassword: true });
  console.log(`Created "${user.username}" (${user.name})${user.isPrivileged ? ', privileged' : ''}.`);
}

/** The 2 Group Leader Helpers and the 5 Database / Attendance members of the real group. */
/** Reads and checks the settings of seedTeam, so a mistake stops the seed before any account is made. */
function teamSettings() {
  const password = process.env.SEED_MEMBERS_PASSWORD || config.defaultMemberPassword;
  if (password.length < 8) throw new Error('SEED_MEMBERS_PASSWORD must be at least 8 characters');
  for (const n of [1, 2]) seedEmail(`SEED_HELPER${n}_EMAIL`);
  return { password, names: seedDbValues('SEED_DB_NAMES'), emails: seedDbEmails() };
}

async function seedTeam({ password, names, emails }) {

  for (const n of [1, 2]) {
    const username = (process.env[`SEED_HELPER${n}_USERNAME`] || `helper${n}`).trim().toLowerCase();
    await seedMember(
      {
        name: process.env[`SEED_HELPER${n}_NAME`] || `Group Leader Helper ${n}`,
        username,
        email: seedEmail(`SEED_HELPER${n}_EMAIL`),
        role: ROLES.SCOUT_LEADER_HELPER,
        team: 'Gawala',
      },
      password,
      ROLE_LIMITS[ROLES.SCOUT_LEADER_HELPER]
    );
  }

  for (const username of Object.keys(ATTENDANCE_ASSIGNMENTS)) {
    await seedMember(
      {
        name: names[username] || nameFromUsername(username),
        username,
        email: emails[username],
        role: ROLES.DATABASE_TEAM,
        isPrivileged: PRIVILEGED_DB.includes(username),
        team: 'Gawala',
      },
      password,
      ROLE_LIMITS[ROLES.DATABASE_TEAM]
    );
  }
  console.log(`New Helpers and Database members sign in with the password "${password}" and then choose their own.`);
}

async function upsertUser({ password, ...fields }) {
  let user = await User.findOne({ username: fields.username });
  if (user) return { user, created: false };
  user = new User(fields);
  await user.setPassword(password);
  await user.save();
  return { user, created: true };
}

function daysFromNow(days, hour = 17) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d;
}

async function seedDemo(leader) {
  // The Group Leader, Helpers and the Database team belong to the Gawala kadr.
  const members = [
    { name: 'Mina Leader Helper', username: 'mina', role: ROLES.SCOUT_LEADER_HELPER, team: 'Gawala' },
    { name: 'Mark Leader Helper', username: 'mark', role: ROLES.SCOUT_LEADER_HELPER, team: 'Gawala' },
    // The 5 Database/Attendance members, with the usernames from attendanceAssignments.js so they can
    // take attendance. As in the real team, michael.gamil and ramez.samy are the 2 privileged members.
    ...Object.entries(ATTENDANCE_ASSIGNMENTS).map(([username, kadr]) => ({
      name: `${kadr} Database Member`,
      username,
      role: ROLES.DATABASE_TEAM,
      isPrivileged: PRIVILEGED_DB.includes(username),
      team: 'Gawala',
    })),
  ];
  TEAMS.forEach((team) => {
    const t = team.toLowerCase();
    // Morsha7een has no Kadr Leader of its own: the Gawala Kadr Leader leads it.
    if (!LED_BY[team]) members.push({ name: `${team} Kadr Leader`, username: `${t}.leader`, role: ROLES.TEAM_LEADER, team });
    members.push({ name: `${team} Helper One`, username: `${t}.helper1`, role: ROLES.TEAM_LEADER_HELPER, team });
    members.push({ name: `${team} Helper Two`, username: `${t}.helper2`, role: ROLES.TEAM_LEADER_HELPER, team });
    // Morsha7een also have plain members.
    if (MEMBER_ROLE_TEAMS.includes(team)) {
      members.push({ name: `${team} Member One`, username: `${t}.member1`, role: ROLES.TEAM_MEMBER, team });
      members.push({ name: `${team} Member Two`, username: `${t}.member2`, role: ROLES.TEAM_MEMBER, team });
    }
  });

  const users = {};
  for (const m of members) {
    const { user } = await upsertUser({ ...m, email: `${m.username}@example.com`, emailVerified: true, password: DEMO_PASSWORD });
    users[m.username] = user;
  }

  if (await Event.exists({})) {
    console.log('Events already exist, demo events were not added.');
    return;
  }

  // team null = a whole-group event (Preparation Meeting, Gawala Session).
  const plan = [
    { type: 'team_session', team: 'Ashbal', title: 'Weekly meeting: knots & first aid', start: 2, location: 'Church yard', tasks: ['Prepare knots worksheet', 'First aid kit check'] },
    { type: 'team_session', team: 'Zahrat', title: 'Saint Mary celebration rehearsal', start: 5, location: 'Main hall', tasks: ['Hymns booklet', 'Costumes list'] },
    { type: 'other', team: 'Kashafeen', title: 'Camping trip', start: 12, end: 14, location: 'Wadi Degla', tasks: ['Camp schedule', 'Equipment list', 'Permission forms'] },
    { type: 'team_session', team: 'Morshedat', title: 'Leadership workshop', start: 8, location: 'Room 3', tasks: ['Workshop slides'] },
    { type: 'team_session', team: 'Gawala', title: 'Gawala kadr session', start: 6, location: 'Room 1', tasks: [] },
    { type: 'gawala_session', team: null, title: 'Gawala monthly gathering', start: 3, location: 'Church yard', tasks: ['Agenda', 'Photos of last month'] },
    { type: 'preparation_meeting', team: 'Kashafeen', title: 'Preparation meeting for the camp', start: 1, location: 'Main hall', tasks: [] },
    { type: 'team_session', team: 'Morsha7een', title: 'Candidates session: leadership basics', start: 4, location: 'Room 2', tasks: ['Reading summary'] },
    { type: 'team_session', team: 'Morsha7een', title: 'Candidates session: first meeting', start: -5, location: 'Room 2', tasks: [], attendance: true },
    { type: 'team_session', team: 'Ashbal', title: 'Bible competition', start: -10, location: 'Main hall', tasks: ['Questions sheet'], attendance: true },
    { type: 'preparation_meeting', team: 'Ashbal', title: 'Preparation meeting for the Bible competition', start: -14, location: 'Main hall', tasks: [], attendance: true },
    { type: 'gawala_session', team: null, title: 'Gawala session: serving together', start: -7, location: 'Church yard', tasks: [], attendance: true },
  ];

  const statuses = ['present', 'present', 'present', 'absent', 'excused'];
  for (const p of plan) {
    const owner = p.team ? p.team.toLowerCase() : 'gawala';
    const event = new Event({
      type: p.type,
      title: p.title,
      team: p.team,
      description: p.team ? `Demo event for the ${p.team} kadr.` : 'Demo event for the whole group.',
      location: p.location,
      startDate: daysFromNow(p.start),
      endDate: p.end ? daysFromNow(p.end) : undefined,
      // Morsha7een's events are created by its Kadr Leader, the Gawala Kadr Leader.
      createdBy: p.team ? users[`${(LED_BY[p.team] || p.team).toLowerCase()}.leader`]._id : leader._id,
    });
    if (p.attendance) {
      // A team's attendance is taken by its Database/Attendance member; a Gawala Session's by the Gawala one.
      const dbByTeam = Object.fromEntries(
        Object.entries(ATTENDANCE_ASSIGNMENTS).filter(([username]) => users[username]).map(([username, team]) => [team, users[username]])
      );
      for (const team of p.team ? [p.team] : GAWALA_SESSION_TEAMS) {
        const sheet = await User.find({ isActive: true, team }).sort({ name: 1 });
        sheet.forEach((u, i) => event.attendance.push({ user: u._id, team, status: statuses[i % statuses.length] }));
        // Morsha7een have no assigned member: the privileged ones take it.
        const recorder = dbByTeam[p.type === 'gawala_session' ? 'Gawala' : team] || users['michael.gamil'] || leader;
        event.attendanceTeams.push({ team, takenAt: daysFromNow(p.start, 19), takenBy: recorder._id });
      }
    }
    await event.save();

    for (const [i, title] of p.tasks.entries()) {
      await Task.create({
        title,
        event: event._id,
        team: event.team,
        assignee: users[i % 2 === 0 ? `${owner}.helper1` : `${owner}.helper2`]._id,
        createdBy: event.createdBy,
        dueDate: daysFromNow(p.start - 1),
        status: p.start < 0 ? 'done' : 'todo',
      });
    }
  }
  // Give the Group Leader one task too, so their home screen is not empty.
  const gathering = await Event.findOne({ type: 'gawala_session' });
  await Task.create({
    title: 'Opening word for the gathering',
    event: gathering._id,
    team: null,
    assignee: leader._id,
    createdBy: users['michael.gamil']._id,
    dueDate: daysFromNow(2),
  });

  console.log(`Demo data added. Every demo member's password is "${DEMO_PASSWORD}" (e.g. username "ashbal.leader").`);
}

async function main() {
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 8000 }).catch((err) => {
    throw new Error(`Could not connect to MongoDB (${err.message}). Make sure MongoDB is running, or set MONGO_URI in server/.env.`);
  });

  // A built-in password is only used for trying the app with demo data, never for a real database.
  const demo = process.argv.includes('--demo');
  const username = (process.env.SEED_ADMIN_USERNAME || 'leader').trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD || (demo && !config.isProduction ? 'leader1234' : '');
  if (password.length < 8) throw new Error('Set SEED_ADMIN_PASSWORD in server/.env (at least 8 characters)');

  const team = demo ? null : teamSettings();

  const { user: leader, created } = await upsertUser({
    name: process.env.SEED_ADMIN_NAME || 'Group Leader',
    username,
    email: seedEmail('SEED_ADMIN_EMAIL') ?? (demo ? `${username}@example.com` : undefined),
    emailVerified: demo, // demo addresses are made up; real ones are confirmed by code at first sign-in
    password,
    role: ROLES.SCOUT_LEADER,
    team: 'Gawala',
  });
  console.log(created ? `Created the Group Leader account "${username}" (name: "${leader.name}"; set SEED_ADMIN_NAME to use the real name).` : `Account "${username}" already exists, left unchanged.`);

  // The demo makes its own Helpers and Database team (with the demo password).
  if (team) await seedTeam(team);

  if (process.argv.includes('--demo')) {
    // Demo accounts share a known password; never create them on the live system.
    if (config.isProduction) throw new Error('Demo data cannot be added when NODE_ENV=production');
    await seedDemo(leader);
  }
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err.message);
  await mongoose.disconnect();
  process.exit(1);
});
