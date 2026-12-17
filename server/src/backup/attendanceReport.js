import ExcelJS from 'exceljs';
import { Event } from '../models/Event.js';
import { User } from '../models/User.js';
import { TEAMS, NO_ATTENDANCE_ROLES } from '../constants.js';
import { ATTENDANCE_ASSIGNMENTS } from '../attendanceAssignments.js';

/*
 * The attendance workbook: ONE sheet with the kadrs one under another. For each kadr:
 *   Kadr: <name>
 *   Name | a column per event, grouped under its month (oldest first) | 4 attendance percentages
 * In each cell 1 = present, 0 = absent, "-" = excused, empty = not on that event's sheet.
 * The percentages are worked out as in the app: present ÷ (present + absent), overall and for each
 * event type; for Gawala members a Gawala Session also counts as their Kadr Session (once overall).
 * A Database/Attendance member is listed under the kadr they take attendance for too; a member listed
 * under two kadrs shows the same percentages in both (all their attendance in the file, as in the app).
 * Used for the monthly file (all attendance so far) and the year-to-date file (`from` 1 January).
 */
const KADR_AR = { Ashbal: 'أشبال', Zahrat: 'زهرات', Kashafeen: 'كشافين', Morshedat: 'مرشدات', Gawala: 'جوالة', Morsha7een: 'مرشحين' };
const KADR_COLOR = { Ashbal: 'FFE3A400', Zahrat: 'FF1E9E4A', Kashafeen: 'FF2B2E8F', Morshedat: 'FFD7262E', Gawala: 'FF0F7C86', Morsha7een: 'FFC2571A' };
const MARK = { present: 1, absent: 0, excused: '-' };
const NAVY = 'FF1F2A5E';
const NAVY_SOFT = 'FF3A4578';
const PURPLE = 'FF6D3FB5';
const LIGHT = 'FFF1EBFA';
const PRINT = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
// The 4 percentages at the end of each row.
const RATES = [
  ['all', 'Overall'],
  ['team_session', 'Kadr Session'],
  ['preparation_meeting', 'Preparation Meeting'],
  ['gawala_session', 'Gawala Session'],
];

const rate = (c) => (c && c.present + c.absent ? Math.round((c.present / (c.present + c.absent)) * 100) / 100 : '');
const TZ = () => process.env.TZ || 'Africa/Cairo';
const monthText = (d) => new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: TZ() }).format(d);
const dayText = (d) => new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: TZ() }).format(d);
const shortDay = (d) => new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', timeZone: TZ() }).format(d);

const WHITE_LINE = { style: 'thin', color: { argb: 'FFFFFFFF' } };
function headerCell(cell, fill) {
  cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
  cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  cell.border = { top: WHITE_LINE, left: WHITE_LINE, bottom: WHITE_LINE, right: WHITE_LINE };
}

/**
 * Builds the workbook. Returns { buffer, counts: { members, events } }.
 * `from`: only events from that day (the year-to-date file); all events otherwise.
 */
export async function buildAttendanceWorkbook(now = new Date(), { from } = {}) {
  const events = await Event.find({ 'attendanceTeams.0': { $exists: true }, startDate: { $lte: now, ...(from ? { $gte: from } : {}) } })
    .select('title type team startDate attendance attendanceTeams')
    .sort({ startDate: 1 })
    .lean();
  // The Group Leader and Helpers have no attendance: they are not in the file.
  const users = await User.find({ role: { $nin: NO_ATTENDANCE_ROLES } }).select('name username role team isActive').lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Light of the World Scouts';
  wb.created = now;
  const ws = wb.addWorksheet('Attendance', { views: [{ state: 'frozen', xSplit: 1 }], pageSetup: PRINT });
  const period = from ? `Attendance from ${dayText(from)} to ${dayText(now)}` : `Attendance up to ${dayText(now)}`;
  ws.addRow([`${period}  ·  1 = present, 0 = absent, - = excused  ·  % = present ÷ (present + absent)`]).font = { italic: true, color: { argb: 'FF6B7190' } };
  ws.addRow([]);

  // Each member's 4 percentages, from all their attendance in the file (any kadr's part of any event).
  const ratesOf = new Map();
  for (const e of events) {
    for (const a of e.attendance) {
      const key = String(a.user);
      const c = ratesOf.get(key) || {};
      const add = (k) => {
        c[k] ??= { present: 0, absent: 0 };
        if (a.status !== 'excused') c[k][a.status] += 1;
      };
      add('all');
      add(e.type);
      // A Gawala Session is also the Gawala kadr's own meeting.
      if (e.type === 'gawala_session' && a.team === 'Gawala') add('team_session');
      ratesOf.set(key, c);
    }
  }

  let memberCount = 0;
  let widest = 1;
  for (const team of TEAMS) {
    const teamEvents = events.filter((e) => e.attendanceTeams.some((t) => t.team === team));
    // Everyone on this kadr's sheets, plus today's active members of the kadr (they may have none yet).
    // ... and the Database/Attendance member who takes this kadr's attendance.
    const recorder = (u) => u.role === 'database_team' && ATTENDANCE_ASSIGNMENTS[u.username] === team;
    const ids = new Set(users.filter((u) => u.isActive && (u.team === team || recorder(u))).map((u) => String(u._id)));
    for (const e of teamEvents) for (const a of e.attendance) if (a.team === team) ids.add(String(a.user));
    const members = [...ids].map((id) => byId.get(id)).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
    const nEv = teamEvents.length;
    const rateCol = 2 + nEv; // first of the 4 percentage columns
    const lastCol = rateCol + RATES.length - 1;
    widest = Math.max(widest, lastCol);

    // Kadr: <name>
    const title = ws.addRow([`Kadr: ${team} ${KADR_AR[team]}`]);
    ws.mergeCells(title.number, 1, title.number, lastCol);
    title.getCell(1).font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
    title.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: KADR_COLOR[team] } };
    title.getCell(1).alignment = { vertical: 'middle', indent: 1 };
    title.height = 24;

    // Name | months over their events | Attendance %
    const months = teamEvents.map((e) => monthText(new Date(e.startDate)));
    const top = ws.addRow(['Name', ...months, ...RATES.map(() => 'Attendance %')]);
    const second = ws.addRow(['', ...teamEvents.map((e) => `${shortDay(new Date(e.startDate))}\n${e.title}`), ...RATES.map(([, label]) => label)]);
    ws.mergeCells(top.number, 1, second.number, 1);
    for (let i = 0; i < nEv; ) {
      let j = i;
      while (j + 1 < nEv && months[j + 1] === months[i]) j += 1;
      if (j > i) ws.mergeCells(top.number, 2 + i, top.number, 2 + j);
      i = j + 1;
    }
    ws.mergeCells(top.number, rateCol, top.number, lastCol);
    for (let c = 1; c <= lastCol; c++) {
      headerCell(top.getCell(c), c >= rateCol ? PURPLE : NAVY);
      headerCell(second.getCell(c), c >= rateCol ? PURPLE : NAVY_SOFT);
    }
    second.height = 60;

    for (const m of members) {
      const counts = ratesOf.get(String(m._id)) || {};
      const cells = teamEvents.map((e) => {
        const row = e.attendance.find((a) => a.team === team && String(a.user) === String(m._id));
        return row ? MARK[row.status] : '';
      });
      const line = ws.addRow([m.name + (m.isActive ? '' : ' (inactive)'), ...cells, ...RATES.map(([key]) => rate(counts[key]))]);
      line.eachCell({ includeEmpty: true }, (c, col) => {
        if (col > lastCol) return;
        c.border = { bottom: { style: 'hair', color: { argb: 'FFCFC6EA' } } };
        if (col > 1) c.alignment = { horizontal: 'center' };
        if (col >= rateCol) {
          c.numFmt = '0%';
          c.font = { bold: true, color: { argb: 'FF1F2A5E' } };
        }
        if (memberCount % 2) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: LIGHT } };
      });
      memberCount += 1;
    }
    if (!members.length) ws.addRow(['No members yet']).font = { italic: true, color: { argb: 'FF6B7190' } };
    ws.addRow([]);
    ws.addRow([]);
  }
  ws.getColumn(1).width = 28;
  for (let i = 2; i <= widest; i++) ws.getColumn(i).width = 17;
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), counts: { members: memberCount, events: events.length } };
}

/** One file, updated every month (all attendance so far, months side by side). */
export const REPORT_NAME = 'scouts-attendance.xlsx';

/** The start of this year (1 January, local time) and the year-to-date file's name for `now`. */
export function yearToDate(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const from = new Date(now.getFullYear(), 0, 1);
  return { from, name: `scouts-attendance-${now.getFullYear()}-year-to-date-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.xlsx` };
}
