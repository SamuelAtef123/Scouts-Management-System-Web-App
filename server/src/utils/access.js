import { ATTENDANCE_EVENT_TYPES, GAWALA_SESSION_TEAMS, LED_BY, ROLES, SEPARATE_TEAMS, TEAMS } from '../constants.js';
import { ATTENDANCE_ASSIGNMENTS, SEPARATE_ATTENDANCE } from '../attendanceAssignments.js';

/*
 * Roles decide what a person may do. Team membership decides which team's
 * events they work on and whose attendance sheet they appear on.
 */

/**
 * Group-wide access: Scouts Leader, Scouts Leader Helpers and the
 * privileged members of the Database/Attendance team.
 * They can manage events and tasks of every team and of the whole group.
 */
export function hasGlobalAccess(user) {
  if (!user) return false;
  if (user.role === ROLES.SCOUT_LEADER || user.role === ROLES.SCOUT_LEADER_HELPER) return true;
  return user.role === ROLES.DATABASE_TEAM && user.isPrivileged === true;
}

/**
 * Kadrs this person leads as Kadr Leader: their own, plus the kadrs led by their kadr's leader
 * (the Gawala Kadr Leader is also Morsha7een's Kadr Leader).
 */
export function leaderTeams(user) {
  if (user?.role !== ROLES.TEAM_LEADER || !user.team) return [];
  return [user.team, ...Object.keys(LED_BY).filter((k) => LED_BY[k] === user.team)];
}
const leads = (user, team) => Boolean(team) && leaderTeams(user).includes(team);

/**
 * The kadrs a member belongs to: their own kadr and, for a Database/Attendance member, also the kadr
 * they take attendance for (Ramez: Gawala and Kashafeen).
 */
export function ownTeams(user) {
  return [...new Set([user?.team, attendanceTeamOf(user)].filter(Boolean))];
}

/**
 * Everyone else can only manage events and tasks of their own kadrs (see ownTeams).
 * `team` null means a whole-group event: only group-wide leaders manage those.
 */
export function canManageTeam(user, team) {
  if (hasGlobalAccess(user)) return true;
  return (Boolean(team) && ownTeams(user).includes(team)) || leads(user, team);
}

/** Can view the events of every team: only group-wide leaders. */
export function canViewAllTeams(user) {
  return hasGlobalAccess(user);
}

/**
 * Teams whose events this user can see (whole-group events are visible to everyone).
 * A Database/Attendance member also sees the team they take attendance for.
 */
export function visibleTeams(user, allTeams) {
  if (canViewAllTeams(user)) return allTeams;
  const teams = [user?.team, attendanceTeamOf(user), ...leaderTeams(user)].filter(Boolean);
  return allTeams.filter((t) => teams.includes(t));
}

/** Morsha7een members only see their own kadr: no Gawala Sessions or whole-group events. */
export const seesGroupEvents = (user) => !SEPARATE_TEAMS.includes(user?.team);

/** MongoDB filter for the whole-group events this user sees: all of them, or (Morsha7een) Gawala Sessions only. */
export const groupEventsFilter = (user) => (seesGroupEvents(user) ? { team: null } : { team: null, type: 'gawala_session' });

export function canSeeEvent(user, event) {
  // Everyone, Morsha7een included, takes part in Gawala Sessions; Morsha7een see no other whole-group events.
  if (event.team === null || event.team === undefined) return event.type === 'gawala_session' || seesGroupEvents(user);
  return canViewAllTeams(user) || user?.team === event.team || attendanceTeamOf(user) === event.team || leads(user, event.team);
}

/**
 * The team whose attendance this user takes, or null. ONLY Database/Attendance members take
 * attendance; their teams are fixed in `attendanceAssignments.js`, not set from the app.
 */
export function attendanceTeamOf(user) {
  if (user?.role !== ROLES.DATABASE_TEAM || !user.isActive) return null;
  return ATTENDANCE_ASSIGNMENTS[user.username] ?? null;
}

/** Every kadr whose attendance this user takes: their assigned kadr, and Morsha7een for Michael. */
export function attendanceTeamsOf(user) {
  if (user?.role !== ROLES.DATABASE_TEAM || !user.isActive) return [];
  return assignedKadrs(user.username);
}

/** The kadrs a username takes attendance for (see attendanceAssignments.js). */
export function assignedKadrs(username) {
  const separate = Object.keys(SEPARATE_ATTENDANCE).filter((team) => SEPARATE_ATTENDANCE[team] === username);
  return [ATTENDANCE_ASSIGNMENTS[username], ...separate].filter(Boolean);
}

/**
 * Teams on this event's sheet that this user may record:
 * - a Team Session or Preparation Meeting: only the member assigned to the event's team;
 * - a Gawala Session (members of all teams): only the member assigned to Gawala, for every team.
 */
export function recordableTeams(user, event, allTeams) {
  if (!ATTENDANCE_EVENT_TYPES.includes(event.type)) return [];
  // The 2 privileged Database members can take and correct every kadr's attendance (but Morsha7een's, below).
  // A Gawala Session lists every kadr; its Morsha7een part is taken only by Michael (SEPARATE_ATTENDANCE).
  const groupTeams = allTeams
    .filter((t) => GAWALA_SESSION_TEAMS.includes(t))
    .filter((t) => !SEPARATE_ATTENDANCE[t] || SEPARATE_ATTENDANCE[t] === user?.username);
  // Morsha7een's attendance is taken only by the one member named in SEPARATE_ATTENDANCE (Michael).
  if (event.type !== 'gawala_session' && SEPARATE_ATTENDANCE[event.team]) {
    const mine = user?.role === ROLES.DATABASE_TEAM && user.isActive && user.username === SEPARATE_ATTENDANCE[event.team];
    return mine ? [event.team] : [];
  }
  if (user?.role === ROLES.DATABASE_TEAM && user.isPrivileged && user.isActive) {
    return event.type === 'gawala_session' ? groupTeams : event.team ? [event.team] : [];
  }
  const team = attendanceTeamOf(user);
  if (!team) return [];
  if (event.type === 'gawala_session') return team === 'Gawala' ? groupTeams : [];
  return event.team === team ? [team] : [];
}

/*
 * When attendance can be saved, counted from the end of the event (its start if it has no end):
 * - from the start of the event's day;
 * - a kadr's section not taken yet: until 7 days after the event;
 * - a section already taken (corrections): until 14 days after the event.
 */
export const TAKE_DAYS = 7;
export const EDIT_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

export function attendanceWindow(event) {
  const opensAt = new Date(event.startDate);
  opensAt.setHours(0, 0, 0, 0); // the server runs in Cairo time (TZ)
  const end = new Date(event.endDate || event.startDate).getTime();
  return { opensAt, takeUntil: new Date(end + TAKE_DAYS * DAY), editUntil: new Date(end + EDIT_DAYS * DAY) };
}

/** 'open', 'not_yet' (before the event's day) or 'closed' (after 7 days to take / 14 days to edit). */
export function sectionState(event, taken, now = new Date()) {
  const w = attendanceWindow(event);
  if (now < w.opensAt) return 'not_yet';
  return now <= (taken ? w.editUntil : w.takeUntil) ? 'open' : 'closed';
}

const isTaken = (event, team) => (event.attendanceTeams || []).some((t) => t.team === team);

/** Kadrs whose attendance this user can save right now (their own, and within the time limits). */
export function openTeams(user, event, allTeams, now = new Date()) {
  return recordableTeams(user, event, allTeams).filter((team) => sectionState(event, isTaken(event, team), now) === 'open');
}

export function canRecordAttendance(user, event) {
  return openTeams(user, event, TEAMS).length > 0;
}

/**
 * Preparation Meetings are created, edited and deleted only by the Scouts Leader,
 * the Scouts Leader Helpers, and a Team Leader for their own team.
 */
export function canManagePreparation(user, team) {
  if (user?.role === ROLES.SCOUT_LEADER || user?.role === ROLES.SCOUT_LEADER_HELPER) return true;
  return leads(user, team);
}

const isGroupLeader = (user) => user?.role === ROLES.SCOUT_LEADER || user?.role === ROLES.SCOUT_LEADER_HELPER;
const idOf = (ref) => String(ref?._id ?? ref ?? '');

/**
 * The kadr an event's tasks belong to: its own kadr, or Gawala for a Gawala Session (only Gawala members
 * work on its tasks). null for a whole-group "Others" event.
 */
export function eventKadr(event) {
  if (event?.team) return event.team;
  return event?.type === 'gawala_session' ? 'Gawala' : null;
}

/**
 * Can create an event of this type for this kadr:
 * - a Gawala Session: group-wide leaders and any member of the Gawala kadr;
 * - a Preparation Meeting: see canManagePreparation;
 * - anything else: members of that kadr (group-wide leaders: any kadr or the whole group).
 * A Gawala kadr session is a Gawala Session, so "Kadr Session" is not offered for Gawala.
 */
export function canCreateEvent(user, type, team) {
  if (!user?.isActive) return false;
  if (type === 'gawala_session') return hasGlobalAccess(user) || user.team === 'Gawala';
  if (type === 'preparation_meeting') return canManagePreparation(user, team);
  // Morsha7een's Kadr Members create Kadr Sessions only; "Others" is for their Kadr Leader and Helpers.
  if (type === 'other' && user.role === ROLES.TEAM_MEMBER) return false;
  return canManageTeam(user, team);
}

/**
 * Can edit or delete this event, and add, edit or delete its tasks: the person who created it, the
 * Kadr Leader of its kadr (Gawala for a Gawala Session), the Group Leader and Group Leader Helpers.
 */
export function canManageEvent(user, event) {
  if (!user?.isActive || !event) return false;
  if (isGroupLeader(user)) return true;
  if (event.createdBy && idOf(event.createdBy) === idOf(user._id)) return true;
  const kadr = eventKadr(event);
  return leads(user, kadr);
}

// Kadrs where any member adds tasks to any of the kadr's events (not only the event's creator).
const OPEN_TASK_TEAMS = ['Gawala', ...SEPARATE_TEAMS];

/**
 * Can add tasks to this event: whoever manages it (see canManageEvent), and also any member of the kadr
 * for the Gawala kadr's events and Gawala Sessions, and for Morsha7een's events. Preparation Meetings
 * have no tasks.
 */
export function canAddTasks(user, event) {
  if (!user?.isActive || !event || event.type === 'preparation_meeting') return false;
  if (canManageEvent(user, event)) return true;
  const kadr = eventKadr(event);
  return OPEN_TASK_TEAMS.includes(kadr) && user.team === kadr;
}

/**
 * Can edit or delete this task: whoever manages its event (see canManageEvent), and the person who added
 * the task (for example a Gawala member who added it to someone else's Gawala event). Nobody else, Gawala
 * members included, changes other people's events or tasks.
 */
export function canManageTask(user, task, event) {
  if (canManageEvent(user, event)) return true;
  return Boolean(task?.createdBy) && idOf(task.createdBy) === idOf(user?._id) && canAddTasks(user, event);
}

/**
 * The Database/Attendance members listed on a kadr's attendance sheet besides its own members: the one who
 * takes that kadr's attendance. (They belong to Gawala, so they are on Gawala's part of Gawala Sessions.)
 */
export const assignedRecorders = (team) => Object.entries(ATTENDANCE_ASSIGNMENTS).filter(([, t]) => t === team).map(([u]) => u);

/** Kadr Leader Helpers and Kadr Members do not see the attendance of events (their own stays on their Profile). */
export const canViewAttendance = (user) => Boolean(user?.isActive) && user.role !== ROLES.TEAM_LEADER_HELPER && user.role !== ROLES.TEAM_MEMBER;

/** A Gawala Session's tasks are only for the Gawala kadr: other kadrs do not see them. */
export function canSeeTasks(user, event) {
  if (event?.type !== 'gawala_session') return true;
  return isGroupLeader(user) || user?.team === 'Gawala';
}

/**
 * Who a task of this event can be assigned to: members of the event's kadr, and the Database/Attendance
 * member who takes that kadr's attendance. Any active member for a whole-group "Others" event.
 */
export function canBeAssigned(member, event) {
  if (!member?.isActive) return false;
  const kadr = eventKadr(event);
  if (!kadr) return seesGroupEvents(member); // whole-group event: anyone but Morsha7een
  return member.team === kadr || attendanceTeamOf(member) === kadr || leads(member, kadr);
}

/** MongoDB filter for the members a task of this event can be assigned to (see canBeAssigned). */
export function assigneeFilter(event) {
  const kadr = eventKadr(event);
  if (!kadr) return { isActive: true, team: { $nin: SEPARATE_TEAMS } };
  const recorders = Object.entries(ATTENDANCE_ASSIGNMENTS).filter(([, t]) => t === kadr).map(([u]) => u);
  // ... and, for Morsha7een, its Kadr Leader (the Gawala Kadr Leader).
  const leader = LED_BY[kadr] ? [{ role: ROLES.TEAM_LEADER, team: LED_BY[kadr] }] : [];
  return { isActive: true, $or: [{ team: kadr }, { role: ROLES.DATABASE_TEAM, username: { $in: recorders } }, ...leader] };
}

/** Database/Attendance members can save the attendance of this year so far to Google Drive. */
export const canExportAttendance = (user) => Boolean(user?.isActive) && user.role === ROLES.DATABASE_TEAM;

/**
 * Who can add, edit and deactivate member accounts: all 5 Database/Attendance members.
 * The 2 privileged ones manage every team; the other 3 only the team they are assigned to
 * (see memberTeams). The Scouts Leader and Helpers can only view members.
 */
export function canManageUsers(user) {
  return user?.role === ROLES.DATABASE_TEAM && memberTeams(user).length > 0;
}

/** Limited managers (the 3 non-privileged Database members) may only give these roles. */
export const TEAM_LEVEL_ROLES = [ROLES.TEAM_LEADER, ROLES.TEAM_LEADER_HELPER];

/**
 * Teams whose members this user can view on the Members page (details and attendance %):
 * - Scouts Leader, Helpers and the 2 privileged Database members: every team;
 * - the other 3 Database/Attendance members: only the team they take attendance for;
 * - a Kadr Leader: their own kadr, view only (to give badges);
 * - everyone else: none (no Members page).
 */
export function memberTeams(user) {
  if (hasGlobalAccess(user)) return TEAMS;
  const team = attendanceTeamOf(user);
  if (team) return [team];
  // A Kadr Leader views the members of their own kadr (view only), to give them badges.
  if (user?.role === ROLES.TEAM_LEADER && user.team) return leaderTeams(user);
  return [];
}

/** Who can open the Members page. */
export function canViewMembers(user) {
  return memberTeams(user).length > 0;
}

/**
 * Who reviews files uploaded for a task before they go to the event's Drive folder:
 * the Group Leader, the Group Leader Helpers, and the Kadr Leader of the event's kadr.
 * For whole-group events (no kadr) that is the Gawala Kadr Leader.
 */
export function canReviewMaterials(user, team) {
  if (!user?.isActive) return false;
  if (user.role === ROLES.SCOUT_LEADER || user.role === ROLES.SCOUT_LEADER_HELPER) return true;
  if (user.role !== ROLES.TEAM_LEADER || !user.team) return false;
  return team ? leads(user, team) : user.team === 'Gawala';
}

/** Reviews anything at all (shows the "To review" list). */
export function isReviewer(user) {
  if (!user?.isActive) return false;
  return [ROLES.SCOUT_LEADER, ROLES.SCOUT_LEADER_HELPER].includes(user.role) || (user.role === ROLES.TEAM_LEADER && Boolean(user.team));
}

/** MongoDB filter for the tasks whose files this user reviews (null = none). */
export function reviewTaskFilter(user) {
  if (!isReviewer(user)) return null;
  if (user.role !== ROLES.TEAM_LEADER) return {};
  return { team: { $in: [...leaderTeams(user), ...(user.team === 'Gawala' ? [null] : [])] } };
}

/**
 * Who can give a scout badge to `member`: the Group Leader and Helpers to anyone, and a Kadr Leader to
 * members of their own kadr. Never to yourself, and only to active members.
 */
export function canGiveBadge(user, member) {
  if (!user?.isActive || !member?.isActive || user._id.equals(member._id)) return false;
  if (user.role === ROLES.SCOUT_LEADER || user.role === ROLES.SCOUT_LEADER_HELPER) return true;
  return leads(user, member.team);
}

/** A badge can be removed by whoever gave it, or by the Group Leader and Helpers. */
export function canRemoveBadge(user, badge) {
  if (!user?.isActive) return false;
  if (user.role === ROLES.SCOUT_LEADER || user.role === ROLES.SCOUT_LEADER_HELPER) return true;
  return String(badge.givenBy?._id ?? badge.givenBy) === String(user._id);
}
