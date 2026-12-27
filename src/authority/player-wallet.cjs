"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const { ProbeError } = require("./event-store.cjs");

const INITIAL_CHIPS = 1000;
const DEFAULT_WALLET_FILE = path.resolve(__dirname, "../../.tokengame-private/players.sqlite");
const characters = new Intl.Segmenter("zh", { granularity: "grapheme" });

function publicText(value, max, allowEmpty = false) {
  if (typeof value !== "string") throw new ProbeError("player_identity_invalid", 400);
  const text = value.trim().normalize("NFC");
  if ((!allowEmpty && !text) || text.length > 256 || [...characters.segment(text)].length > max
    || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(text)) throw new ProbeError("player_identity_invalid", 400);
  return text;
}

function keyHash(key) {
  if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) throw new ProbeError("player_key_required", 403);
  return crypto.createHash("sha256").update(key).digest("hex");
}

class PlayerWallet {
  constructor(file = ":memory:") {
    this.file = file;
    this.connection = null;
  }

  get db() {
    if (this.connection) return this.connection;
    if (this.file !== ":memory:") fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(this.file);
    try {
      // Only one live authority owns these temporary tables. A second process must
      // never reclaim the first process's stacks. SQLite releases the lock on exit.
      db.exec(`PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
        BEGIN EXCLUSIVE;
        CREATE TABLE IF NOT EXISTS players (
          id TEXT PRIMARY KEY, secret_hash TEXT NOT NULL UNIQUE, nickname TEXT NOT NULL, avatar TEXT NOT NULL DEFAULT '',
          balance INTEGER NOT NULL CHECK(balance >= 0), played INTEGER NOT NULL DEFAULT 0, won INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS seats (
          seat TEXT PRIMARY KEY, player TEXT NOT NULL UNIQUE REFERENCES players(id), room TEXT NOT NULL,
          stack INTEGER NOT NULL CHECK(stack >= 0), hand INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS game_stats (
          player TEXT NOT NULL REFERENCES players(id), game TEXT NOT NULL, played INTEGER NOT NULL, won INTEGER NOT NULL,
          PRIMARY KEY(player,game));
        CREATE TABLE IF NOT EXISTS partners (
          player TEXT NOT NULL REFERENCES players(id), seat TEXT NOT NULL, host TEXT NOT NULL, model TEXT NOT NULL,
          PRIMARY KEY(player,seat,host,model));
        CREATE TABLE IF NOT EXISTS wallet_relief_offers (
          player TEXT PRIMARY KEY REFERENCES players(id), offer TEXT NOT NULL, balance INTEGER NOT NULL, target INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS wallet_buy_ins (
          player TEXT NOT NULL REFERENCES players(id), digest TEXT NOT NULL, PRIMARY KEY(player,digest)) WITHOUT ROWID;
        UPDATE players SET balance=balance+(SELECT stack FROM seats WHERE player=players.id)
          WHERE id IN (SELECT player FROM seats);
        DELETE FROM seats;
        COMMIT;`);
      this.connection = db;
      return db;
    } catch (error) {
      db.close();
      if (error.errcode === 5 || error.errcode === 6) throw new ProbeError("wallet_store_busy", 409);
      throw error;
    }
  }

  transaction(operation) {
    const db = this.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation(db);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  identity(key, create = false) {
    const hash = keyHash(key);
    const find = this.db.prepare("SELECT id,nickname,avatar FROM players WHERE secret_hash=?");
    let player = find.get(hash);
    if (!player && create) {
      const id = "TG-" + crypto.randomUUID();
      this.db.prepare("INSERT INTO players(id,secret_hash,nickname,balance) VALUES(?,?,?,?)")
        .run(id, hash, "牌友" + id.slice(3, 7), INITIAL_CHIPS);
      player = find.get(hash);
    }
    if (!player) throw new ProbeError("player_key_required", 403);
    return player;
  }

  profile(action, data, buyIn) {
    const player = this.identity(data.profile_key, action === "read");
    if (action === "relief") {
      if (Object.keys(data).some(key => key !== "profile_key" && key !== "offer_id")) {
        throw new ProbeError("invalid_field", 400);
      }
      this.claimRelief(player.id, data.offer_id, buyIn);
    } else if (action === "save") {
      const nickname = publicText(data.nickname, 10);
      const avatar = publicText(data.avatar, 4, true);
      this.db.prepare("UPDATE players SET nickname=?, avatar=? WHERE id=?").run(nickname, avatar, player.id);
    } else if (action === "partner") {
      const host = data.host;
      const model = publicText(data.model, 100);
      if (typeof host !== "string" || !/^[a-z][a-z0-9_-]{0,47}$/.test(host) || host === "unknown"
        || model === "unknown") throw new ProbeError("player_partner_invalid", 400);
      const own = this.db.prepare("SELECT seat FROM seats WHERE player=? AND seat=?").get(player.id, data.seat_id);
      if (!own) throw new ProbeError("player_seat_required", 409);
      this.db.prepare("INSERT OR IGNORE INTO partners VALUES(?,?,?,?)").run(player.id, own.seat, host, model);
    } else if (action !== "read") throw new ProbeError("unknown_route", 404);
    const record = this.db.prepare("SELECT id,nickname,avatar,balance,played,won FROM players WHERE id=?").get(player.id);
    const seat = this.db.prepare("SELECT stack FROM seats WHERE player=?").get(player.id);
    const partners = this.db.prepare(`SELECT host,model,COUNT(*) AS seats FROM partners WHERE player=?
      GROUP BY host,model ORDER BY seats DESC,host,model`).all(player.id);
    const game_stats = Object.fromEntries(this.db.prepare("SELECT game,played,won FROM game_stats WHERE player=?").all(player.id)
      .map(row => [row.game, { played: row.played, won: row.won }]));
    game_stats.holdem = { played: record.played, won: record.won };
    const relief = !seat && record.balance < buyIn ? this.reliefOffer(record, buyIn) : null;
    return { ...record, game_stats, table_chips: seat?.stack ?? null, buy_in: buyIn, partners, relief };
  }

  // 全部标签页共用同一次机会。只在私有档案里返回编号，读取档案不会发筹码。
  reliefOffer({ id, balance }, buyIn) {
    const saved = this.db.prepare("SELECT offer FROM wallet_relief_offers WHERE player=? AND balance=? AND target=?")
      .get(id, balance, buyIn);
    const offer = saved?.offer ?? crypto.randomUUID();
    if (!saved) this.db.prepare("INSERT OR REPLACE INTO wallet_relief_offers VALUES(?,?,?,?)").run(id, offer, balance, buyIn);
    return { offer_id: offer, amount: buyIn - balance };
  }

  claimRelief(player, offer, buyIn) {
    if (typeof offer !== "string" || !Number.isSafeInteger(buyIn) || buyIn <= 0) {
      throw new ProbeError("wallet_relief_unavailable", 409);
    }
    this.transaction(db => {
      // 同时核对资格、离桌和原余额。绝不接受客户端指定的数额或替未结算的席位补发。
      const grant = db.prepare(`UPDATE players SET balance=? WHERE id=? AND balance<?
        AND NOT EXISTS (SELECT 1 FROM seats WHERE player=players.id)
        AND EXISTS (SELECT 1 FROM wallet_relief_offers AS o WHERE o.player=players.id
          AND o.offer=? AND o.target=? AND o.balance=players.balance)`).run(buyIn, player, buyIn, offer, buyIn);
      if (!grant.changes) throw new ProbeError("wallet_relief_unavailable", 409);
      db.prepare("DELETE FROM wallet_relief_offers WHERE player=?").run(player);
    });
  }

  debit(db, player, amount) {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new ProbeError("invalid_field", 400, { field: "amount" });
    const paid = db.prepare("UPDATE players SET balance=balance-? WHERE id=? AND balance>=?").run(amount, player, amount);
    if (!paid.changes) throw new ProbeError("wallet_insufficient", 409);
  }

  buyIn(player, room, seat, amount, entryDigest) {
    this.transaction(db => {
      if (db.prepare("SELECT seat FROM seats WHERE player=?").get(player)) throw new ProbeError("player_binding_not_released", 409);
      // 原回执只在有效会话中可取。清理会话或重启后仍须拒绝迟到的旧买入，
      // 因此仅在扣款同一事务中保存不可换取座位的摘要，失败的尝试不占用凭据。
      if (entryDigest !== undefined) {
        if (typeof entryDigest !== "string" || !/^[a-f0-9]{64}$/.test(entryDigest)) throw new ProbeError("invalid_field", 400);
        const recorded = db.prepare("INSERT INTO wallet_buy_ins(player,digest) VALUES(?,?) ON CONFLICT DO NOTHING")
          .run(player, entryDigest);
        if (!recorded.changes) throw new ProbeError("entry_key_expired", 409);
      }
      this.debit(db, player, amount);
      db.prepare("INSERT INTO seats(seat,player,room,stack) VALUES(?,?,?,?)").run(seat, player, room, amount);
      db.prepare("DELETE FROM wallet_relief_offers WHERE player=?").run(player);
    });
  }

  refill(seat, amount) {
    this.transaction(db => {
      const entry = db.prepare("SELECT player,stack FROM seats WHERE seat=?").get(seat);
      if (!entry || entry.stack !== 0) throw new ProbeError("test_chip_refill_not_available", 409);
      this.debit(db, entry.player, amount);
      db.prepare("UPDATE seats SET stack=? WHERE seat=?").run(amount, seat);
    });
  }

  settle(hand, entries, gameId = "holdem") {
    if (!Number.isSafeInteger(hand) || hand < 1 || !Array.isArray(entries) || entries.length === 0) {
      throw new ProbeError("settlement_invalid", 409);
    }
    this.transaction(db => {
      let replayed = 0;
      const seen = new Set();
      const room = entries[0]?.seat?.room_id;
      let delta = 0n;
      for (const row of entries) {
        const { seat, stack, won } = row ?? {};
        if (!room || seat?.room_id !== room || typeof seat.seat_id !== "string" || seen.has(seat.seat_id) ||
            !Number.isSafeInteger(stack) || stack < 0 || typeof won !== "boolean") {
          throw new ProbeError("settlement_invalid", 409);
        }
        seen.add(seat.seat_id);
        const entry = db.prepare("SELECT hand,player,room,stack FROM seats WHERE seat=?").get(seat.seat_id);
        if (!entry) throw new ProbeError("player_seat_required", 409);
        if (entry.player !== seat.player_id || entry.room !== room) {
          throw new ProbeError("settlement_invalid", 409);
        }
        if (entry.hand >= hand) {
          if (entry.hand !== hand || entry.stack !== stack) {
            throw new ProbeError("settlement_invalid", 409);
          }
          replayed++;
          continue;
        }
        if (entry.stack !== seat.stack) throw new ProbeError("settlement_invalid", 409);
        // 以事务读出的实际余额做第二次守恒检查。RoomStore 另行核对开局名单。
        delta += BigInt(stack) - BigInt(entry.stack);
        db.prepare("UPDATE seats SET hand=?,stack=? WHERE seat=?").run(hand, stack, seat.seat_id);
        if (gameId === "holdem") {
          db.prepare("UPDATE players SET played=played+1,won=won+? WHERE id=?").run(won ? 1 : 0, seat.player_id);
        } else {
          db.prepare(`INSERT INTO game_stats(player,game,played,won) VALUES(?,?,1,?)
            ON CONFLICT(player,game) DO UPDATE SET played=played+1,won=won+excluded.won`).run(seat.player_id, gameId, won ? 1 : 0);
        }
      }
      // 不能把一个席位的旧结算与其余席位的新结算拼成一手。
      if (delta !== 0n || (replayed && replayed !== entries.length)) throw new ProbeError("settlement_invalid", 409);
    });
  }

  // 同一手有多席同时离桌时，全部返还成功后才能释放任一席位。
  cashOutTogether(seats) {
    const room = seats[0]?.room_id;
    if (!room || seats.some(seat => seat?.room_id !== room)) throw new ProbeError("settlement_invalid", 409);
    return this.transaction(db => new Map(seats.map(seat => [
      seat.seat_id, this.cashOut(seat.seat_id, seat, db),
    ])));
  }

  cashOut(seat, expected, batch) {
    const transfer = db => {
      const entry = db.prepare("SELECT player,room,stack FROM seats WHERE seat=?").get(seat);
      if (expected && (!entry || expected.player_id !== entry.player || expected.room_id !== entry.room
          || expected.stack !== entry.stack)) throw new ProbeError("settlement_invalid", 409);
      if (!entry) return;
      db.prepare("UPDATE players SET balance=balance+? WHERE id=?").run(entry.stack, entry.player);
      db.prepare("DELETE FROM seats WHERE seat=?").run(seat);
      return entry.stack;
    };
    return batch ? transfer(batch) : this.transaction(transfer);
  }

  close() {
    this.connection?.close();
    this.connection = null;
  }
}

module.exports = { PlayerWallet, DEFAULT_WALLET_FILE, keyHash };
