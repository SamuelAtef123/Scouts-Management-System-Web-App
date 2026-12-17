import { Event } from '../models/Event.js';
import { User } from '../models/User.js';
import { NO_ATTENDANCE_ROLES } from '../constants.js';

/**
 * The Group Leader and the 2 Group Leader Helpers are not on attendance sheets and have no attendance
 * percentages. This removes them from every sheet already taken (`userIds`, or everyone who holds one of
 * those roles now). Run when the server starts and when a member is given one of those roles.
 */
export async function dropFromAttendance(userIds) {
  const ids = userIds || (await User.find({ role: { $in: NO_ATTENDANCE_ROLES } }).distinct('_id'));
  if (!ids.length) return 0;
  const res = await Event.updateMany({ 'attendance.user': { $in: ids } }, { $pull: { attendance: { user: { $in: ids } } } });
  return res.modifiedCount;
}
