"use strict";

const { CommandSurface } = require("./command-surface.cjs");
const { PlayerWallet } = require("./player-wallet.cjs");
const { ProbeError } = require("./event-store.cjs");
const { gameCatalog, gameDefinition, DEFAULT_GAME_ID } = require("../game/registry.cjs");

class RoomDirectory {
  constructor(options = {}) {
    this.wallet = options.playerWallet ?? new PlayerWallet(options.walletFile);
    this.options = { ...options, playerWallet: this.wallet };
    this.rooms = new Map();
    this.invites = new Map();
    this.seats = new Map();
    this.players = new Map();
    this.listeners = new Set();
    this.aiEvents = { sequence: 0, now: options.now ?? Date.now, onEvent: listener => {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    } };
    this.first = this.newSurface(DEFAULT_GAME_ID);
  }

  newSurface(gameId) {
    const surface = new CommandSurface({
      ...this.options, orchestrator: undefined, gameId,
      onForgetSeat: seatId => {
        if (this.seats.get(seatId) === surface) this.seats.delete(seatId);
      },
    });
    surface.orchestrator.rooms.onEvent(({ type, payload }) => {
      if (type === "SEAT_BOUND") {
        this.players.set(payload.player_id, surface);
        this.seats.set(payload.seat_id, surface);
      } else if (type === "SEAT_RELEASED" && this.players.get(payload.player_id) === surface) {
        this.players.delete(payload.player_id);
      }
    });
    surface.orchestrator.ai.onEvent(event => {
      const aggregate = { ...event, sequence: ++this.aiEvents.sequence };
      for (const listener of this.listeners) listener(aggregate);
    });
    return surface;
  }

  // Compatibility for in-process single-room tools. Traffic always uses dispatch.
  get orchestrator() { return (this.rooms.values().next().value ?? this.first).orchestrator; }
  games() { return gameCatalog(); }
  previewInvite(code) {
    const surface = this.invites.get(code);
    if (!surface) throw new ProbeError("invite_rejected", 403);
    return surface.previewInvite(code);
  }
  commandNames() { return this.first.commandNames(); }
  playerProfile(action, params) { return this.first.playerProfile(action, params); }

  retireEmpty() {
    for (const [id, surface] of this.rooms) {
      const room = surface.orchestrator.rooms;
      if (room.handActive || room.occupiedSeats().length) continue;
      this.rooms.delete(id);
      for (const key of room.invites.keys()) this.invites.delete(key);
      for (const key of room.seats.keys()) this.seats.delete(key);
      if (surface === this.first) this.first = this.newSurface(DEFAULT_GAME_ID);
    }
  }

  requireFreePlayer(surface, params) {
    // Wallet-backed identities have a transactional one-seat constraint as well.
    const player = surface.entryIdentity(params)?.id ?? params.player_id;
    if (!player) return;
    const other = this.players.get(player);
    if (other && other !== surface) {
      const rooms = other.orchestrator.rooms;
      rooms.releaseExpiredSeats();
      rooms.requireUnbound(player);
    }
  }

  dispatch(command, params = {}) {
    if (!params || typeof params !== "object" || Array.isArray(params)) throw new ProbeError("invalid_field", 400);
    if (command === "room.create") {
      const game = gameDefinition(params.game_id);
      this.retireEmpty();
      const surface = !this.first.orchestrator.rooms.room && game.id === DEFAULT_GAME_ID
        ? this.first : this.newSurface(game.id);
      this.requireFreePlayer(surface, params);
      const result = surface.dispatch(command, { ...params, table_rules_version: game.rules_version });
      this.rooms.set(result.room.room_id, surface);
      this.invites.set(result.invite_code, surface);
      return result;
    }
    if (command === "room.join") {
      const surface = this.invites.get(params.invite_code);
      if (!surface) throw new ProbeError("invite_rejected", 403);
      const room = surface.orchestrator.rooms;
      room.releaseExpiredSeats();
      if (!room.handActive && room.occupiedSeats().length === 0) {
        this.retireEmpty();
        throw new ProbeError("invite_rejected", 403);
      }
      if (params.room_id !== undefined && params.room_id !== surface.orchestrator.rooms.room.room_id) {
        throw new ProbeError("room_scope_mismatch", 409);
      }
      this.requireFreePlayer(surface, params);
      return surface.dispatch(command, params);
    }
    let selected;
    if (params.room_id !== undefined) {
      selected = this.rooms.get(params.room_id);
      if (!selected) throw new ProbeError("room_not_found", 404);
    }
    for (const seatId of [params.seat_id, params.viewer_seat_id]) {
      if (seatId === undefined) continue;
      const owner = this.seats.get(seatId);
      if (!owner) throw new ProbeError("seat_not_found", 404);
      if (selected && selected !== owner) throw new ProbeError("room_scope_mismatch", 409);
      selected = owner;
    }
    if (!selected && this.rooms.size > 1) throw new ProbeError("room_scope_required", 409);
    return (selected ?? this.rooms.values().next().value ?? this.first).dispatch(command, params);
  }
}

module.exports = { RoomDirectory };
