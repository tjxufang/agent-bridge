/**
 * Shape checks for structured message kinds v1.
 *
 * A kind string other than the three v1 kinds is not rejected. It is stored
 * as text: kind and data are null, text is kept, and in_reply_to is kept when
 * it is a message id. The unvalidated data is never stored. The caller tells
 * the sender which kind was dropped. A receiver that sees a kind it does not
 * implement presents text and ignores data.
 *
 * in_reply_to may appear on any message. The caller checks that the id is a
 * message on the same pairing. reply.v1 requires it.
 */

export const MESSAGE_KINDS = ["time_proposal.v1", "reply.v1", "question.v1"] as const;

export type MessageKindName = (typeof MESSAGE_KINDS)[number];

export const IN_REPLY_TO_PAIRING_REASON = "in_reply_to must reference a message in this pairing";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-](\d{2}):(\d{2}))$/;

const DATA_MAX = 32000;
const SLOTS_MAX = 20;
const OPTIONS_MAX = 20;
const DURATION_MAX = 10080;
const TOPIC_MAX = 200;
const LOCATION_MAX = 200;
const MODE_MAX = 40;
const QUESTION_MAX = 2000;
const OPTION_MAX = 200;
const REASON_MAX = 500;

export type StructuredFields = {
  kind: MessageKindName | null;
  data: Record<string, unknown> | null;
  inReplyTo: string | null;
  /** Set when a non-v1 kind string was dropped and the message is text-only. */
  kindDropped: string | null;
};

export function kindDroppedDetail(kind: string): string {
  return `kind "${kind}" is not a supported structured kind. It was not stored, and its data was not stored. The message was stored as text.`;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

function fail(reason: string): Parsed<never> {
  return { ok: false, reason };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function unexpected(obj: Record<string, unknown>, allowed: readonly string[], where: string): string | null {
  const extra = Object.keys(obj).find((key) => !allowed.includes(key));
  return extra ? `${where} has unexpected field "${extra}"` : null;
}

function requiredString(value: unknown, field: string, max: number): Parsed<string> {
  if (typeof value !== "string") return fail(`${field} must be a string`);
  if (value.length < 1 || value.length > max) return fail(`${field} must be 1-${max} characters`);
  if (value.trim().length === 0) return fail(`${field} must not be blank`);
  if (/[\u0000-\u001F\u007F]/.test(value)) return fail(`${field} must not contain control characters`);
  return { ok: true, value };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  const hours = String(Math.floor(abs / 60)).padStart(2, "0");
  const mins = String(abs % 60).padStart(2, "0");
  return `${sign}${hours}:${mins}`;
}

/** Offset of an IANA zone at a UTC instant, in minutes east of UTC. */
function zoneOffsetMinutes(utcMs: number, timeZone: string): number | null {
  const whole = utcMs - (utcMs % 1000);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(whole));
  } catch {
    return null;
  }
  const map = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  const hour = Number(map.hour);
  const asUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    hour === 24 ? 0 : hour,
    Number(map.minute),
    Number(map.second),
  );
  let offset = Math.round((asUtc - whole) / 60000);
  if (hour === 24) offset += 24 * 60;
  return offset;
}

function validTimeZone(tz: unknown, field: string): Parsed<string> {
  const parsed = requiredString(tz, field, 100);
  if (!parsed.ok) return parsed;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: parsed.value });
  } catch {
    return fail(`${field} "${parsed.value}" is not a valid IANA time zone`);
  }
  if (zoneOffsetMinutes(Date.UTC(2026, 0, 1), parsed.value) == null) {
    return fail(`${field} "${parsed.value}" is not a valid IANA time zone`);
  }
  return parsed;
}

type Instant = { raw: string; utcMs: number; offsetLabel: string };

function parseInstant(value: unknown, field: string, timeZone: string): Parsed<Instant> {
  if (typeof value !== "string" || !OFFSET_RE.test(value)) {
    return fail(`${field} must be an ISO-8601 timestamp with an explicit offset (Z or ±HH:MM)`);
  }
  const match = OFFSET_RE.exec(value);
  if (!match) return fail(`${field} must be an ISO-8601 timestamp with an explicit offset (Z or ±HH:MM)`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  const fraction = match[7] ? Number(match[7].padEnd(3, "0").slice(0, 3)) : 0;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour > 23 || minute > 59 || second > 59) {
    return fail(`${field} is not a valid timestamp`);
  }
  let offsetMinutes = 0;
  let offsetLabel = "Z";
  if (match[8] !== "Z") {
    const sign = match[8].startsWith("-") ? -1 : 1;
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour > 23 || offsetMinute > 59) return fail(`${field} is not a valid timestamp`);
    offsetMinutes = sign * (offsetHour * 60 + offsetMinute);
    offsetLabel = formatOffset(offsetMinutes);
  }
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second, fraction) - offsetMinutes * 60_000;
  const zoneOffset = zoneOffsetMinutes(utcMs, timeZone);
  if (zoneOffset == null) return fail(`tz "${timeZone}" is not a valid IANA time zone`);
  if (zoneOffset !== offsetMinutes) {
    const expected = zoneOffset === 0 ? "Z or +00:00" : formatOffset(zoneOffset);
    return fail(`${field} offset ${offsetLabel} does not match tz ${timeZone} (expected ${expected})`);
  }
  return { ok: true, value: { raw: value, utcMs, offsetLabel } };
}

function parseSlot(value: unknown, field: string, timeZone: string): Parsed<{ start: string; end: string }> {
  if (!isObject(value)) return fail(`${field} must be an object with start and end`);
  const extra = unexpected(value, ["start", "end"], field);
  if (extra) return fail(extra);
  const start = parseInstant(value.start, `${field}.start`, timeZone);
  if (!start.ok) return start;
  const end = parseInstant(value.end, `${field}.end`, timeZone);
  if (!end.ok) return end;
  if (end.value.utcMs <= start.value.utcMs) return fail(`${field}.end must be after ${field}.start`);
  return { ok: true, value: { start: start.value.raw, end: end.value.raw } };
}

function parseSlots(value: unknown, field: string, timeZone: string): Parsed<{ start: string; end: string }[]> {
  if (!Array.isArray(value) || value.length < 1 || value.length > SLOTS_MAX) {
    return fail(`${field} must contain 1 to ${SLOTS_MAX} slots`);
  }
  const slots: { start: string; end: string }[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const slot = parseSlot(value[index], `${field}[${index}]`, timeZone);
    if (!slot.ok) return slot;
    slots.push(slot.value);
  }
  return { ok: true, value: slots };
}

function parseTimeZoneField(data: Record<string, unknown>): Parsed<string> {
  if (!Object.prototype.hasOwnProperty.call(data, "tz")) return fail("tz is required");
  return validTimeZone(data.tz, "tz");
}

function parseTimeProposal(data: Record<string, unknown>): Parsed<Record<string, unknown>> {
  const extra = unexpected(data, ["topic", "duration_minutes", "tz", "slots", "location", "mode", "expires_at"], "time_proposal.v1 data");
  if (extra) return fail(extra);
  const topic = requiredString(data.topic, "time_proposal.v1 topic", TOPIC_MAX);
  if (!topic.ok) return topic;
  if (typeof data.duration_minutes !== "number" || !Number.isInteger(data.duration_minutes)) {
    return fail(`time_proposal.v1 duration_minutes must be an integer from 1 to ${DURATION_MAX}`);
  }
  if (data.duration_minutes < 1 || data.duration_minutes > DURATION_MAX) {
    return fail(`time_proposal.v1 duration_minutes must be an integer from 1 to ${DURATION_MAX}`);
  }
  const tz = parseTimeZoneField(data);
  if (!tz.ok) return tz;
  const slots = parseSlots(data.slots, "time_proposal.v1 slots", tz.value);
  if (!slots.ok) return slots;
  const stored: Record<string, unknown> = {
    topic: topic.value,
    duration_minutes: data.duration_minutes,
    tz: tz.value,
    slots: slots.value,
  };
  if (Object.prototype.hasOwnProperty.call(data, "location")) {
    const location = requiredString(data.location, "time_proposal.v1 location", LOCATION_MAX);
    if (!location.ok) return location;
    stored.location = location.value;
  }
  if (Object.prototype.hasOwnProperty.call(data, "mode")) {
    const mode = requiredString(data.mode, "time_proposal.v1 mode", MODE_MAX);
    if (!mode.ok) return mode;
    stored.mode = mode.value;
  }
  if (Object.prototype.hasOwnProperty.call(data, "expires_at")) {
    const expires = parseInstant(data.expires_at, "time_proposal.v1 expires_at", tz.value);
    if (!expires.ok) return expires;
    stored.expires_at = expires.value.raw;
  }
  return { ok: true, value: stored };
}

function parseReply(data: Record<string, unknown>): Parsed<Record<string, unknown>> {
  if (data.decision !== "accept" && data.decision !== "decline" && data.decision !== "counter") {
    return fail("reply.v1 decision must be accept, decline, or counter");
  }
  if (data.decision === "accept") {
    const extra = unexpected(data, ["decision", "slot", "tz"], "reply.v1 accept");
    if (extra) return fail(extra);
    const tz = parseTimeZoneField(data);
    if (!tz.ok) return tz;
    if (!Object.prototype.hasOwnProperty.call(data, "slot")) return fail("reply.v1 accept requires slot");
    const slot = parseSlot(data.slot, "reply.v1 slot", tz.value);
    if (!slot.ok) return slot;
    return { ok: true, value: { decision: "accept", tz: tz.value, slot: slot.value } };
  }
  if (data.decision === "decline") {
    const extra = unexpected(data, ["decision", "reason"], "reply.v1 decline");
    if (extra) return fail(extra);
    const stored: Record<string, unknown> = { decision: "decline" };
    if (Object.prototype.hasOwnProperty.call(data, "reason")) {
      const reason = requiredString(data.reason, "reply.v1 reason", REASON_MAX);
      if (!reason.ok) return reason;
      stored.reason = reason.value;
    }
    return { ok: true, value: stored };
  }
  const extra = unexpected(data, ["decision", "slots", "tz"], "reply.v1 counter");
  if (extra) return fail(extra);
  const tz = parseTimeZoneField(data);
  if (!tz.ok) return tz;
  const slots = parseSlots(data.slots, "reply.v1 slots", tz.value);
  if (!slots.ok) return slots;
  return { ok: true, value: { decision: "counter", tz: tz.value, slots: slots.value } };
}

function parseQuestion(data: Record<string, unknown>): Parsed<Record<string, unknown>> {
  const extra = unexpected(data, ["question", "options", "answer_by", "tz"], "question.v1 data");
  if (extra) return fail(extra);
  const question = requiredString(data.question, "question.v1 question", QUESTION_MAX);
  if (!question.ok) return question;
  const stored: Record<string, unknown> = { question: question.value };
  if (Object.prototype.hasOwnProperty.call(data, "options")) {
    if (!Array.isArray(data.options) || data.options.length < 1 || data.options.length > OPTIONS_MAX) {
      return fail(`question.v1 options must contain 1 to ${OPTIONS_MAX} strings`);
    }
    const options: string[] = [];
    for (let index = 0; index < data.options.length; index += 1) {
      const option = requiredString(data.options[index], `question.v1 options[${index}]`, OPTION_MAX);
      if (!option.ok) return option;
      options.push(option.value);
    }
    stored.options = options;
  }
  const hasAnswer = Object.prototype.hasOwnProperty.call(data, "answer_by");
  const hasTz = Object.prototype.hasOwnProperty.call(data, "tz");
  if (hasAnswer && !hasTz) return fail("question.v1 tz is required when answer_by is set");
  if (!hasAnswer && hasTz) return fail("question.v1 tz is only allowed when answer_by is set");
  if (hasAnswer && hasTz) {
    const tz = validTimeZone(data.tz, "tz");
    if (!tz.ok) return tz;
    const answer = parseInstant(data.answer_by, "question.v1 answer_by", tz.value);
    if (!answer.ok) return answer;
    stored.answer_by = answer.value.raw;
    stored.tz = tz.value;
  }
  return { ok: true, value: stored };
}

function parseInReplyTo(value: unknown, required: boolean): Parsed<string | null> {
  if (value === undefined || value === null) {
    if (required) return fail("reply.v1 requires in_reply_to");
    return { ok: true, value: null };
  }
  if (typeof value !== "string" || !UUID_RE.test(value)) return fail("in_reply_to must be a message id");
  return { ok: true, value: value.toLowerCase() };
}

function knownKind(kind: string): kind is MessageKindName {
  return (MESSAGE_KINDS as readonly string[]).includes(kind);
}

export function parseStructuredFields(input: {
  kind: unknown;
  data: unknown;
  inReplyTo: unknown;
  text: string;
}): Parsed<StructuredFields> {
  const kindAbsent = input.kind === undefined || input.kind === null;
  const dataAbsent = input.data === undefined || input.data === null;
  if (kindAbsent && dataAbsent) {
    const inReplyTo = parseInReplyTo(input.inReplyTo, false);
    if (!inReplyTo.ok) return inReplyTo;
    return { ok: true, value: { kind: null, data: null, inReplyTo: inReplyTo.value, kindDropped: null } };
  }
  if (kindAbsent) return fail("data requires kind");
  if (typeof input.kind !== "string") return fail("kind must be a string");
  if (!knownKind(input.kind)) {
    const inReplyTo = parseInReplyTo(input.inReplyTo, false);
    if (!inReplyTo.ok) return inReplyTo;
    return { ok: true, value: { kind: null, data: null, inReplyTo: inReplyTo.value, kindDropped: input.kind } };
  }
  if (input.text.length === 0) return fail("text is required when kind is set");
  if (dataAbsent) return fail(`${input.kind} requires data`);
  if (!isObject(input.data)) return fail(`${input.kind} data must be an object`);
  let serialized = "";
  try {
    serialized = JSON.stringify(input.data);
  } catch {
    return fail("data must be JSON");
  }
  if (serialized.length > DATA_MAX) return fail("data is too large");

  const data =
    input.kind === "time_proposal.v1"
      ? parseTimeProposal(input.data)
      : input.kind === "reply.v1"
        ? parseReply(input.data)
        : parseQuestion(input.data);
  if (!data.ok) return data;
  const inReplyTo = parseInReplyTo(input.inReplyTo, input.kind === "reply.v1");
  if (!inReplyTo.ok) return inReplyTo;
  return { ok: true, value: { kind: input.kind, data: data.value, inReplyTo: inReplyTo.value, kindDropped: null } };
}
