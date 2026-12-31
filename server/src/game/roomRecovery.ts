import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { Redis } from "ioredis";
import { EMPTY_ROOM_TTL, InMemoryGameStore } from "./store.js";
import type { Room } from "./types.js";

// Change this namespace when stored room data becomes incompatible.
const PREFIX = "tier-list:room:v1:";
const REFRESH_MS = 60_000;
const STARTUP_MS = 2_000;

interface Snapshot {
  room: Room;
  expiresAt: number;
  pausedAt?: number;
}

// Redis Cloud's free plan may lack TLS. Keep player tokens and unrevealed
// answers inside an authenticated envelope bound to this specific room key.
function encode(key: Buffer, name: string, snapshot: Snapshot) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(name));
  const data = deflateRawSync(JSON.stringify(snapshot), { level: 1 });
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
}

function decode(key: Buffer, name: string, value: Buffer): Snapshot {
  const cipher = createDecipheriv("aes-256-gcm", key, value.subarray(0, 12));
  cipher.setAAD(Buffer.from(name));
  cipher.setAuthTag(value.subarray(12, 28));
  const data = Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]);
  const snapshot: Snapshot = JSON.parse(inflateRawSync(data, { maxOutputLength: 8 * 1024 * 1024 }).toString());
  if (PREFIX + snapshot.room.code !== name || !Number.isFinite(snapshot.expiresAt)) {
    throw new Error("Invalid room snapshot");
  }
  return snapshot;
}

function resumeTimers({ room, pausedAt }: Snapshot) {
  const round = room.round;
  if (!round || !pausedAt) return;
  const downtime = Math.max(0, Date.now() - pausedAt);
  if (room.phase === "authoring" && round.authoringDeadline !== null) {
    round.authoringDeadline += downtime;
  }
  if (room.phase === "peerAnswering") {
    for (const id of Object.keys(round.answerDeadlines)) round.answerDeadlines[id] += downtime;
    if (room.answerKey) round.guessPauseMs = (round.guessPauseMs ?? 0) + downtime;
  }
}

async function bounded(work: Promise<unknown>) {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([work, new Promise<void>(resolve => { timer = setTimeout(resolve, STARTUP_MS); })]);
  } finally {
    clearTimeout(timer);
  }
}

export class RoomRecovery {
  private readonly key: Buffer;
  private refresh?: NodeJS.Timeout;
  private stopped = false;
  private restored = false;
  private unavailable = false;
  private readonly pending = new Set<Room>();

  constructor(private store: InMemoryGameStore, private redis: Redis, secret: string) {
    this.key = scryptSync(secret, PREFIX, 32);
  }

  private warn = () => {
    if (!this.unavailable) console.warn("Room backups unavailable. Gameplay continues in memory.");
    this.unavailable = true;
  };

  private async write(room: Room, pausedAt?: number) {
    if (this.redis.status !== "ready") return;
    try {
      const now = Date.now();
      const expiresAt = room.expiresAt ?? now + EMPTY_ROOM_TTL;
      if (expiresAt <= now) return;
      const name = PREFIX + room.code;
      const value = encode(this.key, name, { room, expiresAt, pausedAt });
      await this.redis.set(name, value, "PX", expiresAt - now);
      if (this.unavailable) console.info("Room backups resumed.");
      this.unavailable = false;
    } catch {
      this.warn();
    }
  }

  // Collapse nested mutations (e.g. a host ending a round) into one write.
  // Commands use one ordered connection with offline queuing disabled.
  private schedule = (room: Room) => {
    if (this.pending.has(room) || this.redis.status !== "ready") return;
    this.pending.add(room);
    queueMicrotask(() => {
      this.pending.delete(room);
      if (!this.stopped) void this.write(room);
    });
  };

  private async restore() {
    let cursor = "0";
    let count = 0;
    do {
      const [next, names] = await this.redis.scan(cursor, "MATCH", PREFIX + "*", "COUNT", 50);
      cursor = next;
      await Promise.all(names.map(async name => {
        const data = await this.redis.getBuffer(name);
        if (!data || this.stopped) return;
        try {
          const snapshot = decode(this.key, name, data);
          resumeTimers(snapshot);
          if (this.store.restoreRoom(snapshot.room, snapshot.expiresAt)) count++;
        } catch {
          console.warn("Skipped an unreadable room backup.");
        }
      }));
    } while (cursor !== "0" && !this.stopped);
    this.restored = true;
    console.info(`Redis room recovery ready. Restored ${count} rooms.`);
  }

  private async sync() {
    if (this.stopped || this.redis.status !== "ready") return;
    try {
      // Existing rooms always win, even if Redis was down during startup.
      if (!this.restored) await this.restore();
    } catch {
      this.warn();
    }
    if (!this.stopped) {
      for (const room of this.store.rooms()) this.schedule(room);
    }
  }

  async start() {
    this.store.onRoomChange = this.schedule;
    this.redis.on("error", this.warn);
    this.redis.on("close", () => { if (!this.stopped) this.warn(); });
    const initial = new Promise<void>(resolve => {
      this.redis.on("ready", () => void this.sync().then(resolve, this.warn));
    });
    this.refresh = setInterval(() => {
      if (!this.restored) {
        void this.sync().catch(this.warn);
        return;
      }
      for (const room of this.store.rooms()) {
        if (!room.expiresAt) this.schedule(room);
      }
    }, REFRESH_MS);
    this.refresh.unref();
    void this.redis.connect().catch(this.warn);
    await bounded(initial);
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.refresh);
    this.store.onRoomChange = undefined;
    const now = Date.now();
    await bounded(Promise.all(Array.from(this.store.rooms(), room =>
      this.write(room, room.expiresAt ? undefined : now)
    )));
    this.redis.disconnect();
  }
}

export async function startRoomRecovery(store: InMemoryGameStore, url: string | undefined, secret: string) {
  if (!url) return;
  try {
    const address = new URL(url);
    if (!secret || !["redis:", "rediss:"].includes(address.protocol) || !address.hostname) {
      throw new Error("Invalid room backup configuration");
    }
    const redis = new Redis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      maxRetriesPerRequest: 0,
      connectTimeout: 1500,
      commandTimeout: 1500,
      socketTimeout: 10_000,
      retryStrategy: attempts => Math.min(30_000, 1000 * attempts)
    });
    const recovery = new RoomRecovery(store, redis, secret);
    await recovery.start();
    return recovery;
  } catch {
    console.warn("Invalid Redis configuration. Gameplay continues in memory.");
    return;
  }
}
