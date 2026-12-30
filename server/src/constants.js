// The kadrs (teams) of the scouts group.
export const TEAMS = ['Ashbal', 'Zahrat', 'Kashafeen', 'Morshedat', 'Gawala', 'Morsha7een'];
// Morsha7een (candidates) stand apart: their own events are Kadr Sessions, Preparation Meetings and Others
// events, seen by their members, the Group Leader and Helpers and the 2 privileged Database members.
// They take part in whole-group events (Gawala Sessions and whole-group Others) like everyone else.
export const SEPARATE_TEAMS = ['Morsha7een'];
export const SEPARATE_TEAM_EVENT_TYPES = ['team_session', 'preparation_meeting', 'other'];
// The kadrs that have their own Database/Attendance member (Morsha7een's is in SEPARATE_ATTENDANCE).
export const GROUP_TEAMS = TEAMS.filter((t) => !SEPARATE_TEAMS.includes(t));
// The kadrs on a Gawala Session's sheet: every kadr, Morsha7een included.
export const GAWALA_SESSION_TEAMS = TEAMS;
// Kadrs without a Kadr Leader of their own, led by another kadr's Kadr Leader: Morsha7een's Kadr
// Leader is the Gawala Kadr Leader.
export const LED_BY = { Morsha7een: 'Gawala' };
// Kadrs that also have plain members (the Kadr Member role), besides their Kadr Leader and Helpers.
export const MEMBER_ROLE_TEAMS = ['Morsha7een'];

// User roles (personas).
export const ROLES = {
  SCOUT_LEADER: 'scout_leader',
  SCOUT_LEADER_HELPER: 'scout_leader_helper',
  DATABASE_TEAM: 'database_team',
  TEAM_LEADER: 'team_leader',
  TEAM_LEADER_HELPER: 'team_leader_helper',
  // A member who is neither Kadr Leader nor Helper (Morsha7een): like a Kadr Leader Helper, creates
  // Kadr Sessions for their kadr and manages the ones they created; does the tasks assigned to them.
  TEAM_MEMBER: 'team_member',
};

export const ROLE_VALUES = Object.values(ROLES);

// Not on attendance sheets and no attendance percentages: the Group Leader and the Group Leader Helpers.
export const NO_ATTENDANCE_ROLES = [ROLES.SCOUT_LEADER, ROLES.SCOUT_LEADER_HELPER];

// How many ACTIVE accounts each role can have (Kadr Leaders: one per kadr). Helpers and Kadr Members: no limit.
export const ROLE_LIMITS = {
  scout_leader: 1,
  scout_leader_helper: 2,
  database_team: 5,
  team_leader: 5,
};

export const REVIEW_STATUSES = ['pending', 'approved', 'changes'];

export const TASK_STATUSES = ['todo', 'in_progress', 'done'];

// Material types a user can upload for a task (PDF, Word, PowerPoint, text files, images).
export const ALLOWED_MATERIAL_TYPES = {
  'application/pdf': 'PDF',
  'application/msword': 'Word',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
  'application/vnd.ms-powerpoint': 'PowerPoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint',
  'text/plain': 'Text',
  'image/jpeg': 'Image',
  'image/png': 'Image',
  'image/webp': 'Image',
  'image/gif': 'Image',
  'image/heic': 'Image',
  'image/heif': 'Image',
};

// Event types. Attendance is taken for every type except "other".
export const EVENT_TYPES = ['team_session', 'preparation_meeting', 'gawala_session', 'other'];
// A Gawala Session belongs to the whole group (no single team) and lists members of ALL teams on its sheet.
// Every other type, including a Preparation Meeting, belongs to one team and lists only that team.
export const GROUP_EVENT_TYPES = ['gawala_session'];
export const ATTENDANCE_EVENT_TYPES = ['team_session', 'preparation_meeting', 'gawala_session'];
export const ATTENDANCE_STATUSES = ['present', 'absent', 'excused'];
