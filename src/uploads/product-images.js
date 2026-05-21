const fs = require("fs");
const path = require("path");
const multer = require("multer");

const allowedImageTypes = new Map([
  ["image/jpeg", [".jpg", ".jpeg"]],
  ["image/png", [".png"]],
  ["image/webp", [".webp"]],
]);

function createProductImageUpload({ uploadDir, pool, flash }) {
  const storage = multer.diskStorage({
    destination: uploadDir,
    filename: (req, file, cb) => {
      const extension = path.extname(file.originalname).toLowerCase();
      const uniqueName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${extension}`;
      cb(null, uniqueName);
    },
  });

  const productUpload = multer({
    storage,
    limits: { fileSize: 3 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      const extension = path.extname(file.originalname).toLowerCase();
      const allowedExtensions = allowedImageTypes.get(file.mimetype);

      if (!allowedExtensions || !allowedExtensions.includes(extension)) {
        return cb(new Error("A imagem deve ser jpg, jpeg, png ou webp."));
      }

      return cb(null, true);
    },
  });

  function uploadProductImage(req, res, next) {
    productUpload.single("image")(req, res, (error) => {
      if (error) {
        flash(req, "error", error.message);
        return res.redirect(req.get("Referrer") || "/products");
      }

      return next();
    });
  }

  function deleteUpload(fileName) {
    if (!fileName) {
      return;
    }

    const safeName = path.basename(fileName);
    fs.unlink(path.join(uploadDir, safeName), () => {});
  }

  async function removeProductImages(productId) {
    const [images] = await pool.execute("SELECT file_name FROM product_images WHERE product_id = ?", [productId]);

    for (const image of images) {
      deleteUpload(image.file_name);
    }

    await pool.execute("DELETE FROM product_images WHERE product_id = ?", [productId]);
  }

  async function saveProductImage(productId, file) {
    await removeProductImages(productId);
    await pool.execute(
      `INSERT INTO product_images
        (product_id, file_name, original_name, mime_type, file_size, is_primary)
       VALUES (?, ?, ?, ?, ?, 1)`,
      [productId, file.filename, file.originalname, file.mimetype, file.size],
    );
  }

  return {
    deleteUpload,
    removeProductImages,
    saveProductImage,
    uploadProductImage,
  };
}

module.exports = {
  createProductImageUpload,
};
