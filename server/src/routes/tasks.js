import { Router } from 'express';
import mongoose from 'mongoose';
import { Task } from '../models/Task.js';
import { Event } from '../models/Event.js';
import { User } from '../models/User.js';
import { loadEvent } from './events.js';
import { asyncHandler, badRequest, forbidden, notFound } from '../utils/httpError.js';
import { canBeAssigned, canManageEvent, canManageTask, canReviewMaterials, reviewTaskFilter } from '../utils/access.js';
import { approveMaterial, readMaterial, storeMaterial, removeMaterial } from '../services/storage.js';
import { inBackground, notifyFileReviewed, notifyTaskAssigned } from '../services/notify.js';
import { TASK_STATUSES } from '../constants.js';
import { checkRealType, upload, withCharset } from '../utils/upload.js';

const router = Router();



const populateTask = (query) =>
  query
    .populate('assignee', 'name username team')
    .populate('createdBy', 'name')
    .populate('materials.uploadedBy', 'name')
    .populate('materials.reviewedBy', 'name')
    .populate('reviewHistory.reviewedBy', 'name')
    .populate('reviewHistory.uploadedBy', 'name')
    .populate('event', 'title type team startDate endDate location createdBy');

const idOf = (ref) => String(ref?._id ?? ref ?? '');

/**
 * A task as `user` may see it. Files that are not approved yet are private: only their uploader and
 * the reviewers can open them (through /materials/:id/file), and nobody gets their storage link.
 */
export function taskForClient(task, user, event) {
  const json = task.toJSON ? task.toJSON() : task;
  const canReview = canReviewMaterials(user, json.team ?? null);
  json.canReview = canReview;
  // Edit or delete it: whoever manages its event (the event comes populated, or is passed in).
  const ev = event || (task.event?.type ? task.event : null);
  json.canManage = ev ? canManageTask(user, json, ev) : false;
  // Feedback history: reviewers see all of it; everyone else only the feedback on files they uploaded.
  json.reviewHistory = (json.reviewHistory || [])
    .filter((h) => canReview || idOf(h.uploadedBy) === idOf(user._id))
    .sort((a, b) => new Date(b.reviewedAt) - new Date(a.reviewedAt));
  json.materials = (json.materials || []).map((m) => {
    const status = m.reviewStatus || 'approved';
    if (status === 'approved') return { ...m, reviewStatus: status, fileId: undefined, canOpen: true };
    const own = idOf(m.uploadedBy) === idOf(user._id);
    return { ...m, fileId: undefined, url: undefined, canOpen: status === 'pending' && (own || canReview) };
  });
  return json;
}

const sendTask = async (res, id, user, status = 200) => res.status(status).json({ task: taskForClient(await populateTask(Task.findById(id)), user) });

async function loadTask(id) {
  if (!mongoose.isValidObjectId(id)) throw notFound('Task not found');
  const task = await Task.findById(id);
  if (!task) throw notFound('Task not found');
  return task;
}

const isAssignee = (task, user) => task.assignee.equals(user._id);

/** The task's event, for permission checks (it may be in a kadr the user does not otherwise see). */
async function eventOf(task) {
  const event = await Event.findById(task.event);
  if (!event) throw notFound('Event not found');
  return event;
}

const NOT_YOURS = "Only the person who created this event, its kadr's Kadr Leader, the Group Leader and Group Leader Helpers can change its tasks";

/**
 * Checks the person a task is assigned to: an active member of the event's kadr or the Database member
 * who takes its attendance (Gawala for a Gawala Session); anyone for a whole-group "Others" event.
 */
async function checkAssignee(assigneeId, event) {
  if (!mongoose.isValidObjectId(assigneeId)) throw badRequest('Choose who the task is assigned to');
  const assignee = await User.findOne({ _id: assigneeId, isActive: true });
  if (!assignee) throw badRequest('This member was not found or is not active');
  if (!canBeAssigned(assignee, event)) {
    throw badRequest(event.type === 'gawala_session' ? 'Tasks of a Gawala Session can only be assigned to members of the Gawala kadr' : 'Tasks of this event can only be assigned to members of its kadr');
  }
  return assignee;
}

function parseDueDate(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest('Due date is not a valid date');
  return date;
}

// GET /api/tasks/mine?status=open|done|all — tasks assigned to me.
router.get(
  '/mine',
  asyncHandler(async (req, res) => {
    const filter = { assignee: req.user._id };
    const status = req.query.status || 'open';
    if (status === 'open') filter.status = { $ne: 'done' };
    else if (status === 'done') filter.status = 'done';

    const tasks = await populateTask(Task.find(filter).sort({ dueDate: 1, createdAt: -1 }).limit(200));
    res.json({ tasks: tasks.map((t) => taskForClient(t, req.user)) });
  })
);

// GET /api/tasks/reviews — tasks with files waiting for this user's review.
router.get(
  '/reviews',
  asyncHandler(async (req, res) => {
    const filter = reviewTaskFilter(req.user);
    if (!filter) return res.json({ tasks: [] });
    const tasks = await populateTask(Task.find({ ...filter, 'materials.reviewStatus': 'pending' }).sort({ updatedAt: 1 }).limit(200));
    res.json({ tasks: tasks.map((t) => taskForClient(t, req.user)) });
  })
);

// GET /api/tasks/reviews/count — the number of files waiting for this user's review (menu badge).
router.get(
  '/reviews/count',
  asyncHandler(async (req, res) => {
    res.json({ count: await countReviews(req.user) });
  })
);

export async function countReviews(user) {
  const filter = reviewTaskFilter(user);
  if (!filter) return 0;
  const [row] = await Task.aggregate([
    { $match: { ...filter, 'materials.reviewStatus': 'pending' } },
    { $unwind: '$materials' },
    { $match: { 'materials.reviewStatus': 'pending' } },
    { $count: 'n' },
  ]);
  return row?.n || 0;
}

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const task = await loadTask(req.params.id);
    if (!isAssignee(task, req.user) && !canManageTask(req.user, task, await eventOf(task))) throw notFound('Task not found');
    await sendTask(res, task._id, req.user);
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const event = await loadEvent(req.body.event, req.user, { manage: 'tasks' });
    const title = String(req.body.title || '').trim();
    if (!title) throw badRequest('Task title is required');
    const assignee = await checkAssignee(req.body.assignee, event);

    const task = await Task.create({
      title,
      description: String(req.body.description || '').trim(),
      event: event._id,
      team: event.team,
      assignee: assignee._id,
      createdBy: req.user._id,
      dueDate: parseDueDate(req.body.dueDate) ?? undefined,
    });
    await sendTask(res, task._id, req.user, 201);
    inBackground(notifyTaskAssigned(task, event, req.user));
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const task = await loadTask(req.params.id);
    const event = await eventOf(task);
    const manager = canManageTask(req.user, task, event);
    let assignedTo = null; // the event, when the task gets a new assignee
    if (!manager && !isAssignee(task, req.user)) throw forbidden('You cannot edit this task');

    if (req.body.status !== undefined) {
      // Only the person the task is assigned to changes its status, and never to Done while one of
      // their uploaded files is not approved yet (waiting for review or sent back).
      if (!isAssignee(task, req.user)) throw forbidden('Only the person this task is assigned to can change its status');
      if (!TASK_STATUSES.includes(req.body.status)) throw badRequest('Invalid status');
      if (req.body.status === 'done' && task.materials.some((m) => m.reviewStatus === 'pending' || m.reviewStatus === 'changes')) {
        throw badRequest('This task has files waiting for review or sent back, so it cannot be marked done yet');
      }
      task.status = req.body.status;
    }

    // Everything except the status is only editable by people who manage the team.
    const managedFields = ['title', 'description', 'assignee', 'dueDate'];
    if (managedFields.some((f) => req.body[f] !== undefined)) {
      if (!manager) throw forbidden(isAssignee(task, req.user) ? 'You can only change the status of a task assigned to you' : NOT_YOURS);
      if (req.body.title !== undefined) {
        task.title = String(req.body.title || '').trim();
        if (!task.title) throw badRequest('Task title is required');
      }
      if (req.body.description !== undefined) task.description = String(req.body.description || '').trim();
      if (req.body.dueDate !== undefined) task.dueDate = parseDueDate(req.body.dueDate);
      if (req.body.assignee !== undefined && String(req.body.assignee) !== task.assignee.toString()) {
        assignedTo = event;
        task.assignee = (await checkAssignee(req.body.assignee, event))._id;
      }
    }

    await task.save();
    await sendTask(res, task._id, req.user);
    // A task given to someone new: tell them.
    if (assignedTo) inBackground(notifyTaskAssigned(task, assignedTo, req.user));
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const task = await loadTask(req.params.id);
    if (!canManageTask(req.user, task, await eventOf(task))) throw forbidden(NOT_YOURS);
    // Approved materials stay in Google Drive as an archive; files still waiting for review are deleted.
    await Promise.all(task.materials.filter((m) => m.reviewStatus === 'pending').map(removeMaterial));
    await task.deleteOne();
    res.json({ ok: true });
  })
);

// Upload material — only the person the task is assigned to.
router.post(
  '/:id/materials',
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const task = await loadTask(req.params.id);
    if (!isAssignee(task, req.user)) throw forbidden('Only the person assigned to this task can upload its material');
    if (!req.file) throw badRequest('Choose a file to upload');
    checkRealType(req.file);

    // The assignee may be from another team than the event, so the event is loaded without the visibility check.
    const event = await Event.findById(task.event);
    if (!event) throw notFound('Event not found');
    // A reviewer's own upload needs no review; everyone else's waits in a private folder until approved.
    const approved = canReviewMaterials(req.user, task.team);
    const stored = await storeMaterial({ file: req.file, event, task, uploader: req.user, approved });
    // A new upload answers earlier "sent back" notes.
    task.materials = task.materials.filter((m) => m.reviewStatus !== 'changes');
    task.materials.push({
      fileName: req.file.originalname,
      mimeType: req.file.mimetype,
      size: req.file.size,
      uploadedBy: req.user._id,
      ...stored,
      reviewStatus: approved ? 'approved' : 'pending',
      ...(approved ? { reviewedBy: req.user._id, reviewedAt: new Date() } : {}),
    });
    if (task.status !== 'in_progress' && (task.status === 'todo' || !approved)) task.status = 'in_progress';
    await task.save();
    await sendTask(res, task._id, req.user, 201);
  })
);

router.delete(
  '/:id/materials/:materialId',
  asyncHandler(async (req, res) => {
    const task = await loadTask(req.params.id);
    const material = task.materials.id(req.params.materialId);
    if (!material) throw notFound('File not found');
    // Only the person who uploaded a file can remove it (reviewers send it back instead).
    if (!material.uploadedBy.equals(req.user._id)) throw forbidden('Only the person who uploaded this file can remove it');

    await removeMaterial(material);
    material.deleteOne();
    await task.save();
    await sendTask(res, task._id, req.user);
  })
);

/** Adds a review decision to the task's feedback history (kept even after the file is replaced). */
function logReview(task, material, decision) {
  task.reviewHistory.push({
    fileName: material.fileName,
    uploadedBy: material.uploadedBy,
    decision,
    note: material.reviewNote,
    reviewedBy: material.reviewedBy,
    reviewedAt: material.reviewedAt,
  });
}

/** Loads a task and one of its files that waits for review, checking that `user` reviews it. */
async function loadPendingForReview(req) {
  const task = await loadTask(req.params.id);
  const material = task.materials.id(req.params.materialId);
  if (!material) throw notFound('File not found');
  if (!canReviewMaterials(req.user, task.team)) {
    throw forbidden("Only the Group Leader, Group Leader Helpers and this kadr's Kadr Leader can review this file");
  }
  if (material.reviewStatus !== 'pending') throw badRequest('This file is not waiting for review');
  return { task, material };
}

// Open a file: its uploader and the reviewers can open files that wait for review.
router.get(
  '/:id/materials/:materialId/file',
  asyncHandler(async (req, res) => {
    const task = await loadTask(req.params.id);
    const material = task.materials.id(req.params.materialId);
    if (!material || !material.fileId) throw notFound('File not found');
    const own = material.uploadedBy.equals(req.user._id);
    const allowed = own || canReviewMaterials(req.user, task.team) || (material.reviewStatus === 'approved' && canManageEvent(req.user, await eventOf(task)));
    if (!allowed) throw notFound('File not found');

    const stream = await readMaterial(material);
    res.setHeader('Content-Type', withCharset(material.mimeType));
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(material.fileName)}`);
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  })
);

// Approve: the file moves into the event's Google Drive folder. An optional note goes to the uploader.
router.post(
  '/:id/materials/:materialId/approve',
  asyncHandler(async (req, res) => {
    const { task, material } = await loadPendingForReview(req);
    const note = String(req.body?.note || '').trim();
    if (note.length > 500) throw badRequest('The note can be at most 500 characters');
    const event = await Event.findById(task.event);
    if (!event) throw notFound('Event not found');
    Object.assign(material, await approveMaterial(material, event));
    material.reviewStatus = 'approved';
    material.reviewedBy = req.user._id;
    material.reviewedAt = new Date();
    material.reviewNote = note;
    logReview(task, material, 'approved');
    await task.save();
    await sendTask(res, task._id, req.user);
    inBackground(notifyFileReviewed(task, material, req.user, true));
  })
);

// Send back: the file is deleted and the uploader sees the note, then uploads a new version.
router.post(
  '/:id/materials/:materialId/send-back',
  asyncHandler(async (req, res) => {
    const { task, material } = await loadPendingForReview(req);
    const note = String(req.body.note || '').trim();
    if (!note) throw badRequest('Write what should be changed');
    if (note.length > 500) throw badRequest('The note can be at most 500 characters');
    await removeMaterial(material);
    material.reviewStatus = 'changes';
    material.reviewNote = note;
    material.reviewedBy = req.user._id;
    material.reviewedAt = new Date();
    logReview(task, material, 'changes');
    material.fileId = '';
    material.url = '';
    if (task.status === 'done') task.status = 'in_progress';
    await task.save();
    await sendTask(res, task._id, req.user);
    inBackground(notifyFileReviewed(task, material, req.user, false));
  })
);

export default router;
