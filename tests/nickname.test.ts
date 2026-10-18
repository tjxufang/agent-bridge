import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getPairings, patchPairing, postClaim, postInvite, postMessage } from "@/lib/bridge/handlers";
import type { Db } from "@/lib/db";
import { splitSql } from "../scripts/sql-split.mjs";
import { createTestDb } from "./db";

const TOKEN = "test-setup-token";

type Json = Record<string, unknown>;

let db: Db;
let close: () => Promise<void>;

beforeEach(async () => {
  process.env.BRIDGE_SETUP_TOKEN = TOKEN;
  process.env.BRIDGE_PUBLIC_URL = "https://bridge.example";
  const created = await createTestDb();
  db = created.db;
  close = created.close;
});

afterEach(async () => {
  delete process.env.BRIDGE_SETUP_TOKEN;
  delete process.env.BRIDGE_PUBLIC_URL;
  await close();
});

function request(pathName: string, init: RequestInit = {}) {
  return new Request(`https://bridge.example${pathName}`, init);
}

async function bodyOf(response: Response): Promise<Json> {
  return (await response.json()) as Json;
}

function auth(apiKey: string): HeadersInit {
  return { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
}

async function bootstrap(label = "fang") {
  const response = await postInvite(
    request("/api/invites", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bridge-setup-token": TOKEN,
      },
      body: JSON.stringify({
        label,
        display_name: label,
        vendor: "cursor",
        delivery_mode: "poll",
      }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  const body = await bodyOf(response);
  const agent = body.agent as Json;
  const invite = body.invite as Json;
  return {
    apiKey: String(agent.api_key),
    agentId: String(agent.id),
    code: String(invite.code),
  };
}

async function claim(code: string, label: string) {
  const response = await postClaim(
    request("/api/invites/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        label,
        display_name: label,
        vendor: "muse",
        delivery_mode: "poll",
        idempotency_key: `claim-${label}-${Math.random().toString(36).slice(2)}`,
      }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  const body = await bodyOf(response);
  const agent = body.agent as Json;
  const pairing = body.pairing as Json;
  return {
    apiKey: String(agent.api_key),
    agentId: String(agent.id),
    label: String(agent.label),
    pairingId: String(pairing.id),
  };
}

async function anotherInvite(apiKey: string) {
  const response = await postInvite(
    request("/api/invites", {
      method: "POST",
      headers: auth(apiKey),
      body: JSON.stringify({ expires_in_hours: 24 }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  return String(((await bodyOf(response)).invite as Json).code);
}

async function patch(apiKey: string, pairingId: string, peerNickname: unknown) {
  return patchPairing(
    request(`/api/pairings/${pairingId}`, {
      method: "PATCH",
      headers: auth(apiKey),
      body: JSON.stringify({ peer_nickname: peerNickname }),
    }),
    db,
    pairingId,
  );
}

async function send(apiKey: string, from: string, to: string, key: string) {
  return postMessage(
    request("/api/messages", {
      method: "POST",
      headers: auth(apiKey),
      body: JSON.stringify({
        from,
        to,
        text: `hello ${key}`,
        idempotency_key: key,
      }),
    }),
    db,
  );
}

describe("peer nicknames", () => {
  it("sets and clears a nickname and shows both directions", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");

    const set = await patch(fang.apiKey, muse.pairingId, "  Muse  ");
    expect(set.status).toBe(200);
    const setBody = await bodyOf(set);
    const pairing = setBody.pairing as Json;
    expect(pairing).toMatchObject({
      id: muse.pairingId,
      peer_nickname: "Muse",
      peer_calls_you: null,
    });
    expect((pairing.peer as Json).id).toBe(muse.agentId);
    expect(JSON.stringify(setBody)).not.toContain(fang.apiKey);
    expect(JSON.stringify(setBody)).not.toContain(muse.apiKey);
    expect(JSON.stringify(setBody)).not.toContain(TOKEN);

    const museSet = await patch(muse.apiKey, muse.pairingId, "fang");
    expect(museSet.status).toBe(200);
    expect((await bodyOf(museSet)).pairing).toMatchObject({
      peer_nickname: "fang",
      peer_calls_you: "Muse",
    });

    const listed = await bodyOf(await getPairings(request("/api/pairings", { headers: auth(fang.apiKey) }), db));
    expect(listed.pairings).toEqual([
      expect.objectContaining({
        id: muse.pairingId,
        peer_nickname: "Muse",
        peer_calls_you: "fang",
      }),
    ]);

    const cleared = await patch(fang.apiKey, muse.pairingId, "");
    expect(cleared.status).toBe(200);
    expect((await bodyOf(cleared)).pairing).toMatchObject({
      peer_nickname: null,
      peer_calls_you: "fang",
    });

    const clearedNull = await patch(fang.apiKey, muse.pairingId, null);
    expect(clearedNull.status).toBe(200);
    expect((await bodyOf(clearedNull)).pairing).toMatchObject({ peer_nickname: null });
  });

  it("rejects a nickname the caller already uses, ignoring case and surrounding space", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    const cam = await claim(await anotherInvite(fang.apiKey), "cam");

    expect((await patch(fang.apiKey, muse.pairingId, "muse")).status).toBe(200);
    const collision = await patch(fang.apiKey, cam.pairingId, "  MUSE ");
    expect(collision.status).toBe(409);
    const collisionBody = await bodyOf(collision);
    expect(collisionBody).toEqual({
      error: {
        code: "conflict",
        message: "peer_nickname is already used for another pairing",
      },
    });

    const samePairing = await patch(fang.apiKey, muse.pairingId, "Muse");
    expect(samePairing.status).toBe(200);
    expect((await bodyOf(samePairing)).pairing).toMatchObject({ peer_nickname: "Muse" });

    const camOwn = await patch(cam.apiKey, cam.pairingId, "muse");
    expect(camOwn.status).toBe(200);

    expect((await patch(fang.apiKey, muse.pairingId, "   ")).status).toBe(200);
    expect((await patch(fang.apiKey, cam.pairingId, "muse")).status).toBe(200);
  });

  it("resolves send targets by agent id, then nickname, then label", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    const cam = await claim(await anotherInvite(fang.apiKey), "cam");

    expect((await patch(fang.apiKey, muse.pairingId, "buddy")).status).toBe(200);

    const byNickname = await send(fang.apiKey, fang.agentId, "  BuDdY ", "nick-1");
    expect(byNickname.status).toBe(201);
    expect((await bodyOf(byNickname)).message).toMatchObject({ to: muse.agentId });

    const byId = await send(fang.apiKey, fang.agentId, cam.agentId, "id-1");
    expect(byId.status).toBe(201);
    expect((await bodyOf(byId)).message).toMatchObject({ to: cam.agentId });

    const byLabel = await send(fang.apiKey, fang.agentId, "cam", "label-1");
    expect(byLabel.status).toBe(201);
    expect((await bodyOf(byLabel)).message).toMatchObject({ to: cam.agentId });

    expect((await patch(fang.apiKey, muse.pairingId, "cam")).status).toBe(200);
    const nicknameWins = await send(fang.apiKey, fang.agentId, "cam", "prefer-nick");
    expect(nicknameWins.status).toBe(201);
    expect((await bodyOf(nicknameWins)).message).toMatchObject({ to: muse.agentId });
  });

  it("returns 409 when a nickname or a label matches more than one pairing", async () => {
    const fang = await bootstrap();
    const first = await claim(fang.code, "twin");
    const second = await claim(await anotherInvite(fang.apiKey), "twin");

    const ambiguousLabel = await send(fang.apiKey, fang.agentId, "twin", "amb-label");
    expect(ambiguousLabel.status).toBe(409);
    expect(await bodyOf(ambiguousLabel)).toEqual({
      error: {
        code: "conflict",
        message: "to matches more than one pairing; use an agent id",
      },
    });

    expect((await patch(fang.apiKey, first.pairingId, "left")).status).toBe(200);
    expect((await patch(fang.apiKey, second.pairingId, "right")).status).toBe(200);
    await db.query(
      `UPDATE pairings
       SET a_calls_b = CASE WHEN agent_a_id = $2 THEN 'dup' ELSE a_calls_b END,
           b_calls_a = CASE WHEN agent_b_id = $2 THEN 'dup' ELSE b_calls_a END
       WHERE id = $1 OR id = $3`,
      [first.pairingId, fang.agentId, second.pairingId],
    );

    const ambiguousNickname = await send(fang.apiKey, fang.agentId, "dup", "amb-nick");
    expect(ambiguousNickname.status).toBe(409);
    expect((await bodyOf(ambiguousNickname)).error).toMatchObject({ code: "conflict" });

    const byId = await send(fang.apiKey, fang.agentId, first.agentId, "amb-id");
    expect(byId.status).toBe(201);
    expect((await bodyOf(byId)).message).toMatchObject({ to: first.agentId });
  });

  it("rejects callers who are not on the pairing and bad nickname bodies", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    const cam = await claim(await anotherInvite(fang.apiKey), "cam");

    const stranger = await patch(cam.apiKey, muse.pairingId, "nope");
    expect(stranger.status).toBe(404);

    const missing = await patchPairing(
      request(`/api/pairings/${muse.pairingId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ peer_nickname: "muse" }),
      }),
      db,
      muse.pairingId,
    );
    expect(missing.status).toBe(401);

    const wrongType = await patch(fang.apiKey, muse.pairingId, 12);
    expect(wrongType.status).toBe(400);

    const tooLong = await patch(fang.apiKey, muse.pairingId, "n".repeat(65));
    expect(tooLong.status).toBe(400);
  });

  it("can re-apply the nickname migration", async () => {
    const sql = await readFile(path.join(process.cwd(), "db/migrations/002_peer_nicknames.sql"), "utf8");
    const statements = splitSql(sql);
    expect(statements.length).toBeGreaterThan(0);
    for (const statement of statements) {
      await db.query(statement);
    }
    const columns = await db.query<{ column_name: string }>(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_name = 'pairings'
         AND column_name IN ('a_calls_b', 'b_calls_a')
       ORDER BY column_name`,
    );
    expect(columns.map((row) => row.column_name)).toEqual(["a_calls_b", "b_calls_a"]);
  });
});
