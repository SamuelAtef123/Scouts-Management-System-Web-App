import { Router } from 'express';
import mongoose from 'mongoose';
import { Event } from '../models/Event.js';
import { Task } from '../models/Task.js';
import { taskForClient } from './tasks.js';
import { checkRealType, upload, withCharset } from '../utils/upload.js';
import { readNoteFile, removeNoteFile, storeNoteFile } from '../services/storage.js';
import { removeMaterial } from '../services/storage.js';
import { inBackground, notifyEventCreated } from '../services/notify.js';
import { User } from '../models/User.js';
import { asyncHandler, badRequest, forbidden, notFound } from '../utils/httpError.js';
import { assignedRecorders, attendanceWindow, canAddTasks, hasTasks, canBeAssigned, canCreateEvent, canManageEvent, canViewAttendance, canRecordAttendance, canSeeEvent, canSeeTasks, canViewAllTeams, openTeams, recordableTeams, sectionState, visibleTeams } from '../utils/access.js';
import { ATTENDANCE_EVENT_TYPES, ATTENDANCE_STATUSES, EVENT_TYPES, GROUP_EVENT_TYPES, GAWALA_SESSION_TEAMS, SEPARATE_TEAMS, SEPARATE_TEAM_EVENT_TYPES, TEAMS, NO_ATTENDANCE_ROLES } from '../constants.js';

const router = Router();

function parseDate(value, label, { required }) {
  if (value === undefined || value === null || value === '') {
    if (required) throw badRequest(`${label} is required`);
    return undefined;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest(`${label} is not a valid date`);
  return date;
}

function readEventFields(body, { partial }) {
  const out = {};
  if (!partial || body.title !== undefined) {
    out.title = String(body.title || '').trim();
    if (!out.title) throw badRequest('Event title is required');
  }
  if (body.description !== undefined) out.description = String(body.description || '').trim();
  if (body.location !== undefined) out.location = String(body.location || '').trim();
  if (!partial || body.type !== undefined) {
    if (!EVENT_TYPES.includes(body.type)) throw badRequest('Choose the type of event');
    out.type = body.type;
  }
  if (!partial || body.team !== undefined) {
    out.team = body.team || null;
    if (out.team && !TEAMS.includes(out.team)) throw badRequest('Choose a valid kadr');
  }
  if (!partial || body.startDate !== undefined) out.startDate = parseDate(body.startDate, 'Start date', { required: true });
  if (body.endDate !== undefined) out.endDate = parseDate(body.endDate, 'End date', { required: false }) ?? null;
  return out;
}

/** Events cannot be planned in the past (one minute of slack for the time it takes to submit the form). */
function checkNotInPast(startDate) {
  if (startDate && startDate.getTime() < Date.now() - 60 * 1000) {
    throw badRequest('The event cannot start in the past');
  }
}

/** Checks that `user` may give an event this type and team; returns the team to store. */
function checkTypeAndTeam(user, type, team) {
  if (GROUP_EVENT_TYPES.includes(type)) {
    if (!canCreateEvent(user, type, null)) throw forbidden('Only group leaders and members of the Gawala kadr can create Gawala Sessions');
    return null;
  }
  if ((type === 'team_session' || type === 'preparation_meeting') && !team) throw badRequest('Choose the kadr this event is for');
  // Morsha7een have Kadr Sessions, Preparation Meetings and Others (no Gawala Sessions).
  if (SEPARATE_TEAMS.includes(team) && !SEPARATE_TEAM_EVENT_TYPES.includes(type)) {
    throw badRequest('Morsha7een events can only be Kadr Sessions or Preparation Meetings');
  }
  // For the Gawala kadr, its session is the Gawala Session (for everyone).
  if (type === 'team_session' && team === 'Gawala') throw badRequest('For the Gawala kadr, choose Gawala Session');
  if (!canCreateEvent(user, type, team)) {
    if (type === 'preparation_meeting') {
      throw forbidden('Preparation Meetings are created only by the Group Leader, Group Leader Helpers, a Kadr Leader for their own kadr, and a Database member for the kadr they take attendance for');
    }
    throw forbidden(team ? 'You can only manage events of your own kadr' : 'Only group leaders can create whole-group events');
  }
  return team;
}

const NOT_YOURS = "Only the person who created this event, its kadr's Kadr Leader, the Group Leader and Group Leader Helpers can change it";

/**
 * Loads an event and checks the user may see it, and optionally manage it (`manage: true`: edit or
 * delete it, see canManageEvent; `manage: 'tasks'`: add tasks to it, see canAddTasks).
 */
export async function loadEvent(id, user, { manage = false } = {}) {
  if (!mongoose.isValidObjectId(id)) throw notFound('Event not found');
  const event = await Event.findById(id);
  if (!event) throw notFound('Event not found');
  if (!canSeeEvent(user, event)) throw notFound('Event not found');
  if (manage === 'tasks' && !canAddTasks(user, event)) {
    if (!hasTasks(event.type, event.team)) throw badRequest('Preparation Meetings do not have tasks');
    throw forbidden("Only the person who created this event, its kadr's Kadr Leader, the Group Leader and Group Leader Helpers can change its tasks");
  }
  if (manage === true && !canManageEvent(user, event)) throw forbidden(NOT_YOURS);
  return event;
}

/** Teams whose attendance an event takes: its own team, or every kadr (Morsha7een included) for Gawala Sessions. */
function expectedTeams(event) {
  if (!ATTENDANCE_EVENT_TYPES.includes(event.type)) return [];
  return event.team ? [event.team] : GAWALA_SESSION_TEAMS;
}

function attendanceSummary(event) {
  if (!ATTENDANCE_EVENT_TYPES.includes(event.type)) return null;
  const counts = { present: 0, absent: 0, excused: 0 };
  for (const a of event.attendance || []) counts[a.status] += 1;
  const teamsTaken = (event.attendanceTeams || []).map((t) => t.team);
  return {
    taken: teamsTaken.length > 0,
    teamsTaken,
    teamsExpected: expectedTeams(event),
    total: event.attendance?.length || 0,
    ...counts,
  };
}

/**
 * Lean event as the client sees it: no raw attendance list, just its summary (none for Kadr Leader
 * Helpers, who do not see attendance; they only learn whether it was taken).
 */
function eventForClient(event, user) {
  const e = typeof event.toObject === 'function' ? event.toObject() : { ...event };
  // Preparation Meetings: their notes and attached files (never the stored file ids).
  e.notes = e.type === 'preparation_meeting' ? notesForClient(e, user) : null;
  e.hasTasks = hasTasks(e.type, e.team); // Preparation Meetings have tasks only in the Gawala kadr
  delete e.noteFiles;
  delete e.notesFolderId;
  e.attendanceSummary = attendanceSummary(e);
  e.attendanceTaken = Boolean(e.attendanceSummary?.taken);
  if (!canViewAttendance(user)) e.attendanceSummary = null;
  delete e.attendance;
  delete e.attendanceTeams;
  return e;
}

// GET /api/events?when=upcoming|past|all&team=Ashbal|group
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const allowed = visibleTeams(req.user, TEAMS);
    const team = req.query.team ? String(req.query.team) : null;

    const filter = {};
    if (team === 'group') {
      filter.team = null;
    } else if (team) {
      if (!allowed.includes(team)) throw forbidden('You can only view events of your own kadr');
      filter.team = team;
    } else if (!canViewAllTeams(req.user)) {
      // Own team's events plus whole-group events.
      filter.team = { $in: [...allowed, null] };
    }

    // An event counts as upcoming until the end of its last day.
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const when = req.query.when || 'upcoming';
    let sort = { startDate: 1 };
    if (when === 'upcoming') {
      filter.$or = [{ startDate: { $gte: startOfToday } }, { endDate: { $gte: startOfToday } }];
    } else if (when === 'past') {
      filter.startDate = { $lt: startOfToday };
      filter.$or = [{ endDate: null }, { endDate: { $lt: startOfToday } }];
      sort = { startDate: -1 };
    }

    const limit = Math.min(Number(req.query.limit) || 100, 200);
    const events = await Event.find(filter).sort(sort).limit(limit).populate('createdBy', 'name').lean();

    // Task progress for each event card.
    const counts = await Task.aggregate([
      { $match: { event: { $in: events.map((e) => e._id) } } },
      { $group: { _id: '$event', total: { $sum: 1 }, done: { $sum: { $cond: [{ $eq: ['$status', 'done'] }, 1, 0] } } } },
    ]);
    const byEvent = new Map(counts.map((c) => [c._id.toString(), c]));
    const out = events.map((e) => {
      const c = canSeeTasks(req.user, e) ? byEvent.get(e._id.toString()) : null;
      return { ...eventForClient(e, req.user), taskCount: c?.total ?? 0, doneCount: c?.done ?? 0 };
    });

    res.json({ events: out });
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const event = await loadEvent(req.params.id, req.user);
    const manage = canManageEvent(req.user, event);
    const seeTasks = canSeeTasks(req.user, event);
    await event.populate('createdBy', 'name');
    const tasks = !seeTasks ? [] : await Task.find({ event: event._id })
      .sort({ createdAt: 1 })
      .populate('assignee', 'name username team')
      .populate('createdBy', 'name')
      .populate('materials.uploadedBy', 'name')
      .populate('materials.reviewedBy', 'name')
      .populate('reviewHistory.reviewedBy', 'name')
      .populate('reviewHistory.uploadedBy', 'name');
    res.json({
      event: {
        ...eventForClient(event, req.user),
        canViewAttendance: canViewAttendance(req.user),
        canRecordAttendance: canRecordAttendance(req.user, event),
        // For whoever records this event's attendance: when it can be taken and corrected.
        attendanceWindow: recordableTeams(req.user, event, TEAMS).length ? attendanceWindow(event) : null,
        canManage: manage,
        // Add tasks: the same people, and any Gawala member for Gawala events (Preparation Meetings: Gawala's only).
        canManageTasks: canAddTasks(req.user, event),
        // A Gawala Session's tasks are only shown to the Gawala kadr.
        canSeeTasks: seeTasks,
      },
      tasks: tasks.map((t) => taskForClient(t, req.user, event)),
    });
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const fields = readEventFields(req.body, { partial: false });
    fields.team = checkTypeAndTeam(req.user, fields.type, fields.team);
    checkNotInPast(fields.startDate);
    const event = await Event.create({ ...fields, createdBy: req.user._id });
    res.status(201).json({ event: eventForClient(event, req.user) });
    inBackground(notifyEventCreated(event, req.user));
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const event = await loadEvent(req.params.id, req.user, { manage: true });
    const fields = readEventFields(req.body, { partial: true });
    const type = fields.type ?? event.type;
    const team = fields.team !== undefined ? fields.team : event.team;

    const typeOrTeamChanged = type !== event.type || (team || null) !== (event.team || null);
    if (event.attendanceTeams.length && typeOrTeamChanged) {
      throw badRequest('Attendance was already taken for this event, so its type and kadr cannot change');
    }
    // A new type or kadr must be one this person could create; otherwise they stay as they are.
    fields.team = typeOrTeamChanged ? checkTypeAndTeam(req.user, type, team) : event.team;

    if (event.type === 'preparation_meeting' && type !== 'preparation_meeting' && event.noteFiles.length) {
      throw badRequest('This Preparation Meeting has notes files. Remove them first, or keep its type.');
    }
    // Only the Gawala kadr's Preparation Meetings have tasks.
    if (!hasTasks(type, fields.team) && hasTasks(event.type, event.team) && (await Task.exists({ event: event._id }))) {
      throw badRequest('Preparation Meetings do not have tasks. Delete this event\'s tasks first, or keep its type.');
    }

    const teamChanged = (fields.team || null) !== (event.team || null);
    // Tasks only go to members of the event's kadr, so a move must not leave them with another kadr.
    if (typeOrTeamChanged) {
      const moved = { type, team: fields.team };
      const tasks = await Task.find({ event: event._id }).populate('assignee', 'team role username isActive');
      if (tasks.some((t) => t.assignee && !canBeAssigned(t.assignee, moved))) {
        throw badRequest('This event has tasks assigned to members of another kadr. Reassign or delete those tasks first, then change the kadr.');
      }
    }
    // New files go to the new kadr's Drive folder.
    if (teamChanged) {
      event.driveFolderId = undefined;
      event.notesFolderId = undefined;
    }
    // A changed start date cannot be in the past; other details of past events can still be edited.
    if (fields.startDate && fields.startDate.getTime() !== event.startDate.getTime()) checkNotInPast(fields.startDate);
    Object.assign(event, fields);
    await event.save();
    if (teamChanged) await Task.updateMany({ event: event._id }, { team: event.team });
    const manage = canManageEvent(req.user, event);
    res.json({
      event: {
        ...eventForClient(event, req.user),
        canViewAttendance: canViewAttendance(req.user),
        canRecordAttendance: canRecordAttendance(req.user, event),
        canManage: manage,
        canManageTasks: canAddTasks(req.user, event),
        canSeeTasks: canSeeTasks(req.user, event),
      },
    });
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const event = await loadEvent(req.params.id, req.user, { manage: true });
    // Approved materials stay in Google Drive as an archive; files still waiting for review are deleted.
    const waiting = await Task.find({ event: event._id, 'materials.reviewStatus': 'pending' });
    await Promise.all(waiting.flatMap((t) => t.materials.filter((m) => m.reviewStatus === 'pending')).map(removeMaterial));
    await Task.deleteMany({ event: event._id });
    await event.deleteOne();
    res.json({ ok: true });
  })
);

// ---------- Preparation Meeting notes ----------
//
// A Preparation Meeting has notes (text) and attached files, written and attached only by the person who
// created it, for everyone who sees the meeting. The files go to their own Google Drive folder (see
// storeNoteFile) and are opened through the app.

const idOf = (ref) => String(ref?._id ?? ref ?? '');
const isCreator = (event, user) => idOf(event.createdBy) === idOf(user?._id);

function notesForClient(event, user) {
  return {
    text: event.notes || '',
    files: (event.noteFiles || []).map((f) => ({ _id: f._id, fileName: f.fileName, mimeType: f.mimeType, size: f.size, uploadedAt: f.uploadedAt })),
    canEdit: isCreator(event, user),
  };
}

async function loadNotesEvent(req, { edit = false } = {}) {
  const event = await loadEvent(req.params.id, req.user);
  if (event.type !== 'preparation_meeting') throw badRequest('Only Preparation Meetings have notes');
  if (edit && !isCreator(event, req.user)) throw forbidden('Only the person who created this Preparation Meeting can change its notes');
  return event;
}

// PUT /api/events/:id/notes  { text }
router.put(
  '/:id/notes',
  asyncHandler(async (req, res) => {
    const event = await loadNotesEvent(req, { edit: true });
    const text = String(req.body.text ?? '').trim();
    if (text.length > 5000) throw badRequest('Notes can be at most 5000 characters');
    event.notes = text;
    await event.save();
    res.json({ notes: notesForClient(event, req.user) });
  })
);

router.post(
  '/:id/notes/files',
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const event = await loadNotesEvent(req, { edit: true });
    if (!req.file) throw badRequest('Choose a file to upload');
    if (event.noteFiles.length >= 30) throw badRequest('A Preparation Meeting can have at most 30 files');
    checkRealType(req.file);
    const stored = await storeNoteFile({ file: req.file, event, uploader: req.user });
    event.noteFiles.push({ fileName: req.file.originalname, mimeType: req.file.mimetype, size: req.file.size, uploadedBy: req.user._id, ...stored });
    await event.save();
    res.status(201).json({ notes: notesForClient(event, req.user) });
  })
);

router.delete(
  '/:id/notes/files/:fileId',
  asyncHandler(async (req, res) => {
    const event = await loadNotesEvent(req, { edit: true });
    const file = event.noteFiles.id(req.params.fileId);
    if (!file) throw notFound('File not found');
    await removeNoteFile(file);
    file.deleteOne();
    await event.save();
    res.json({ notes: notesForClient(event, req.user) });
  })
);

// Opens a notes file: anyone who sees the meeting.
router.get(
  '/:id/notes/files/:fileId',
  asyncHandler(async (req, res) => {
    const event = await loadNotesEvent(req);
    const file = mongoose.isValidObjectId(req.params.fileId) ? event.noteFiles.id(req.params.fileId) : null;
    if (!file) throw notFound('File not found');
    const stream = await readNoteFile(file);
    res.setHeader('Content-Type', withCharset(file.mimeType));
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  })
);

// ---------- Attendance ----------
//
// Only Database/Attendance members record attendance, each for their one assigned team.
// A Team Session or Preparation Meeting sheet has one section (its team), taken by that
// team's member. A Gawala Session sheet has a section per team, all taken by the member
// assigned to Gawala.

const teamOrder = (team) => TEAMS.indexOf(team);

/**
 * Current active members of a team, for a section that has not been taken yet. On a kadr's own events
 * the Database/Attendance member who takes its attendance is listed too. On a Gawala Session (every kadr)
 * they stay only in the Gawala part, where they belong, so nobody is listed twice.
 */
function currentMembers(team, event) {
  // The Group Leader and Helpers are never on a sheet.
  const base = { isActive: true, role: { $nin: NO_ATTENDANCE_ROLES } };
  const filter = event.type === 'gawala_session'
    ? { ...base, team }
    : { ...base, $or: [{ team }, { role: 'database_team', username: { $in: assignedRecorders(team) } }] };
  return User.find(filter).select('name username team role').sort({ name: 1 }).lean();
}

async function attendanceSheet(event, user) {
  await event.populate([
    { path: 'attendance.user', select: 'name username team' },
    { path: 'attendanceTeams.takenBy', select: 'name' },
  ]);
  const mine = recordableTeams(user, event, TEAMS);

  const sections = [];
  for (const team of expectedTeams(event)) {
    const log = event.attendanceTeams.find((t) => t.team === team);
    let rows;
    if (log) {
      rows = event.attendance
        .filter((a) => a.team === team && a.user) // a.user is null if the account was deleted
        .map((a) => ({ user: a.user.toJSON(), team, status: a.status }));
      // Whoever corrects it also sees members who joined the kadr since it was saved, unmarked:
      // they are added to the sheet only if marked.
      if (mine.includes(team) && sectionState(event, true) === 'open') {
        const listed = new Set(rows.map((r) => String(r.user._id)));
        for (const u of await currentMembers(team, event)) {
          if (!listed.has(String(u._id))) rows.push({ user: u, team, status: null, added: true });
        }
      }
    } else {
      rows = (await currentMembers(team, event)).map((u) => ({ user: u, team, status: null }));
    }
    rows.sort((a, b) => a.user.name.localeCompare(b.user.name));
    sections.push({
      team,
      taken: Boolean(log),
      takenAt: log?.takenAt ?? null,
      takenBy: log?.takenBy?.name ? { name: log.takenBy.name } : null,
      canRecord: mine.includes(team) && sectionState(event, Boolean(log)) === 'open',
      // For the person who records it: 'open', 'not_yet' or 'closed'.
      state: mine.includes(team) ? sectionState(event, Boolean(log)) : null,
      rows,
    });
  }
  sections.sort((a, b) => teamOrder(a.team) - teamOrder(b.team));
  return { sections, window: attendanceWindow(event) };
}

router.get(
  '/:id/attendance',
  asyncHandler(async (req, res) => {
    if (!canViewAttendance(req.user)) throw forbidden('Kadr Leader Helpers cannot view attendance');
    const event = await loadEvent(req.params.id, req.user);
    if (!ATTENDANCE_EVENT_TYPES.includes(event.type)) throw badRequest('Attendance is not taken for this type of event');
    res.json(await attendanceSheet(event, req.user));
  })
);

// PUT /api/events/:id/attendance  { records: [{ user, status }] }
// Saves the sections this user records. Members of those teams left unmarked are saved as absent.
router.put(
  '/:id/attendance',
  asyncHandler(async (req, res) => {
    const event = await loadEvent(req.params.id, req.user);
    if (!ATTENDANCE_EVENT_TYPES.includes(event.type)) throw badRequest('Attendance is not taken for this type of event');
    const allowed = recordableTeams(req.user, event, TEAMS);
    const teams = openTeams(req.user, event, TEAMS);
    if (allowed.length && !teams.length) {
      const states = allowed.map((team) => sectionState(event, event.attendanceTeams.some((t) => t.team === team)));
      if (states.includes('not_yet')) throw badRequest('Attendance can be taken from the day of the event');
      throw badRequest(
        event.attendanceTeams.length
          ? 'Attendance can only be corrected up to 14 days after the event'
          : 'Attendance can only be taken up to 7 days after the event'
      );
    }
    if (!teams.length) {
      throw forbidden(
        event.type === 'gawala_session'
          ? 'Only the Database/Attendance member assigned to Gawala takes Gawala Session attendance'
          : 'Only the Database/Attendance member assigned to this kadr can take its attendance'
      );
    }

    const records = Array.isArray(req.body.records) ? req.body.records : [];
    const statusByUser = new Map();
    for (const r of records) {
      if (!ATTENDANCE_STATUSES.includes(r?.status)) throw badRequest('Each member must be present, absent or excused');
      statusByUser.set(String(r.user), r.status);
    }

    for (const team of teams) {
      const log = event.attendanceTeams.find((t) => t.team === team);
      if (!log) {
        // First time for this team: its member list is fixed from team membership right now.
        const members = await currentMembers(team, event);
        for (const u of members) {
          event.attendance.push({ user: u._id, team, status: statusByUser.get(u._id.toString()) || 'absent' });
        }
        event.attendanceTeams.push({ team, takenAt: new Date(), takenBy: req.user._id });
      } else {
        for (const a of event.attendance) {
          if (a.team !== team) continue;
          const status = statusByUser.get(a.user.toString());
          if (status) a.status = status;
        }
        // Members who joined the kadr after it was saved: added only when marked (never absent by default).
        const listed = new Set(event.attendance.filter((a) => a.team === team).map((a) => a.user.toString()));
        for (const u of await currentMembers(team, event)) {
          const status = statusByUser.get(u._id.toString());
          if (status && !listed.has(u._id.toString())) event.attendance.push({ user: u._id, team, status });
        }
        log.takenAt = new Date();
        log.takenBy = req.user._id;
      }
    }
    await event.save();

    res.json({ ...(await attendanceSheet(event, req.user)), summary: attendanceSummary(event) });
  })
);

export default router;
