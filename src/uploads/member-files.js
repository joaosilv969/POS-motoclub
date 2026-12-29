const fs = require("fs");
const path = require("path");
const multer = require("multer");

const allowedImageTypes = new Map([
  ["image/jpeg", [".jpg", ".jpeg"]],
  ["image/png", [".png"]],
  ["image/webp", [".webp"]],
]);

const allowedAttachmentExtensions = new Set([
  ".pdf",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".odt",
  ".ods",
  ".txt",
  ".zip",
]);

const MAX_MEMBER_IMAGES = 10;

// Fixed club documents, sent with every welcome email.
const CLUB_DOCUMENTS = [
  { kind: "estatutos", label: "Estatutos" },
  { kind: "regulamento", label: "Regulamento interno" },
];
const CLUB_DOCUMENT_EXTENSIONS = [".pdf", ".doc", ".docx", ".odt"];

function uniqueFileName(originalName) {
  const extension = path.extname(originalName).toLowerCase();
  return `${Date.now()}-${Math.round(Math.random() * 1e9)}${extension}`;
}

function multerMessage(error) {
  if (error && error.code === "LIMIT_FILE_SIZE") {
    return "Ficheiro demasiado grande.";
  }
  if (error && (error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE")) {
    return "Demasiados ficheiros selecionados.";
  }
  return (error && error.message) || "Erro ao carregar ficheiro.";
}

function createMemberFileUploads({ uploadDir, attachmentsDir, pool, flash }) {
  fs.mkdirSync(attachmentsDir, { recursive: true });

  const memberImageUpload = multer({
    storage: multer.diskStorage({
      destination: uploadDir,
      filename: (req, file, cb) => cb(null, uniqueFileName(file.originalname)),
    }),
    limits: { fileSize: 5 * 1024 * 1024, files: MAX_MEMBER_IMAGES },
    fileFilter: (req, file, cb) => {
      const extension = path.extname(file.originalname).toLowerCase();
      const allowedExtensions = allowedImageTypes.get(file.mimetype);
      if (!allowedExtensions || !allowedExtensions.includes(extension)) {
        return cb(new Error("As imagens devem ser jpg, jpeg, png ou webp."));
      }
      return cb(null, true);
    },
  });

  const attachmentUpload = multer({
    storage: multer.diskStorage({
      destination: attachmentsDir,
      filename: (req, file, cb) => cb(null, uniqueFileName(file.originalname)),
    }),
    limits: { fileSize: 10 * 1024 * 1024, files: 5 },
    fileFilter: (req, file, cb) => {
      const extension = path.extname(file.originalname).toLowerCase();
      if (!allowedAttachmentExtensions.has(extension)) {
        return cb(new Error("Tipo de ficheiro não permitido para anexo."));
      }
      return cb(null, true);
    },
  });

  function wrap(middleware, fallbackPath) {
    return (req, res, next) => {
      middleware(req, res, (error) => {
        if (error) {
          flash(req, "error", multerMessage(error));
          return res.redirect(req.get("Referrer") || fallbackPath);
        }
        return next();
      });
    };
  }

  // "photo" comes from two inputs (camera / file picker), so up to 2 files; the last one wins.
  const uploadMemberImages = wrap(
    memberImageUpload.fields([
      { name: "photo", maxCount: 2 },
      { name: "images", maxCount: MAX_MEMBER_IMAGES },
    ]),
    "/members",
  );
  const uploadClubDocument = wrap(attachmentUpload.single("document"), "/settings/email");
  const uploadEmailAttachments = wrap(attachmentUpload.array("attachments", 5), "/settings/email");

  function deleteFile(dir, fileName) {
    if (!fileName) {
      return;
    }
    fs.unlink(path.join(dir, path.basename(fileName)), () => {});
  }

  function uploadedFiles(req, field) {
    const files = req.files || {};
    if (Array.isArray(files)) {
      return field ? [] : files;
    }
    if (field) {
      return files[field] || [];
    }
    return Object.values(files).flat();
  }

  function discardUploadedFiles(req) {
    for (const file of uploadedFiles(req)) {
      fs.unlink(file.path, () => {});
    }
  }

  // Stores the new photo (if any) and removes the previous file. Returns the stored file name.
  async function saveMemberPhoto(memberId, req, { remove = false } = {}) {
    const candidates = uploadedFiles(req, "photo");
    const newPhoto = candidates[candidates.length - 1] || null;
    for (const extra of candidates.slice(0, -1)) {
      fs.unlink(extra.path, () => {});
    }

    if (!newPhoto && !remove) {
      return;
    }

    const [[current]] = await pool.execute("SELECT photo_file FROM members WHERE id = ?", [memberId]);
    await pool.execute("UPDATE members SET photo_file = ? WHERE id = ?", [newPhoto ? newPhoto.filename : null, memberId]);
    if (current && current.photo_file) {
      deleteFile(uploadDir, current.photo_file);
    }
  }

  async function saveMemberImages(memberId, files) {
    for (const file of files || []) {
      await pool.execute(
        `INSERT INTO member_images (member_id, file_name, original_name, mime_type, file_size)
         VALUES (?, ?, ?, ?, ?)`,
        [memberId, file.filename, file.originalname, file.mimetype, file.size],
      );
    }
  }

  async function removeMemberImages(memberId, imageIds) {
    const ids = (imageIds || []).map((id) => Number.parseInt(id, 10)).filter((id) => Number.isInteger(id) && id > 0);
    if (ids.length === 0) {
      return;
    }
    const placeholders = ids.map(() => "?").join(", ");
    const [images] = await pool.execute(
      `SELECT id, file_name FROM member_images WHERE member_id = ? AND id IN (${placeholders})`,
      [memberId, ...ids],
    );
    for (const image of images) {
      deleteFile(uploadDir, image.file_name);
    }
    if (images.length > 0) {
      await pool.execute(`DELETE FROM member_images WHERE member_id = ? AND id IN (${placeholders})`, [memberId, ...ids]);
    }
  }

  async function saveEmailAttachments(files) {
    for (const file of files || []) {
      await pool.execute(
        `INSERT INTO email_attachments (file_name, original_name, mime_type, file_size)
         VALUES (?, ?, ?, ?)`,
        [file.filename, file.originalname, file.mimetype, file.size],
      );
    }
  }

  // Stores the document, replacing the previous one of the same kind. Returns false if the file type is not accepted.
  async function saveClubDocument(document, file) {
    const extension = path.extname(file.originalname).toLowerCase();
    if (!CLUB_DOCUMENT_EXTENSIONS.includes(extension)) {
      deleteFile(attachmentsDir, file.filename);
      return false;
    }
    const [[previous]] = await pool.execute("SELECT file_name FROM email_attachments WHERE kind = ?", [document.kind]);
    await pool.execute(
      `INSERT INTO email_attachments (kind, file_name, original_name, mime_type, file_size) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE file_name = VALUES(file_name), original_name = VALUES(original_name),
         mime_type = VALUES(mime_type), file_size = VALUES(file_size), created_at = NOW()`,
      [document.kind, file.filename, `${document.label}${extension}`, file.mimetype, file.size],
    );
    if (previous) {
      deleteFile(attachmentsDir, previous.file_name);
    }
    return true;
  }

  async function removeEmailAttachment(attachmentId) {
    const [[attachment]] = await pool.execute("SELECT id, file_name FROM email_attachments WHERE id = ?", [attachmentId]);
    if (!attachment) {
      return false;
    }
    deleteFile(attachmentsDir, attachment.file_name);
    await pool.execute("DELETE FROM email_attachments WHERE id = ?", [attachment.id]);
    return true;
  }

  return {
    MAX_MEMBER_IMAGES,
    discardUploadedFiles,
    saveMemberPhoto,
    uploadedFiles,
    removeEmailAttachment,
    removeMemberImages,
    saveClubDocument,
    saveEmailAttachments,
    saveMemberImages,
    uploadClubDocument,
    uploadEmailAttachments,
    uploadMemberImages,
  };
}

module.exports = {
  CLUB_DOCUMENTS,
  createMemberFileUploads,
};
