import { config } from '../config.js';
import { isDriveEnabled } from '../services/storage.js';
import { describeCounts, dumpDatabase } from './data.js';
import { deleteDriveBackup, listDriveBackups, listDriveFiles, saveToDrive, updateDriveFile } from './drive.js';
import { REPORT_NAME, buildAttendanceWorkbook, yearToDate } from './attendanceReport.js';

/*
 * Automatic backup. Every AUTO_BACKUP_DAYS (30) the running server saves a dated file,
 * "scouts-backup-automatic-2026-12-01.json.gz", in the "Scouts - backups" folder in Google Drive,
 * then deletes older automatic files so only the newest AUTO_BACKUP_KEEP (3) remain. So damage that
 * goes unnoticed for weeks can still be undone from an older copy.
 * It checks soon after starting (the free host sleeps, so it starts often) and then once a day.
 * Backups made by hand (npm run backup) are never deleted.
 */
export const AUTO_PREFIX = 'scouts-backup-automatic';
const DAY = 24 * 60 * 60 * 1000;
const isAuto = (f) => f.name.startsWith(AUTO_PREFIX) && f.name.endsWith('.json.gz');

export function autoName(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${AUTO_PREFIX}-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.json.gz`;
}

let running = false;

/** Makes the automatic backup if it is due. Returns what happened, for the log. `store` is replaceable in tests. */
export async function autoBackupIfDue({ now = new Date(), days = config.autoBackup.days, keep = config.autoBackup.keep, store } = {}) {
  const s = store || { list: listDriveBackups, create: saveToDrive, remove: deleteDriveBackup, dump: dumpDatabase };
  if (running) return 'already running';
  running = true;
  try {
    const newestFirst = (files) => files.filter(isAuto).sort((a, b) => new Date(b.modifiedTime) - new Date(a.modifiedTime));
    const autos = newestFirst(await s.list());
    const age = autos.length ? now - new Date(autos[0].modifiedTime) : Infinity;
    if (age < days * DAY) return `not due (last one ${Math.floor(age / DAY)} day(s) ago)`;

    const name = autoName(now);
    const { buffer, counts } = await s.dump();
    await s.create(name, buffer);
    // Only delete old copies once the new one is safely saved.
    const old = newestFirst(await s.list()).slice(keep);
    for (const f of old) await s.remove(f.id);
    return `saved to Google Drive / Scouts - backups / ${name} (${describeCounts(counts)})${old.length ? `; removed ${old.length} older automatic backup(s)` : ''}`;
  } finally {
    running = false;
  }
}

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
let reporting = false;

/** Saves the attendance file: updates the one file if it exists, otherwise creates it. */
export async function saveAttendanceFile(now = new Date(), store) {
  const s = store || { list: () => listDriveFiles(REPORT_NAME), create: (n, b) => saveToDrive(n, b, XLSX), update: (id, b) => updateDriveFile(id, b, XLSX), build: buildAttendanceWorkbook };
  const existing = (await s.list()).find((f) => f.name === REPORT_NAME);
  const { buffer, counts } = await s.build(now);
  if (existing) await s.update(existing.id, buffer);
  else await s.create(REPORT_NAME, buffer);
  return counts;
}

/**
 * The attendance file is refreshed once per calendar month (the first check of the month): the same
 * file each time, with that month's events added next to the earlier months.
 */
export async function monthlyReportIfDue({ now = new Date(), store } = {}) {
  const s = store || { list: () => listDriveFiles(REPORT_NAME), create: (n, b) => saveToDrive(n, b, XLSX), update: (id, b) => updateDriveFile(id, b, XLSX), build: buildAttendanceWorkbook };
  if (reporting) return 'already running';
  reporting = true;
  try {
    const existing = (await s.list()).find((f) => f.name === REPORT_NAME);
    const last = existing && new Date(existing.modifiedTime);
    if (last && last.getFullYear() === now.getFullYear() && last.getMonth() === now.getMonth()) return 'not due (updated this month)';
    const counts = await saveAttendanceFile(now, s);
    return `updated ${REPORT_NAME} (${counts.members} members, ${counts.events} events with attendance)`;
  } finally {
    reporting = false;
  }
}

let exporting = false;

/**
 * Saves this year's attendance so far (1 January to today) as its own dated file in the backups folder,
 * in the same layout as the monthly file. Made again on the same day, it replaces that day's file.
 */
export async function saveYearToDateFile(now = new Date(), store) {
  const { from, name } = yearToDate(now);
  const s = store || { list: () => listDriveFiles(name), create: (n, b) => saveToDrive(n, b, XLSX), update: (id, b) => updateDriveFile(id, b, XLSX), build: buildAttendanceWorkbook };
  if (exporting) throw Object.assign(new Error('The file is already being made, try again in a minute'), { status: 409 });
  exporting = true;
  try {
    const existing = (await s.list()).find((f) => f.name === name);
    const { buffer, counts } = await s.build(now, { from });
    if (existing) await s.update(existing.id, buffer);
    else await s.create(name, buffer);
    return { name, counts };
  } finally {
    exporting = false;
  }
}

/** Starts the checks. Does nothing when automatic backups are off or Google Drive is not set up. */
export function startAutoBackup() {
  if (!config.autoBackup.enabled) return;
  if (!isDriveEnabled()) {
    console.warn('Automatic backup is on, but Google Drive is not set up, so no automatic backups are made.');
    return;
  }
  const check = () =>
    autoBackupIfDue()
      .then((result) => result.startsWith('saved') && console.log(`Automatic backup ${result}`))
      .catch((err) => console.error(`Automatic backup failed: ${err.message}`))
      .then(() => monthlyReportIfDue())
      .then((result) => result?.startsWith('updated') && console.log(`Monthly attendance file ${result}`))
      .catch((err) => console.error(`Monthly attendance file failed: ${err.message}`));
  setTimeout(check, 60 * 1000).unref(); // a minute after starting, so waking up stays fast
  setInterval(check, DAY).unref();
  const { days, keep } = config.autoBackup;
  console.log(`Automatic backup: every ${days} days to Google Drive / Scouts - backups, keeping the newest ${keep}; attendance Excel file (${REPORT_NAME}) updated every month`);
}
