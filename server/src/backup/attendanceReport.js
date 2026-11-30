import ExcelJS from 'exceljs';
import { Event } from '../models/Event.js';
import { User } from '../models/User.js';
import { TEAMS } from '../constants.js';

/*
 * The attendance workbook: ONE file next to the backups, updated every month with all attendance so far:
 * - "Summary": every member with their totals and attendance %;
 * - one sheet per kadr: a row per member, a column per event (oldest first), and in each cell
 *   1 = present, 0 = absent, "-" = excused, empty = not on that event's sheet.
 * Attendance % = present ÷ (present + absent), as in the app. All attendance up to the day it is made.
 */
const KADR_AR = { Ashbal: 'أشبال', Zahrat: 'زهرات', Kashafeen: 'كشافين', Morshedat: 'مرشدات', Gawala: 'جوالة' };
const TYPE = { team_session: 'Kadr Session', preparation_meeting: 'Preparation Meeting', gawala_session: 'Gawala Session', other: 'Others' };
const ROLE = {
  scout_leader: 'Group Leader',
  scout_leader_helper: 'Group Leader Helper',
  database_team: 'Database / Attendance',
  team_leader: 'Kadr Leader',
  team_leader_helper: 'Kadr Leader Helper',
};
const MARK = { present: 1, absent: 0, excused: '-' };
const NAVY = 'FF1F2A5E';
const PRINT = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
const LIGHT = 'FFF1EBFA';

const rate = (c) => (c.present + c.absent ? Math.round((c.present / (c.present + c.absent)) * 100) / 100 : null);
const monthText = (d) => new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: process.env.TZ || 'Africa/Cairo' }).format(d);
const dayText = (d) => new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: process.env.TZ || 'Africa/Cairo' }).format(d);

function headerStyle(row) {
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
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
  const users = await User.find({}).select('name username role team isActive').lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Light of the World Scouts';
  wb.created = now;
  const summary = wb.addWorksheet('Summary', { views: [{ state: 'frozen', ySplit: 2 }], pageSetup: PRINT });
  const period = from ? `Attendance from ${dayText(from)} to ${dayText(now)}` : `Attendance up to ${dayText(now)}`;
  summary.addRow([`${period}  ·  1 = present, 0 = absent, - = excused  ·  % = present ÷ (present + absent)`]);
  summary.mergeCells(1, 1, 1, 8);
  summary.getRow(1).font = { italic: true, color: { argb: 'FF6B7190' } };
  const sumHead = summary.addRow(['Kadr', 'Name', 'Username', 'Role', 'Present', 'Absent', 'Excused', 'Attendance %']);
  headerStyle(sumHead);
  summary.columns = [{ width: 20 }, { width: 28 }, { width: 22 }, { width: 22 }, { width: 10 }, { width: 10 }, { width: 10 }, { width: 14 }];

  let memberCount = 0;
  for (const team of TEAMS) {
    const teamEvents = events.filter((e) => e.attendanceTeams.some((t) => t.team === team));
    // Everyone on this kadr's sheets, plus today's active members of the kadr (they may have none yet).
    const ids = new Set(users.filter((u) => u.isActive && u.team === team).map((u) => String(u._id)));
    for (const e of teamEvents) for (const a of e.attendance) if (a.team === team) ids.add(String(a.user));
    const members = [...ids].map((id) => byId.get(id)).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));

    const ws = wb.addWorksheet(`${team} ${KADR_AR[team]}`, {
      views: [{ state: 'frozen', xSplit: 7, ySplit: 4 }],
      pageSetup: PRINT, // printed: landscape, as wide as the page
    });
    const fixed = ['Name', 'Username', 'Role', 'Present', 'Absent', 'Excused', 'Attendance %'];
    // A row of months above the dates: each month's events sit next to the previous month's.
    const months = teamEvents.map((e) => monthText(new Date(e.startDate)));
    const r0 = ws.addRow([...fixed.map(() => ''), ...months]);
    for (let i = 0; i < months.length; ) {
      let j = i;
      while (j + 1 < months.length && months[j + 1] === months[i]) j += 1;
      if (j > i) ws.mergeCells(1, 8 + i, 1, 8 + j);
      i = j + 1;
    }
    headerStyle(r0);
    r0.eachCell((c, col) => {
      if (col >= 8) c.border = { left: { style: 'medium', color: { argb: 'FFB9A3E0' } } };
    });
    const r1 = ws.addRow([...fixed.map(() => ''), ...teamEvents.map((e) => dayText(new Date(e.startDate)))]);
    const r2 = ws.addRow([...fixed.map(() => ''), ...teamEvents.map((e) => e.title)]);
    const r3 = ws.addRow([...fixed, ...teamEvents.map((e) => TYPE[e.type] || e.type)]);
    [r1, r2, r3].forEach(headerStyle);
    r2.height = 64;

    for (const m of members) {
      const counts = { present: 0, absent: 0, excused: 0 };
      const cells = teamEvents.map((e) => {
        const row = e.attendance.find((a) => a.team === team && String(a.user) === String(m._id));
        if (!row) return '';
        counts[row.status] += 1;
        return MARK[row.status];
      });
      const r = rate(counts);
      const line = ws.addRow([m.name + (m.isActive ? '' : ' (inactive)'), m.username, ROLE[m.role] || m.role, counts.present, counts.absent, counts.excused, r, ...cells]);
      line.getCell(7).numFmt = '0%';
      for (let i = 8; i < 8 + cells.length; i++) line.getCell(i).alignment = { horizontal: 'center' };
      const s = summary.addRow([`${team} ${KADR_AR[team]}`, m.name + (m.isActive ? '' : ' (inactive)'), m.username, ROLE[m.role] || m.role, counts.present, counts.absent, counts.excused, r]);
      s.getCell(8).numFmt = '0%';
      memberCount += 1;
    }
    ws.getColumn(1).width = 26;
    ws.getColumn(2).width = 20;
    ws.getColumn(3).width = 20;
    for (let i = 4; i <= 7; i++) ws.getColumn(i).width = 11;
    for (let i = 8; i < 8 + teamEvents.length; i++) ws.getColumn(i).width = 16;
    ws.getColumn(7).eachCell((c, n) => {
      if (n > 4) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: LIGHT } };
    });
  }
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
