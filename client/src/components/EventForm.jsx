import { useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { EVENT_TYPES, TEAMS } from '../constants.js';
import { t as tr } from '../i18n.jsx';
import { toLocalInput } from '../format.js';
import { ErrorBox, Field, Modal } from './ui.jsx';

/** Create or edit an event. `event` is undefined when creating. */
export default function EventForm({ event, defaultTeam, onClose, onSaved }) {
  const { user } = useAuth();
  const allTeams = user.permissions.allTeams;
  // Preparation Meetings: Scouts Leader and Helpers for any team, a Team Leader for their own team.
  const groupLeader = ['scout_leader', 'scout_leader_helper'].includes(user.role);
  // ... and a Database member for the kadr(s) they take attendance for.
  const prepTeams = user.permissions.attendanceTeams || [];
  const canPrep = groupLeader || user.role === 'team_leader' || prepTeams.length > 0;
  // Gawala Sessions (for all people) are created by group-wide leaders and any member of the Gawala kadr.
  const canGawala = allTeams || user.team === 'Gawala';
  const teamsFor = (type) => {
    // A Kadr Leader's own kadrs (the Gawala Kadr Leader also leads Morsha7een); a Database member's kadr
    // and the kadr they take attendance for.
    const mine = user.permissions.leadTeams?.length ? user.permissions.leadTeams : user.permissions.ownTeams || [user.team];
    let list;
    if (type === 'preparation_meeting') list = groupLeader ? TEAMS.map((t) => t.id) : user.role === 'database_team' ? prepTeams : mine;
    else list = allTeams ? TEAMS.map((t) => t.id) : mine;
    // The Gawala kadr's session is the Gawala Session, so there is no Gawala "Kadr Session".
    if (type === 'team_session') list = list.filter((id) => id !== 'Gawala');
    // Morsha7een's Kadr Members create Kadr Sessions only ("Others" is for their Kadr Leader and Helpers).
    if (type === 'other' && user.role === 'team_member') list = [];
    // An older event keeps its own kadr when edited.
    if (event?.type === type && event.team && !list.includes(event.team)) list = [...list, event.team];
    return list;
  };
  const types = EVENT_TYPES.filter((t) => {
    if (t.group) return canGawala;
    if (t.id === 'preparation_meeting' && !canPrep) return false;
    return teamsFor(t.id).length > 0;
  });
  const firstType = types[0]?.id || 'other';
  const locked = Boolean(event?.attendanceTaken ?? event?.attendanceSummary?.taken); // type and team are fixed once attendance is taken

  const [form, setForm] = useState({
    title: event?.title || '',
    type: event?.type || firstType,
    team: event
      ? event.team || ''
      : EVENT_TYPES.find((t) => t.id === firstType)?.group
        ? ''
        : defaultTeam && defaultTeam !== 'group' && teamsFor(firstType).includes(defaultTeam)
          ? defaultTeam
          : teamsFor(firstType)[0],
    startDate: toLocalInput(event?.startDate),
    endDate: toLocalInput(event?.endDate),
    location: event?.location || '',
    description: event?.description || '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  // Events cannot start in the past. When editing, an unchanged past date is still allowed.
  const nowInput = toLocalInput(new Date());
  const keptPastDate = event && form.startDate === toLocalInput(event.startDate);
  const startMin = keptPastDate ? undefined : nowInput;
  const typeInfo = EVENT_TYPES.find((t) => t.id === form.type);
  const teams = teamsFor(form.type);
  // "Others" can belong to the whole group too, for group-wide leaders.
  const allowWholeGroup = allTeams && form.type === 'other';

  const pickType = (id) =>
    setForm((f) => {
      const next = EVENT_TYPES.find((t) => t.id === id);
      const allowed = teamsFor(id);
      let team = f.team;
      if (next.group) team = '';
      else if (!allowed.includes(team) && !(id === 'other' && allTeams && team === '')) team = allowed[0];
      return { ...f, type: id, team };
    });

  const submit = async (e) => {
    e.preventDefault();
    if (!keptPastDate && form.startDate && new Date(form.startDate) < new Date(Date.now() - 60000)) {
      setError(tr('The event cannot start in the past'));
      return;
    }
    setBusy(true);
    setError('');
    const body = {
      ...form,
      team: typeInfo.group ? null : form.team || null,
      startDate: form.startDate ? new Date(form.startDate).toISOString() : '',
      endDate: form.endDate ? new Date(form.endDate).toISOString() : null,
    };
    try {
      const data = event ? await api.put(`/events/${event._id}`, body) : await api.post('/events', body);
      onSaved(data.event);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={event ? tr('Edit event') : tr('New event')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {tr('Cancel')}
          </button>
          <button type="submit" form="event-form" className="btn btn-primary" disabled={busy}>
            {busy ? tr('Saving…') : event ? tr('Save changes') : tr('Create event')}
          </button>
        </>
      }
    >
      <form id="event-form" className="form" onSubmit={submit}>
        <Field label={tr('Title')}>
          <input value={form.title} onChange={set('title')} placeholder={tr('e.g. Weekly meeting')} required maxLength={120} />
        </Field>

        <div className="field">
          <span className="field-label">{tr('Type')}</span>
          <div className="type-picker">
            {types.map((t) => (
              <button
                type="button"
                key={t.id}
                className={`type-option ${form.type === t.id ? 'active' : ''}`}
                onClick={() => pickType(t.id)}
                disabled={locked && form.type !== t.id}
              >
                <strong>
                  {t.label}
                  {/* Make clear that a Gawala Session is for everyone, unlike a Team Session */}
                  {t.id === 'gawala_session' && <span className="type-note">{tr('All people')}</span>}
                </strong>
              </button>
            ))}
          </div>
        </div>

        {typeInfo.group ? null : (
          <div className="field">
            <span className="field-label">{tr('Kadr')}</span>
            <div className="team-picker">
              {allowWholeGroup && (
                <button
                  type="button"
                  className={`team-option ${form.team === '' ? 'active' : ''}`}
                  style={{ '--team': '#23277d', '--team-soft': '#e7e8f8' }}
                  onClick={() => setForm((f) => ({ ...f, team: '' }))}
                  disabled={locked}
                >
                  <span className="team-dot group-dot" />
                  <span className="team-option-name" lang="ar">
                    المجموعة كلها
                  </span>
                </button>
              )}
              {teams.map((id) => {
                const t = TEAMS.find((x) => x.id === id);
                return (
                  <button
                    type="button"
                    key={id}
                    className={`team-option ${form.team === id ? 'active' : ''}`}
                    style={{ '--team': t.color, '--team-soft': t.soft }}
                    onClick={() => setForm((f) => ({ ...f, team: id }))}
                    disabled={teams.length === 1 || (locked && form.team !== id)}
                  >
                    <span className="team-dot" />
                    <span className="team-option-name" lang="ar">
                      {t.arabic}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {locked && <p className="field-hint">{tr("Attendance was already taken, so the type and kadr can't change.")}</p>}

        <div className="form-row">
          <Field label={tr('Starts')}>
            <input
              type="datetime-local"
              value={form.startDate}
              onChange={set('startDate')}
              min={startMin}
              required
            />
          </Field>
          <Field label={tr('Ends (optional)')}>
            <input type="datetime-local" value={form.endDate} onChange={set('endDate')} min={form.startDate || undefined} />
          </Field>
        </div>

        <Field label={tr('Location (optional)')}>
          <input value={form.location} onChange={set('location')} placeholder={tr('e.g. Church yard')} maxLength={120} />
        </Field>
        <Field label={tr('Details (optional)')}>
          <textarea value={form.description} onChange={set('description')} rows={3} maxLength={2000} placeholder={tr('What is this event about?')} />
        </Field>
        {error && <ErrorBox message={error} />}
      </form>
    </Modal>
  );
}
