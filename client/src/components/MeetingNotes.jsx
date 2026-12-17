import { useRef, useState } from 'react';
import { ExternalLink, FileText, Image, NotebookPen, Paperclip, Pencil, X } from 'lucide-react';
import { api, openProtectedFile } from '../api.js';
import { useAuth } from '../auth.jsx';
import { t as tr } from '../i18n.jsx';
import { ACCEPTED_FILES } from '../constants.js';
import { fileSize } from '../format.js';
import { ConfirmDialog, ErrorBox, useToast } from './ui.jsx';

/**
 * A Preparation Meeting's notes: text and attached files from the person who created the meeting, for
 * everyone who sees it. Files are kept in their own Google Drive folder and opened through the app.
 */
export default function MeetingNotes({ event, onChange }) {
  const { user } = useAuth();
  const toast = useToast();
  const notes = event.notes || { text: '', files: [], canEdit: false };
  const fileInput = useRef(null);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(notes.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(null);
  const [removing, setRemoving] = useState(null);
  const base = `/events/${event._id}/notes`;

  const saveText = async () => {
    setBusy(true);
    setError('');
    try {
      const data = await api.put(base, { text });
      onChange(data.notes);
      setEditing(false);
      toast(tr('Notes saved'));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const attach = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const maxMb = user.maxUploadMb || 25;
    if (file.size > maxMb * 1024 * 1024) return toast(tr('Files must be smaller than {n} MB', { n: maxMb }), 'error');
    setProgress(0);
    try {
      const data = await api.upload(`${base}/files`, file, setProgress);
      onChange(data.notes);
      toast(tr('File attached'));
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setProgress(null);
    }
  };

  const open = (f) => openProtectedFile(`${base}/files/${f._id}`).catch((err) => toast(err.message, 'error'));

  if (!notes.canEdit && !notes.text && !notes.files.length) {
    return (
      <section className="card notes-card">
        <h2 className="card-title">
          <NotebookPen size={18} /> {tr('Meeting notes')}
        </h2>
        <p className="muted">{tr('No notes for this meeting yet.')}</p>
      </section>
    );
  }

  return (
    <section className="card notes-card">
      <div className="notes-head">
        <h2 className="card-title">
          <NotebookPen size={18} /> {tr('Meeting notes')}
        </h2>
        {notes.canEdit && !editing && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setText(notes.text);
              setEditing(true);
            }}
          >
            <Pencil size={15} /> {notes.text ? tr('Edit') : tr('Write notes')}
          </button>
        )}
      </div>

      {editing ? (
        <div className="form">
          <textarea dir="auto" rows={6} maxLength={5000} value={text} autoFocus onChange={(e) => setText(e.target.value)} placeholder={tr('What should everyone know or prepare for this meeting?')} />
          {error && <ErrorBox message={error} />}
          <div className="notes-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setEditing(false)} disabled={busy}>
              {tr('Cancel')}
            </button>
            <button type="button" className="btn btn-primary" onClick={saveText} disabled={busy}>
              {busy ? tr('Saving…') : tr('Save notes')}
            </button>
          </div>
        </div>
      ) : notes.text ? (
        <p className="notes-text" dir="auto">{notes.text}</p>
      ) : (
        <p className="muted">{notes.canEdit ? tr('Write notes and attach files for everyone in this meeting. Only you can change them.') : tr('No notes for this meeting yet.')}</p>
      )}

      {notes.files.length > 0 && (
        <div className="materials notes-files">
          {notes.files.map((f) => (
            <div key={f._id} className="material">
              <span className="material-icon">{f.mimeType.startsWith('image/') ? <Image size={18} /> : <FileText size={18} />}</span>
              <button type="button" className="material-name material-open" onClick={() => open(f)}>
                <span className="material-name-text">{f.fileName}</span>
                <ExternalLink size={13} />
              </button>
              <span className="material-size">{fileSize(f.size)}</span>
              {notes.canEdit && (
                <button className="icon-btn icon-btn-sm" aria-label={tr('Remove {name}', { name: f.fileName })} onClick={() => setRemoving(f)}>
                  <X size={15} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {notes.canEdit && (
        <>
          <input ref={fileInput} type="file" accept={ACCEPTED_FILES} hidden onChange={attach} />
          {progress === null ? (
            <button type="button" className="upload-btn" onClick={() => fileInput.current.click()}>
              <Paperclip size={18} />
              {tr('Attach a file')}
              <small>{tr('PDF, Word, PowerPoint, text or image')}</small>
            </button>
          ) : (
            <div className="upload-progress">
              <div className="bar">
                <div style={{ width: `${progress}%` }} />
              </div>
              <span>{progress < 100 ? tr('Uploading… {p}%', { p: progress }) : tr('Saving to Google Drive…')}</span>
            </div>
          )}
        </>
      )}

      {removing && (
        <ConfirmDialog
          title={tr('Remove this file?')}
          text={tr('"{name}" will be deleted from the notes and from Google Drive.', { name: removing.fileName })}
          confirmLabel={tr('Remove')}
          onConfirm={async () => {
            const data = await api.del(`${base}/files/${removing._id}`);
            onChange(data.notes);
            toast(tr('File removed'));
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </section>
  );
}
