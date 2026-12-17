import { useMemo, useState } from 'react';
import { ClipboardCheck, FileSpreadsheet, Pencil, Plus, Search, Shield, Users } from 'lucide-react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useApi } from '../hooks.js';
import { LED_BY, MEMBER_ROLE_TEAMS, ROLES, roleLabel, TEAMS, teamName, hasNoAttendance } from '../constants.js';
import { t as tr, isArabic } from '../i18n.jsx';
import { displayPhone, localPhone } from '../format.js';
import PhoneInput from '../components/PhoneInput.jsx';
import { Avatar, EmptyState, ErrorBox, Field, Modal, Spinner, TeamChip, useToast } from '../components/ui.jsx';
import AttendanceByType from '../components/AttendanceByType.jsx';
import { Award, MemberBadges } from '../components/Badges.jsx';

// How many ACTIVE accounts each role can have (Kadr Leaders: one per kadr). The server checks this too.
const ROLE_LIMITS = { scout_leader: 1, scout_leader_helper: 2, database_team: 5, team_leader: 5 };

function MemberForm({ member, members = [], onClose, onSaved }) {
  const { user } = useAuth();
  const isSelf = member?._id === user._id;
  // The 3 non-privileged Database members manage only their assigned team, and only these roles.
  const limited = !user.permissions.allTeams;
  const allTeamOptions = TEAMS.filter((t) => (user.permissions.memberTeams || []).includes(t.id));
  // They choose a role only when adding a member: they never change one (the server checks this too).
  const baseRoles = limited ? ROLES.filter((r) => ['team_leader', 'team_leader_helper'].includes(r.id)) : ROLES;
  const [form, setForm] = useState({
    name: member?.name || '',
    username: member?.username || '',
    phone: localPhone(member?.phone),
    email: member?.email || '',
    role: member?.role || 'team_leader_helper',
    team: member?.team || (limited ? allTeamOptions[0]?.id || '' : ''),
    isPrivileged: member?.isPrivileged || false,
    isActive: member?.isActive ?? true,
    password: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const teamOptions = allTeamOptions;
  // "Kadr Member" is only offered once the kadr is Morsha7een: the other kadrs have no plain members.
  // Morsha7een has no Kadr Leader of its own (the Gawala Kadr Leader leads it).
  const roleOptions = baseRoles
    .filter((r) => r.id !== 'team_member' || MEMBER_ROLE_TEAMS.includes(form.team))
    .filter((r) => r.id !== 'team_leader' || !LED_BY[form.team] || member?.role === 'team_leader');
  const pickTeam = (e) => {
    const team = e.target.value;
    setForm((f) => ({
      ...f,
      team,
      role: (f.role === 'team_member' && !MEMBER_ROLE_TEAMS.includes(team)) || (f.role === 'team_leader' && LED_BY[team]) ? 'team_leader_helper' : f.role,
    }));
  };
  // Other active accounts, to show which roles are full.
  const others = members.filter((m) => m.isActive && m._id !== member?._id);
  const isFull = (role) => ROLE_LIMITS[role] !== undefined && others.filter((m) => m.role === role).length >= ROLE_LIMITS[role];
  const kadrHasLeader = form.role === 'team_leader' && others.some((m) => m.role === 'team_leader' && m.team === form.team);
  // Whose attendance this member takes follows their username (fixed in the server's list), shown as you type.
  const attendanceKadr = user.permissions.attendanceAssignments?.[form.username.trim().toLowerCase()] ?? member?.attendanceTeam ?? null;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body = { ...form, team: form.team || null };
    if (member && !body.password) delete body.password;
    try {
      const res = member ? await api.put(`/users/${member._id}`, body) : await api.post('/users', body);
      onSaved(res.user, !member);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };


  return (
    <Modal
      title={member ? tr('Edit member') : tr('Add member')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {tr('Cancel')}
          </button>
          <button type="submit" form="member-form" className="btn btn-primary" disabled={busy}>
            {busy ? tr('Saving…') : member ? tr('Save changes') : tr('Add member')}
          </button>
        </>
      }
    >
      <form id="member-form" className="form" onSubmit={submit}>
        <Field label={tr('Full name')}>
          <input value={form.name} onChange={set('name')} required maxLength={80} />
        </Field>
        <div className="form-row">
          <Field label={tr('Username')} hint={tr('Used to sign in')}>
            <input value={form.username} onChange={set('username')} required autoCapitalize="none" pattern="[A-Za-z0-9._\-]{3,30}" />
          </Field>
          <Field label={tr('Phone (optional)')}>
            <PhoneInput value={form.phone} onChange={(phone) => setForm((f) => ({ ...f, phone }))} />
          </Field>
        </div>
        <Field label={tr('Email (optional)')} hint={tr('If empty, they are asked for it the first time they sign in')}>
          <input type="email" dir="ltr" value={form.email} onChange={set('email')} maxLength={120} autoCapitalize="none" autoComplete="off" />
        </Field>
        <div className="form-row">
          <Field label={tr('Kadr')} hint={tr('Decides whose attendance sheet they appear on')}>
            <select value={form.team} onChange={pickTeam} required>
              <option value="">{tr('Choose a kadr')}</option>
              {teamOptions.map((t) => (
                <option key={t.id} value={t.id} lang="ar">
                  {t.arabic}
                </option>
              ))}
            </select>
          </Field>
          <Field label={tr('Role')}>
            <select
              value={form.role}
              onChange={(e) => {
                const role = e.target.value;
                // Scouts Leader, Helpers and the Database team belong to the Gawala team.
                const gawala = ['scout_leader', 'scout_leader_helper', 'database_team'].includes(role);
                setForm((f) => ({ ...f, role, team: gawala && !f.team ? 'Gawala' : f.team }));
              }}
              disabled={isSelf || (limited && Boolean(member))}
            >
              {roleOptions.map((r) => {
                const full = isFull(r.id) && r.id !== member?.role;
                return (
                  <option key={r.id} value={r.id} disabled={full}>
                    {full ? `${r.label} (${tr('full')})` : r.label}
                  </option>
                );
              })}
            </select>
          </Field>
        </div>
        {limited && member && !isSelf && <p className="form-context">{tr('Only the privileged Database members can change a member\'s role.')}</p>}
        {kadrHasLeader && form.isActive && <p className="form-warning">{tr('This kadr already has an active Kadr Leader. Choose Kadr Leader Helper, or deactivate the current Kadr Leader first.')}</p>}
        {form.role === 'database_team' && (
          <p className="form-context">
            {attendanceKadr ? (
              <>
                {tr('Takes attendance for the')} <strong>{teamName(attendanceKadr)}</strong>
                {isArabic() ? tr('kadr.') : ` ${tr('kadr.')}`}
              </>
            ) : (
              tr("This username is not on the attendance list, so they won't take any kadr's attendance.")
            )}{' '}
            {tr("This is fixed by the system and can't be changed here.")}
          </p>
        )}
        {form.role === 'database_team' && !limited && (
          <label className="check">
            <input type="checkbox" checked={form.isPrivileged} onChange={set('isPrivileged')} />
            <span>
              <strong>{tr('Privileged member')}</strong>
              <small>{tr('Can manage events and tasks of every kadr')}</small>
            </span>
          </label>
        )}
        <Field
          label={member ? tr('New password (leave empty to keep)') : tr('Password (optional)')}
          hint={member ? tr('At least 8 characters') : tr('At least 8 characters. If empty, the password is {password}', { password: 'scouts123' })}
        >
          <input type="text" value={form.password} onChange={set('password')} minLength={8} autoComplete="new-password" />
        </Field>
        {member && !isSelf && (
          <label className="check">
            <input type="checkbox" checked={form.isActive} onChange={set('isActive')} />
            <span>
              <strong>{tr('Active')}</strong>
              <small>{tr('Inactive members cannot sign in or receive tasks')}</small>
            </span>
          </label>
        )}
        {error && <ErrorBox message={error} />}
      </form>
    </Modal>
  );
}

/** Read-only view of a member: details and attendance. */
function MemberDetails({ member, onClose, onEdit, onBadgesChanged }) {
  const { data, error, loading } = useApi(`/users/${member._id}`);
  const badges = useApi(`/badges/user/${member._id}`);
  const setBadges = (update) => {
    badges.setData(update);
    onBadgesChanged?.();
  };
  const a = data?.attendance;
  return (
    <Modal
      title={tr('Member')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {tr('Close')}
          </button>
          {onEdit && (
            <button type="button" className="btn btn-primary" onClick={onEdit}>
              <Pencil size={16} /> {tr('Edit')}
            </button>
          )}
        </>
      }
    >
      <div className="member-detail-head">
        <Avatar person={member} size={56} />
        <div>
          <h3>{member.name}</h3>
          <p className="muted">
            <bdi dir="ltr">@{member.username}</bdi>
          </p>
        </div>
      </div>
      <dl className="detail-list">
        <div>
          <dt>{tr('Role')}</dt>
          <dd>
            {roleLabel(member)}
            {member.isPrivileged && ` (${tr('privileged')})`}
          </dd>
        </div>
        <div>
          <dt>{tr('Kadr')}</dt>
          <dd>{member.attendanceTeam || member.team ? <TeamChip team={member.attendanceTeam || member.team} size="sm" /> : '–'}</dd>
        </div>
        {member.attendanceTeam && (
          <div>
            <dt>{tr('Takes attendance for')}</dt>
            <dd>{(member.attendanceTeams?.length ? member.attendanceTeams : [member.attendanceTeam]).map(teamName).join(tr(' and '))}</dd>
          </div>
        )}
        <div>
          <dt>{tr('Phone')}</dt>
          <dd>{member.phone ? <a href={`tel:${member.phone}`} dir="ltr">{displayPhone(member.phone)}</a> : '–'}</dd>
        </div>
        <div className="detail-wide">
          <dt>{tr('Email')}</dt>
          <dd>
            {member.email ? <a href={`mailto:${member.email}`} dir="ltr" className="detail-email">{member.email}</a> : '–'}
            {member.email && !member.emailVerified && <span className="not-confirmed"> · {tr('not confirmed yet')}</span>}
          </dd>
        </div>
        <div>
          <dt>{tr('Status')}</dt>
          <dd>{member.isActive ? tr('Active') : tr('Inactive')}</dd>
        </div>
      </dl>

      <MemberBadges member={member} data={badges.data} setData={setBadges} />

      {/* The Group Leader and Helpers have no attendance. */}
      {!hasNoAttendance(member) && (
      <>
      <h3 className="detail-section">
        <ClipboardCheck size={17} /> {tr('Attendance')}
      </h3>
      {loading && !data ? (
        <Spinner />
      ) : error ? (
        <ErrorBox message={error} />
      ) : !a.sessions ? (
        <p className="muted">{tr('No attendance recorded yet.')}</p>
      ) : (
        <>
          <div className="attend-rate">
            <div className="rate-ring" style={{ '--p': a.rate ?? 0 }}>
              <span>{a.rate === null ? '–' : `${a.rate}%`}</span>
            </div>
            <div>
              <strong>
                {tr('{n} of {total} sessions attended', { n: a.present, total: a.present + a.absent })}
              </strong>
              <p className="muted">
                {tr('{a} absent · {e} excused', { a: a.absent, e: a.excused })}
              </p>
            </div>
          </div>
          <AttendanceByType byType={a.byType} />
        </>
      )}
      </>
      )}
    </Modal>
  );
}

function RateBadge({ rate }) {
  if (rate === null || rate === undefined) return <span className="rate-badge rate-none">–</span>;
  const tone = rate >= 75 ? 'good' : rate >= 50 ? 'mid' : 'low';
  return (
    <span className={`rate-badge rate-${tone}`} title={tr('Attendance')}>
      <b>{rate}%</b>
      <i aria-hidden="true">
        <span style={{ width: `${rate}%` }} />
      </i>
    </span>
  );
}

/** Database / Attendance team: save this year's attendance so far to the Google Drive backups folder. */
function AttendanceFileCard() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const data = await api.post('/reports/attendance-year-to-date');
      setSaved(data.name);
      toast(tr('Saved to Google Drive'));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card export-card">
      <span className="export-icon">
        <FileSpreadsheet size={22} />
      </span>
      <div className="export-text">
        <strong>{tr('Attendance this year')}</strong>
        <span className="muted">{tr("Save this year's attendance so far (1 January to today) as an Excel file in the Google Drive backups folder.")}</span>
        {saved && (
          <span className="export-done">
            {tr('Saved:')} <bdi dir="ltr">{saved}</bdi>
          </span>
        )}
        {error && <ErrorBox message={error} />}
      </div>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>
        {busy ? tr('Saving…') : tr('Save to Google Drive')}
      </button>
    </section>
  );
}

export default function Members() {
  const toast = useToast();
  const { user } = useAuth();
  const canEdit = user.permissions.manageUsers; // only the privileged Database/Attendance members
  // Teams whose members this user can view (one team for the non-privileged Database members).
  const myTeams = user.permissions.memberTeams || [];
  const filterTeams = TEAMS.filter((t) => myTeams.includes(t.id));
  const { data, error, loading, reload, setData } = useApi('/users?scope=members&includeInactive=true');
  const rates = useApi('/users/attendance');
  const badgeCounts = useApi('/badges/counts');
  const [query, setQuery] = useState('');
  const [team, setTeam] = useState('');
  const [viewing, setViewing] = useState(null);
  const [editing, setEditing] = useState(null); // {} for new

  const members = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.users || []).filter(
      (u) => (!team || u.team === team) && (!q || u.name.toLowerCase().includes(q) || u.username.includes(q))
    );
  }, [data, query, team]);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{tr('Members')}</h1>
          <p className="muted">
            {filterTeams.length === 1 && `${tr('{team} kadr', { team: teamName(filterTeams[0].id) })} · `}
            {data ? tr('{n} active members', { n: data.users.filter((u) => u.isActive).length }) : tr('Loading…')}
            {!canEdit && ` · ${tr('view only')}`}
          </p>
        </div>
        {canEdit && (
          <button className="btn btn-primary" onClick={() => setEditing({})}>
            <Plus size={18} /> <span className="desktop-only-inline">{tr('Add member')}</span>
            <span className="mobile-only-inline">{tr('Add')}</span>
          </button>
        )}
      </header>

      {user.permissions.exportAttendance && <AttendanceFileCard />}

      <div className="search">
        <Search size={18} />
        <input placeholder={tr('Search by name or username')} value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {filterTeams.length > 1 && (
      <div className="chips">
        <button className={`chip ${!team ? 'active' : ''}`} onClick={() => setTeam('')}>
          {tr('Everyone')}
        </button>
        {filterTeams.map((t) => (
          <button key={t.id} className={`chip ${team === t.id ? 'active' : ''}`} style={{ '--team': t.color, '--team-soft': t.soft }} onClick={() => setTeam(t.id)}>
            <span className="team-dot" />
            <span lang="ar">{t.arabic}</span>
          </button>
        ))}
      </div>
      )}

      {loading && !data ? (
        <Spinner />
      ) : error ? (
        <ErrorBox message={error} onRetry={reload} />
      ) : members.length === 0 ? (
        <EmptyState icon={Users} title={tr('No members found')} />
      ) : (
        <div className="member-list">
          {members.map((u) => (
            <button key={u._id} className={`member ${u.isActive ? '' : 'inactive'}`} onClick={() => setViewing(u)}>
              <Avatar person={u} />
              <span className="member-text">
                <strong>
                  {u.name}
                  {u.isPrivileged && <Shield size={14} className="privileged" aria-label={tr('Privileged')} />}
                  {badgeCounts.data?.counts[u._id] > 0 && (
                    <span className="badge-count" title={tr('{n} badges', { n: badgeCounts.data.counts[u._id] })}>
                      <Award size={13} aria-hidden="true" />
                      {badgeCounts.data.counts[u._id]}
                    </span>
                  )}
                </strong>
                <span>
                  {roleLabel(u)}
                  {u.attendanceTeam && ` · ${tr('attendance: {team}', { team: (u.attendanceTeams?.length ? u.attendanceTeams : [u.attendanceTeam]).map(teamName).join(tr(' and ')) })}`} · <bdi dir="ltr">@{u.username}</bdi>
                  {!u.isActive && ` · ${tr('Inactive')}`}
                </span>
              </span>
              <span className="member-side">
                {/* A Database member's kadr is shown as the one they take attendance for. */}
                {(u.attendanceTeam || u.team) && <TeamChip team={u.attendanceTeam || u.team} size="sm" />}
                {!hasNoAttendance(u) && <RateBadge rate={rates.data?.rates[u._id]?.rate} />}
              </span>
            </button>
          ))}
        </div>
      )}

      {viewing && (
        <MemberDetails
          member={viewing}
          onClose={() => setViewing(null)}
          onBadgesChanged={badgeCounts.reload}
          onEdit={
            canEdit
              ? () => {
                  setEditing(viewing);
                  setViewing(null);
                }
              : undefined
          }
        />
      )}

      {editing && canEdit && (
        <MemberForm
          members={data?.users || []}
          member={editing._id ? editing : undefined}
          onClose={() => setEditing(null)}
          onSaved={(saved, created) => {
            setData((d) => ({
              users: created ? [...d.users, saved].sort((a, b) => a.name.localeCompare(b.name)) : d.users.map((u) => (u._id === saved._id ? saved : u)),
            }));
            setEditing(null);
            toast(created ? tr('Member added') : tr('Member updated'));
          }}
        />
      )}
    </div>
  );
}
