"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const Busboy = require("busboy");

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  return err;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Identifies the real file type from its first bytes.
 * The browser-supplied Content-Type is never trusted.
 */
function sniffFileType(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: "image/jpeg", ext: ".jpg" };
  }
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIG)) {
    return { mime: "image/png", ext: ".png" };
  }
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    return { mime: "image/webp", ext: ".webp" };
  }
  if (buf.length >= 5 && buf.toString("ascii", 0, 5) === "%PDF-") {
    return { mime: "application/pdf", ext: ".pdf" };
  }
  return null;
}

/**
 * Accepts one multipart file in the field "receipt", validates its real type
 * and size, and stores it in uploadDir under a random name.
 */
function receiptUpload({ uploadDir, maxBytes }) {
  return function receiptUploadMiddleware(req, res, next) {
    let bb;
    try {
      bb = Busboy({ headers: req.headers, limits: { fileSize: maxBytes, files: 1, fields: 5 } });
    } catch (_err) {
      return next(httpError(400, "فرم ارسال فایل معتبر نیست."));
    }

    const chunks = [];
    let fileSeen = false;
    let truncated = false;
    let parseDone = false;
    let openStreams = 0;
    let finished = false;

    const finish = (err) => {
      if (finished) return;
      finished = true;
      if (err) {
        req.unpipe(bb);
        req.resume();
        return next(err);
      }
      if (!fileSeen) return next(httpError(400, "فایل رسید انتخاب نشده است."));
      if (truncated) return next(httpError(413, "حجم فایل بیش از ۵ مگابایت است."));
      const buf = Buffer.concat(chunks);
      const kind = sniffFileType(buf);
      if (!kind) return next(httpError(400, "فقط فایل JPG، PNG، WEBP یا PDF مجاز است."));
      const filename = crypto.randomBytes(18).toString("hex") + kind.ext;
      fs.writeFile(path.join(uploadDir, filename), buf, (writeErr) => {
        if (writeErr) return next(writeErr);
        req.file = { filename, size: buf.length, mimetype: kind.mime };
        next();
      });
    };

    const maybeDone = () => {
      if (parseDone && openStreams === 0) finish();
    };

    bb.on("file", (name, stream) => {
      if (name !== "receipt" || fileSeen) {
        stream.resume();
        return;
      }
      fileSeen = true;
      openStreams += 1;
      stream.on("data", (chunk) => chunks.push(chunk));
      stream.on("limit", () => {
        truncated = true;
      });
      stream.on("end", () => {
        openStreams -= 1;
        maybeDone();
      });
    });
    bb.on("error", () => finish(httpError(400, "فرم ارسال فایل معتبر نیست.")));
    bb.on("close", () => {
      parseDone = true;
      maybeDone();
    });

    req.pipe(bb);
  };
}

module.exports = { receiptUpload, sniffFileType, httpError };
