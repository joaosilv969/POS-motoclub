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

  const uploadMemberImages = wrap(memberImageUpload.array("images", MAX_MEMBER_IMAGES), "/members");
  const uploadEmailAttachments = wrap(attachmentUpload.array("attachments", 5), "/settings/email");

  function deleteFile(dir, fileName) {
    if (!fileName) {
      return;
    }
    fs.unlink(path.join(dir, path.basename(fileName)), () => {});
  }

  function discardUploadedFiles(req) {
    for (const file of req.files || []) {
      fs.unlink(file.path, () => {});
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
    removeEmailAttachment,
    removeMemberImages,
    saveEmailAttachments,
    saveMemberImages,
    uploadEmailAttachments,
    uploadMemberImages,
  };
}

module.exports = {
  createMemberFileUploads,
};
