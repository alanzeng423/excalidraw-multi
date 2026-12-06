import { DurableObject } from "cloudflare:workers";

const BLOB_CHUNK_BYTES = 512 * 1024; // 512 KiB per SQLite row (well under 8 MiB limit)
const MAX_BLOB_BYTES = 25 * 1024 * 1024; // 25 MiB per encrypted asset
const MAX_AUTO_SNAPSHOTS_PER_BOARD = 20;
const WS_TICKET_TTL_MS = 30_000;

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function shouldIncomingElementWin(incoming, existing) {
  if (!existing) return true;
  const inVer = Number(incoming.version) || 0;
  const exVer = Number(existing.version) || 0;
  if (inVer !== exVer) return inVer > exVer;

  const inNonce = Number(incoming.versionNonce) || 0;
  const exNonce = Number(existing.version_nonce) || 0;
  if (inNonce !== exNonce) return inNonce < exNonce;

  const inUpd = Number(incoming.updatedAt) || 0;
  const exUpd = Number(existing.updated_at) || 0;
  if (inUpd !== exUpd) return inUpd > exUpd;

  const inDel = incoming.isDeleted ? 1 : 0;
  const exDel = existing.is_deleted ? 1 : 0;
  if (inDel !== exDel) return inDel > exDel;

  return false;
}

export class WorkspaceSync extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;

    // Auto-respond to lightweight keepalive pings without waking the DO from hibernation
    if (typeof WebSocketRequestResponsePair !== "undefined") {
      try {
        ctx.setWebSocketAutoResponse(
          new WebSocketRequestResponsePair("ping", "pong")
        );
      } catch {}
    }

    ctx.blockConcurrencyWhile(async () => {
      this.initSchema();
    });
  }

  initSchema() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS vault_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS entities (
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER NOT NULL DEFAULT 0,
        cipher TEXT,
        PRIMARY KEY (kind, id)
      );
      CREATE INDEX IF NOT EXISTS idx_entities_seq ON entities(seq);

      CREATE TABLE IF NOT EXISTS board_elements (
        board_id TEXT NOT NULL,
        element_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        version_nonce INTEGER NOT NULL,
        is_deleted INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0,
        seq INTEGER NOT NULL,
        cipher TEXT NOT NULL,
        PRIMARY KEY (board_id, element_id)
      );
      CREATE INDEX IF NOT EXISTS idx_elements_seq ON board_elements(seq);
      CREATE INDEX IF NOT EXISTS idx_elements_board ON board_elements(board_id);

      CREATE TABLE IF NOT EXISTS board_states (
        board_id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        cipher TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_states_seq ON board_states(seq);

      CREATE TABLE IF NOT EXISTS board_snapshots (
        id TEXT PRIMARY KEY,
        board_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        manual INTEGER NOT NULL DEFAULT 0,
        element_count INTEGER NOT NULL DEFAULT 0,
        cipher TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_snapshots_board ON board_snapshots(board_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_snapshots_seq ON board_snapshots(seq);

      CREATE TABLE IF NOT EXISTS blob_meta (
        hash TEXT PRIMARY KEY,
        size INTEGER NOT NULL,
        storage TEXT NOT NULL,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS blob_chunks (
        hash TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (hash, chunk_index)
      );

      CREATE TABLE IF NOT EXISTS ws_tickets (
        ticket TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);
  }

  getMeta(key) {
    const row = this.sql
      .exec("SELECT value FROM vault_meta WHERE key = ?", key)
      .toArray()[0];
    return row ? String(row.value) : null;
  }

  setMeta(key, value) {
    this.sql.exec(
      "INSERT INTO vault_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      String(value)
    );
  }

  getCurrentSeq() {
    return Number(this.getMeta("seq") || 0) || 0;
  }

  nextSeq() {
    const next = this.getCurrentSeq() + 1;
    this.setMeta("seq", next);
    return next;
  }

  /**
   * Verifies vault authHash inside the DO (TOFU-pins on first valid access if not yet set).
   */
  verifyAuthHash(authHash) {
    if (!authHash || typeof authHash !== "string" || authHash.length < 32) {
      return false;
    }
    const existing = this.getMeta("auth_hash");
    if (!existing) {
      this.setMeta("auth_hash", authHash);
      this.setMeta("created_at", String(Date.now()));
      return true;
    }
    return constantTimeEqual(existing, authHash);
  }

  async getStatus(authHash) {
    if (!this.verifyAuthHash(authHash)) {
      return { ok: false, status: 401, error: "Invalid Sync Key for this vault." };
    }
    const seq = this.getCurrentSeq();
    const entityCount = Number(
      this.sql.exec("SELECT COUNT(*) AS c FROM entities WHERE deleted_at = 0").toArray()[0]?.c || 0
    );
    const elementCount = Number(
      this.sql.exec("SELECT COUNT(*) AS c FROM board_elements WHERE is_deleted = 0").toArray()[0]?.c || 0
    );
    const blobRow = this.sql
      .exec("SELECT COUNT(*) AS c, COALESCE(SUM(size), 0) AS total FROM blob_meta")
      .toArray()[0];
    const snapshotCount = Number(
      this.sql.exec("SELECT COUNT(*) AS c FROM board_snapshots").toArray()[0]?.c || 0
    );
    const onlineClients = this.ctx.getWebSockets().length;

    return {
      ok: true,
      seq,
      entityCount,
      elementCount,
      blobCount: Number(blobRow?.c || 0),
      blobBytes: Number(blobRow?.total || 0),
      snapshotCount,
      onlineClients,
      r2Enabled: Boolean(this.env.SYNC_R2),
    };
  }

  async issueWsTicket(authHash, clientId = "") {
    if (!this.verifyAuthHash(authHash)) {
      return { ok: false, status: 401, error: "Invalid Sync Key for this vault." };
    }
    const now = Date.now();
    this.sql.exec("DELETE FROM ws_tickets WHERE expires_at < ?", now);

    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    let ticket = "";
    for (const b of bytes) ticket += b.toString(16).padStart(2, "0");

    const expiresAt = now + WS_TICKET_TTL_MS;
    const safeClientId = String(clientId || "").slice(0, 64);
    this.sql.exec(
      "INSERT INTO ws_tickets (ticket, client_id, expires_at) VALUES (?, ?, ?)",
      ticket,
      safeClientId,
      expiresAt
    );

    return { ok: true, ticket, expiresAt };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const ticket = (url.searchParams.get("ticket") || "").trim();
    if (!/^[a-f0-9]{32,64}$/i.test(ticket)) {
      return new Response("Missing or invalid WebSocket ticket", { status: 401 });
    }

    const now = Date.now();
    const row = this.sql
      .exec("SELECT ticket, client_id, expires_at FROM ws_tickets WHERE ticket = ?", ticket)
      .toArray()[0];
    this.sql.exec("DELETE FROM ws_tickets WHERE ticket = ? OR expires_at < ?", ticket, now);

    if (!row || Number(row.expires_at) < now) {
      return new Response("Expired or invalid WebSocket ticket", { status: 401 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      clientId: String(row.client_id || ""),
      connectedAt: now,
    });

    try {
      server.send(
        JSON.stringify({
          type: "ready",
          seq: this.getCurrentSeq(),
          ts: now,
        })
      );
    } catch {}

    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, message) {
    if (typeof message !== "string") return;
    if (message === "ping") {
      try {
        ws.send("pong");
      } catch {}
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (parsed?.type === "ping") {
      try {
        ws.send(JSON.stringify({ type: "pong", seq: this.getCurrentSeq(), ts: Date.now() }));
      } catch {}
    }
  }

  webSocketClose(ws) {
    try {
      ws.close(1000, "Closed");
    } catch {}
  }

  webSocketError(ws) {
    try {
      ws.close(1011, "Socket error");
    } catch {}
  }

  broadcastChange(seq, originClientId, touchedBoardIds) {
    const payload = JSON.stringify({
      type: "sync_notify",
      seq,
      originClientId: originClientId || "",
      boardIds: Array.from(touchedBoardIds),
      ts: Date.now(),
    });
    for (const ws of this.ctx.getWebSockets()) {
      let att = null;
      try {
        att = ws.deserializeAttachment();
      } catch {}
      if (originClientId && att?.clientId === originClientId) continue;
      try {
        ws.send(payload);
      } catch {}
    }
  }

  async push(authHash, body) {
    if (!this.verifyAuthHash(authHash)) {
      return { ok: false, status: 401, error: "Invalid Sync Key for this vault." };
    }

    const clientId = String(body?.clientId || "").slice(0, 64);
    const entities = Array.isArray(body?.entities) ? body.entities : [];
    const elementBatches = Array.isArray(body?.elementBatches) ? body.elementBatches : [];
    const appStates = Array.isArray(body?.appStates) ? body.appStates : [];
    const snapshots = Array.isArray(body?.snapshots) ? body.snapshots : [];
    const deletedSnapshotIds = Array.isArray(body?.deletedSnapshotIds)
      ? body.deletedSnapshotIds
      : [];

    let acceptedCount = 0;
    let conflictCount = 0;
    let prevSeq = 0;
    const touchedBoardIds = new Set();

    const finalSeq = this.ctx.storage.transactionSync(() => {
      prevSeq = this.getCurrentSeq();
      let mutated = false;

      // 1. Entities (board_meta, folder, library, settings)
      for (const item of entities) {
        if (!item || typeof item.kind !== "string" || typeof item.id !== "string") continue;
        const kind = item.kind.slice(0, 32);
        const id = item.id.slice(0, 128);
        const updatedAt = Number(item.updatedAt) || 0;
        const deletedAt = Number(item.deletedAt) || 0;
        const incomingTs = Math.max(updatedAt, deletedAt);
        const cipher = typeof item.cipher === "string" ? item.cipher : null;

        const existing = this.sql
          .exec("SELECT updated_at, deleted_at FROM entities WHERE kind = ? AND id = ?", kind, id)
          .toArray()[0];
        const existingTs = existing
          ? Math.max(Number(existing.updated_at) || 0, Number(existing.deleted_at) || 0)
          : 0;

        if (existing && incomingTs < existingTs) {
          conflictCount += 1;
          continue;
        }

        const seq = this.nextSeq();
        this.sql.exec(
          `INSERT INTO entities (kind, id, seq, updated_at, deleted_at, cipher)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(kind, id) DO UPDATE SET
             seq = excluded.seq,
             updated_at = excluded.updated_at,
             deleted_at = excluded.deleted_at,
             cipher = excluded.cipher`,
          kind,
          id,
          seq,
          updatedAt,
          deletedAt,
          cipher
        );

        // If a board was permanently deleted (tombstoned with no cipher), reclaim its scene & snapshots
        if (kind === "board_meta" && deletedAt > 0 && !cipher) {
          this.sql.exec("DELETE FROM board_elements WHERE board_id = ?", id);
          this.sql.exec("DELETE FROM board_states WHERE board_id = ?", id);
          this.sql.exec("DELETE FROM board_snapshots WHERE board_id = ?", id);
        }
        if (kind === "board_meta") touchedBoardIds.add(id);

        acceptedCount += 1;
        mutated = true;
      }

      // 2. Board elements (element-level conflict-free upsert)
      for (const batch of elementBatches) {
        if (!batch || typeof batch.boardId !== "string" || !Array.isArray(batch.elements)) continue;
        const boardId = batch.boardId.slice(0, 128);
        for (const el of batch.elements) {
          if (!el || typeof el.elementId !== "string" || typeof el.cipher !== "string") continue;
          const elementId = el.elementId.slice(0, 128);
          const existing = this.sql
            .exec(
              "SELECT version, version_nonce, is_deleted, updated_at FROM board_elements WHERE board_id = ? AND element_id = ?",
              boardId,
              elementId
            )
            .toArray()[0];

          if (!shouldIncomingElementWin(el, existing)) {
            conflictCount += 1;
            continue;
          }

          const seq = this.nextSeq();
          this.sql.exec(
            `INSERT INTO board_elements (board_id, element_id, version, version_nonce, is_deleted, updated_at, seq, cipher)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(board_id, element_id) DO UPDATE SET
               version = excluded.version,
               version_nonce = excluded.version_nonce,
               is_deleted = excluded.is_deleted,
               updated_at = excluded.updated_at,
               seq = excluded.seq,
               cipher = excluded.cipher`,
            boardId,
            elementId,
            Number(el.version) || 0,
            Number(el.versionNonce) || 0,
            el.isDeleted ? 1 : 0,
            Number(el.updatedAt) || 0,
            seq,
            el.cipher
          );
          touchedBoardIds.add(boardId);
          acceptedCount += 1;
          mutated = true;
        }
      }

      // 3. Board appStates
      for (const st of appStates) {
        if (!st || typeof st.boardId !== "string" || typeof st.cipher !== "string") continue;
        const boardId = st.boardId.slice(0, 128);
        const updatedAt = Number(st.updatedAt) || 0;
        const existing = this.sql
          .exec("SELECT updated_at FROM board_states WHERE board_id = ?", boardId)
          .toArray()[0];
        if (existing && updatedAt < Number(existing.updated_at || 0)) {
          conflictCount += 1;
          continue;
        }
        const seq = this.nextSeq();
        this.sql.exec(
          `INSERT INTO board_states (board_id, seq, updated_at, cipher)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(board_id) DO UPDATE SET
             seq = excluded.seq,
             updated_at = excluded.updated_at,
             cipher = excluded.cipher`,
          boardId,
          seq,
          updatedAt,
          st.cipher
        );
        touchedBoardIds.add(boardId);
        acceptedCount += 1;
        mutated = true;
      }

      // 4. Version history snapshots
      const snapshotBoardsToPrune = new Set();
      for (const snap of snapshots) {
        if (
          !snap ||
          typeof snap.id !== "string" ||
          typeof snap.boardId !== "string" ||
          typeof snap.cipher !== "string"
        ) {
          continue;
        }
        const id = snap.id.slice(0, 128);
        const boardId = snap.boardId.slice(0, 128);
        const seq = this.nextSeq();
        this.sql.exec(
          `INSERT INTO board_snapshots (id, board_id, seq, created_at, manual, element_count, cipher)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             seq = excluded.seq,
             created_at = excluded.created_at,
             manual = excluded.manual,
             element_count = excluded.element_count,
             cipher = excluded.cipher`,
          id,
          boardId,
          seq,
          Number(snap.createdAt) || Date.now(),
          snap.manual ? 1 : 0,
          Number(snap.elementCount) || 0,
          snap.cipher
        );
        snapshotBoardsToPrune.add(boardId);
        acceptedCount += 1;
        mutated = true;
      }

      for (const snapId of deletedSnapshotIds) {
        if (typeof snapId !== "string" || !snapId) continue;
        this.sql.exec("DELETE FROM board_snapshots WHERE id = ?", snapId.slice(0, 128));
        mutated = true;
      }

      // Keep bounded automatic snapshots per board on server
      for (const bid of snapshotBoardsToPrune) {
        const autoRows = this.sql
          .exec(
            "SELECT id FROM board_snapshots WHERE board_id = ? AND manual = 0 ORDER BY created_at DESC",
            bid
          )
          .toArray();
        if (autoRows.length > MAX_AUTO_SNAPSHOTS_PER_BOARD) {
          for (let i = MAX_AUTO_SNAPSHOTS_PER_BOARD; i < autoRows.length; i += 1) {
            this.sql.exec("DELETE FROM board_snapshots WHERE id = ?", autoRows[i].id);
          }
        }
      }

      return mutated ? this.getCurrentSeq() : -1;
    });

    const currentSeq = finalSeq > 0 ? finalSeq : this.getCurrentSeq();
    if (finalSeq > 0) {
      this.broadcastChange(currentSeq, clientId, touchedBoardIds);
    }

    return {
      ok: true,
      prevSeq,
      seq: currentSeq,
      acceptedCount,
      conflictCount,
    };
  }

  async pull(authHash, since = 0, limit = 1500) {
    if (!this.verifyAuthHash(authHash)) {
      return { ok: false, status: 401, error: "Invalid Sync Key for this vault." };
    }

    const cursor = Math.max(0, Number(since) || 0);
    const maxItems = Math.max(50, Math.min(3000, Number(limit) || 1500));
    const currentSeq = this.getCurrentSeq();

    // Fetch rows with seq > cursor across the 3 core tables, ordered by seq so pagination is exact.
    // We fetch up to maxItems + 1 from each table and take the lowest maxItems by seq.
    const entities = this.sql
      .exec(
        "SELECT kind, id, seq, updated_at, deleted_at, cipher FROM entities WHERE seq > ? ORDER BY seq ASC LIMIT ?",
        cursor,
        maxItems + 1
      )
      .toArray();

    const elements = this.sql
      .exec(
        "SELECT board_id, element_id, version, version_nonce, is_deleted, updated_at, seq, cipher FROM board_elements WHERE seq > ? ORDER BY seq ASC LIMIT ?",
        cursor,
        maxItems + 1
      )
      .toArray();

    const appStates = this.sql
      .exec(
        "SELECT board_id, seq, updated_at, cipher FROM board_states WHERE seq > ? ORDER BY seq ASC LIMIT ?",
        cursor,
        maxItems + 1
      )
      .toArray();

    const combined = [];
    for (const r of entities) combined.push({ type: "entity", seq: Number(r.seq), row: r });
    for (const r of elements) combined.push({ type: "element", seq: Number(r.seq), row: r });
    for (const r of appStates) combined.push({ type: "appState", seq: Number(r.seq), row: r });
    combined.sort((a, b) => a.seq - b.seq);

    const hasMore = combined.length > maxItems;
    const page = hasMore ? combined.slice(0, maxItems) : combined;
    const nextSince =
      page.length > 0 ? page[page.length - 1].seq : Math.max(cursor, currentSeq);

    const outEntities = [];
    const outElements = [];
    const outAppStates = [];

    for (const entry of page) {
      if (entry.type === "entity") {
        const r = entry.row;
        outEntities.push({
          kind: r.kind,
          id: r.id,
          seq: Number(r.seq),
          updatedAt: Number(r.updated_at),
          deletedAt: Number(r.deleted_at),
          cipher: r.cipher,
        });
      } else if (entry.type === "element") {
        const r = entry.row;
        outElements.push({
          boardId: r.board_id,
          elementId: r.element_id,
          version: Number(r.version),
          versionNonce: Number(r.version_nonce),
          isDeleted: Boolean(r.is_deleted),
          updatedAt: Number(r.updated_at),
          seq: Number(r.seq),
          cipher: r.cipher,
        });
      } else if (entry.type === "appState") {
        const r = entry.row;
        outAppStates.push({
          boardId: r.board_id,
          seq: Number(r.seq),
          updatedAt: Number(r.updated_at),
          cipher: r.cipher,
        });
      }
    }

    return {
      ok: true,
      seq: currentSeq,
      nextSince: hasMore ? nextSince : currentSeq,
      hasMore,
      entities: outEntities,
      elements: outElements,
      appStates: outAppStates,
    };
  }

  async listSnapshots(authHash, boardId) {
    if (!this.verifyAuthHash(authHash)) {
      return { ok: false, status: 401, error: "Invalid Sync Key for this vault." };
    }
    const rows = this.sql
      .exec(
        "SELECT id, board_id, seq, created_at, manual, element_count, cipher FROM board_snapshots WHERE board_id = ? ORDER BY created_at DESC LIMIT 60",
        String(boardId || "").slice(0, 128)
      )
      .toArray();

    return {
      ok: true,
      snapshots: rows.map((r) => ({
        id: r.id,
        boardId: r.board_id,
        seq: Number(r.seq),
        createdAt: Number(r.created_at),
        manual: Boolean(r.manual),
        elementCount: Number(r.element_count),
        cipher: r.cipher,
      })),
    };
  }

  async checkBlobs(authHash, hashes) {
    if (!this.verifyAuthHash(authHash)) {
      return { ok: false, status: 401, error: "Invalid Sync Key for this vault." };
    }
    const clean = Array.from(
      new Set(
        (Array.isArray(hashes) ? hashes : [])
          .filter((h) => typeof h === "string" && /^[a-f0-9]{32,128}$/i.test(h))
          .slice(0, 200)
      )
    );
    const existing = [];
    const missing = [];
    for (const h of clean) {
      const row = this.sql
        .exec("SELECT hash FROM blob_meta WHERE hash = ?", h)
        .toArray()[0];
      if (row) existing.push(h);
      else missing.push(h);
    }
    return { ok: true, existing, missing };
  }

  async putBlob(authHash, vaultId, hash, arrayBuf) {
    if (!this.verifyAuthHash(authHash)) {
      return { ok: false, status: 401, error: "Invalid Sync Key for this vault." };
    }
    if (!/^[a-f0-9]{32,128}$/i.test(hash)) {
      return { ok: false, status: 400, error: "Invalid blob hash." };
    }

    const bytes = new Uint8Array(arrayBuf);
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_BLOB_BYTES) {
      return {
        ok: false,
        status: 413,
        error: `Blob size must be between 1 B and ${Math.round(MAX_BLOB_BYTES / (1024 * 1024))} MiB.`,
      };
    }

    const exists = this.sql
      .exec("SELECT hash, storage FROM blob_meta WHERE hash = ?", hash)
      .toArray()[0];
    if (exists) {
      return { ok: true, deduplicated: true, storage: exists.storage };
    }

    const now = Date.now();
    if (this.env.SYNC_R2) {
      const r2Key = `vault/${vaultId}/blobs/${hash}`;
      await this.env.SYNC_R2.put(r2Key, bytes, {
        httpMetadata: { contentType: "application/octet-stream" },
      });
      this.sql.exec(
        "INSERT OR REPLACE INTO blob_meta (hash, size, storage, chunk_count, created_at) VALUES (?, ?, 'r2', 0, ?)",
        hash,
        bytes.byteLength,
        now
      );
      return { ok: true, deduplicated: false, storage: "r2", size: bytes.byteLength };
    }

    // Fallback: store chunked in DO SQLite (works with zero extra Cloudflare services)
    const chunkCount = Math.ceil(bytes.byteLength / BLOB_CHUNK_BYTES);
    this.ctx.storage.transactionSync(() => {
      for (let i = 0; i < chunkCount; i += 1) {
        const start = i * BLOB_CHUNK_BYTES;
        const end = Math.min(bytes.byteLength, start + BLOB_CHUNK_BYTES);
        const chunk = bytes.slice(start, end);
        this.sql.exec(
          "INSERT OR REPLACE INTO blob_chunks (hash, chunk_index, data) VALUES (?, ?, ?)",
          hash,
          i,
          chunk
        );
      }
      this.sql.exec(
        "INSERT OR REPLACE INTO blob_meta (hash, size, storage, chunk_count, created_at) VALUES (?, ?, 'sqlite', ?, ?)",
        hash,
        bytes.byteLength,
        chunkCount,
        now
      );
    });

    return { ok: true, deduplicated: false, storage: "sqlite", size: bytes.byteLength };
  }

  async getBlob(authHash, vaultId, hash) {
    if (!this.verifyAuthHash(authHash)) {
      return { ok: false, status: 401, error: "Invalid Sync Key for this vault." };
    }
    if (!/^[a-f0-9]{32,128}$/i.test(hash)) {
      return { ok: false, status: 400, error: "Invalid blob hash." };
    }

    const meta = this.sql
      .exec("SELECT size, storage, chunk_count FROM blob_meta WHERE hash = ?", hash)
      .toArray()[0];
    if (!meta) {
      return { ok: false, status: 404, error: "Blob not found." };
    }

    if (meta.storage === "r2") {
      if (!this.env.SYNC_R2) {
        return {
          ok: false,
          status: 503,
          error: "R2 binding (SYNC_R2) is missing for an R2-stored blob.",
        };
      }
      const obj = await this.env.SYNC_R2.get(`vault/${vaultId}/blobs/${hash}`);
      if (!obj) {
        return { ok: false, status: 404, error: "Blob object missing in R2." };
      }
      const data = await obj.arrayBuffer();
      return { ok: true, data };
    }

    const chunks = this.sql
      .exec(
        "SELECT data FROM blob_chunks WHERE hash = ? ORDER BY chunk_index ASC",
        hash
      )
      .toArray();
    if (chunks.length === 0) {
      return { ok: false, status: 404, error: "Blob chunks missing." };
    }

    let totalLen = 0;
    const views = chunks.map((c) => {
      const u8 = c.data instanceof Uint8Array ? c.data : new Uint8Array(c.data);
      totalLen += u8.byteLength;
      return u8;
    });
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const v of views) {
      merged.set(v, offset);
      offset += v.byteLength;
    }

    return { ok: true, data: merged.buffer };
  }
}
