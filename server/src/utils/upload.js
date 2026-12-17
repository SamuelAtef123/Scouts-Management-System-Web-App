import multer from 'multer';
import { config } from '../config.js';
import { ALLOWED_MATERIAL_TYPES } from '../constants.js';
import { badRequest } from './httpError.js';
import { fixFileName } from './fileName.js';
import { detectFileType } from './fileType.js';

/* Uploads of task materials and Preparation Meeting notes files: PDF, Word, PowerPoint, text files and images. */

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    file.originalname = fixFileName(file.originalname); // keep Arabic names readable
    // Some phones send PowerPoint and Word files without a type: their real content is checked after upload.
    if (ALLOWED_MATERIAL_TYPES[file.mimetype] || !file.mimetype || file.mimetype === 'application/octet-stream') return cb(null, true);
    cb(badRequest('Only PDF, Word, PowerPoint, text files and images can be uploaded'));
  },
});

/** Trusts the file's real content, not the type the browser claims (also for meeting notes files). */
export function checkRealType(file) {
  const real = detectFileType(file.buffer);
  if (!real || !ALLOWED_MATERIAL_TYPES[real.mime]) throw badRequest('Only PDF, Word, PowerPoint, text files and images can be uploaded');
  file.mimetype = real.mime;
  file.extension = real.ext;
}

/** Text files are UTF-8 (checked on upload); saying so lets browsers show Arabic text correctly. */
export const withCharset = (mime) => (mime === 'text/plain' ? 'text/plain; charset=utf-8' : mime);
