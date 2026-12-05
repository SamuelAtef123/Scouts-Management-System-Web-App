/*
 * Updates the attendance Excel file now (the live server also updates it every month by itself).
 *
 *   npm run attendance-report                     -> to Google Drive / Scouts - backups
 *   npm run attendance-report -- --to <folder>    -> to a folder on this computer
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';
import { connect } from './backup.js';
import { REPORT_NAME, buildAttendanceWorkbook } from './backup/attendanceReport.js';
import { saveAttendanceFile } from './backup/auto.js';

async function main() {
  const i = process.argv.indexOf('--to');
  const to = i > -1 ? process.argv[i + 1] : undefined;
  await connect();
  if (to) {
    const { buffer, counts } = await buildAttendanceWorkbook();
    await fs.mkdir(to, { recursive: true });
    await fs.writeFile(path.resolve(to, REPORT_NAME), buffer);
    console.log(`Saved ${path.resolve(to, REPORT_NAME)} (${counts.members} members, ${counts.events} events with attendance)`);
  } else {
    const counts = await saveAttendanceFile();
    console.log(`Updated Google Drive / Scouts - backups / ${REPORT_NAME} (${counts.members} members, ${counts.events} events with attendance)`);
  }
}

main()
  .catch((err) => {
    console.error(`Attendance file failed: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
