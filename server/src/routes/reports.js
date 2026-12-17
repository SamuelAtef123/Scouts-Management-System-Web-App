import { Router } from 'express';
import { asyncHandler, badRequest, forbidden } from '../utils/httpError.js';
import { canExportAttendance } from '../utils/access.js';
import { isDriveEnabled } from '../services/storage.js';
import { saveYearToDateFile } from '../backup/auto.js';

/* Files the Database/Attendance team makes on request. */
const router = Router();

// POST /api/reports/attendance-year-to-date: this year's attendance so far, saved to Google Drive.
router.post(
  '/attendance-year-to-date',
  asyncHandler(async (req, res) => {
    if (!canExportAttendance(req.user)) throw forbidden('Only the Database / Attendance team can save the attendance file');
    if (!isDriveEnabled()) throw badRequest('Google Drive is not set up, so the file cannot be saved');
    const { name, counts } = await saveYearToDateFile();
    console.log(`Saved ${name} to Google Drive / Scouts - backups (by ${req.user.username})`);
    res.json({ name, members: counts.members, events: counts.events });
  })
);

export default router;
