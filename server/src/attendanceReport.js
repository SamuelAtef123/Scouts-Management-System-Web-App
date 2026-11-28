/*
 * Makes the attendance Excel file now (the live server also makes one every month by itself).
 *
 *   npm run attendance-report                     -> to Google Drive / Scouts - backups
 *   npm run attendance-report -- --to <folder>    -> to a folder on this computer
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';
import { connect } from './backup.js';
import { buildAttendanceWorkbook, reportName } from './backup/attendanceReport.js';
import { saveToDrive } from './backup/drive.js';

async function main() {
  const i = process.argv.indexOf('--to');
  const to = i > -1 ? process.argv[i + 1] : undefined;
  await connect();
  const { buffer, counts } = await buildAttendanceWorkbook();
  const name = reportName().replace('.xlsx', `-${new Date().toISOString().slice(8, 10)}.xlsx`); // by hand: with the day
  if (to) {
    await fs.mkdir(to, { recursive: true });
    await fs.writeFile(path.resolve(to, name), buffer);
    console.log(`Saved ${path.resolve(to, name)}`);
  } else {
    await saveToDrive(name, buffer, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    console.log(`Saved Google Drive / Scouts - backups / ${name}`);
  }
  console.log(`${counts.members} members, ${counts.events} events with attendance.`);
}

main()
  .catch((err) => {
    console.error(`Attendance file failed: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
