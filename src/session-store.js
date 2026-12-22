"use strict";

const { Store } = require("express-session");

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Session store backed by the same SQLite database as the rest of the app.
 * Replaces connect-sqlite3 (which needed a second native SQLite build).
 */
class SqliteSessionStore extends Store {
  constructor(db) {
    super();
    this.db = db;
    this.stmtGet = db.prepare("SELECT sess FROM sessions WHERE sid = ? AND expire > ?");
    this.stmtSet = db.prepare(
      "INSERT INTO sessions(sid, sess, expire) VALUES(?, ?, ?) " +
        "ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expire = excluded.expire"
    );
    this.stmtTouch = db.prepare("UPDATE sessions SET expire = ? WHERE sid = ?");
    this.stmtDestroy = db.prepare("DELETE FROM sessions WHERE sid = ?");
    this.stmtPrune = db.prepare("DELETE FROM sessions WHERE expire <= ?");
    this.prune();
    this.pruneTimer = setInterval(() => this.prune(), 60 * 60 * 1000);
    this.pruneTimer.unref();
  }

  expiryOf(sess) {
    const expires = sess && sess.cookie && sess.cookie.expires;
    const t = expires ? new Date(expires).getTime() : NaN;
    return Number.isFinite(t) ? t : Date.now() + WEEK_MS;
  }

  prune() {
    this.stmtPrune.run(Date.now());
  }

  get(sid, cb) {
    try {
      const row = this.stmtGet.get(sid, Date.now());
      cb(null, row ? JSON.parse(row.sess) : null);
    } catch (err) {
      cb(err);
    }
  }

  set(sid, sess, cb) {
    try {
      this.stmtSet.run(sid, JSON.stringify(sess), this.expiryOf(sess));
      if (cb) cb(null);
    } catch (err) {
      if (cb) cb(err);
    }
  }

  touch(sid, sess, cb) {
    try {
      this.stmtTouch.run(this.expiryOf(sess), sid);
      if (cb) cb(null);
    } catch (err) {
      if (cb) cb(err);
    }
  }

  destroy(sid, cb) {
    try {
      this.stmtDestroy.run(sid);
      if (cb) cb(null);
    } catch (err) {
      if (cb) cb(err);
    }
  }

  close() {
    clearInterval(this.pruneTimer);
  }
}

module.exports = { SqliteSessionStore };
