/**
 * Postgres v3 messages, as bytes.
 *
 * Encoding and framing only — no socket, no state, no auth. Everything here is
 * a pure function of its arguments, which is what makes the protocol testable
 * without a server: a length prefix that is wrong by one byte makes a real
 * connection hang rather than fail, and a hang is a bad way to find out.
 */

export interface Message {
  readonly type: string;
  readonly body: Buffer;
}

/** Splits whole messages off the front; the remainder is the start of the next one. */
export function frameMessages(buffer: Buffer): { messages: Message[]; rest: Buffer } {
  const messages: Message[] = [];
  let offset = 0;
  while (buffer.length - offset >= 5) {
    const length = buffer.readInt32BE(offset + 1);
    if (length < 4 || buffer.length - offset < length + 1) {
      break;
    }
    messages.push({
      type: String.fromCharCode(buffer[offset] ?? 0),
      body: buffer.subarray(offset + 5, offset + 1 + length),
    });
    offset += length + 1;
  }
  return { messages, rest: buffer.subarray(offset) };
}

export function startupMessage(user: string, database: string): Buffer {
  const fields = Buffer.from(
    `user\0${user}\0database\0${database}\0client_encoding\0UTF8\0\0`,
    "utf8",
  );
  const message = Buffer.alloc(8 + fields.length);
  message.writeInt32BE(message.length, 0);
  message.writeInt32BE(196608, 4); // protocol 3.0
  fields.copy(message, 8);
  return message;
}

/** A `Q` query or a `p` password, which share the "one string, NUL-terminated" shape. */
export function textMessage(type: string, text: string): Buffer {
  const payload = Buffer.from(`${text}\0`, "utf8");
  const message = Buffer.alloc(5 + payload.length);
  message.write(type, 0, "ascii");
  message.writeInt32BE(payload.length + 4, 1);
  payload.copy(message, 5);
  return message;
}

export function saslInitialMessage(mechanism: string, text: string): Buffer {
  const name = Buffer.from(`${mechanism}\0`, "utf8");
  const payload = Buffer.from(text, "utf8");
  const message = Buffer.alloc(5 + name.length + 4 + payload.length);
  message.write("p", 0, "ascii");
  message.writeInt32BE(message.length - 1, 1);
  name.copy(message, 5);
  message.writeInt32BE(payload.length, 5 + name.length);
  payload.copy(message, 9 + name.length);
  return message;
}

export function saslResponseMessage(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const message = Buffer.alloc(5 + payload.length);
  message.write("p", 0, "ascii");
  message.writeInt32BE(payload.length + 4, 1);
  payload.copy(message, 5);
  return message;
}

/** `S` `C` `M` … each NUL-terminated, the set ending with an empty field. */
export function errorText(body: Buffer): string {
  const fields = new Map<string, string>();
  let offset = 0;
  while (offset < body.length) {
    const code = String.fromCharCode(body[offset] ?? 0);
    if (code === "\0") {
      break;
    }
    const end = body.indexOf(0, offset + 1);
    fields.set(code, body.toString("utf8", offset + 1, end === -1 ? body.length : end));
    offset = (end === -1 ? body.length : end) + 1;
  }
  return `${fields.get("S") ?? "ERROR"} ${fields.get("C") ?? ""}: ${fields.get("M") ?? "no message"}`;
}

/** A DataRow's cells as text. `-1` is a NULL, which is not an empty string. */
export function dataRow(body: Buffer): (string | null)[] {
  const cells: (string | null)[] = [];
  const count = body.readInt16BE(0);
  let offset = 2;
  for (let i = 0; i < count; i += 1) {
    const length = body.readInt32BE(offset);
    offset += 4;
    if (length === -1) {
      cells.push(null);
    } else {
      cells.push(body.toString("utf8", offset, offset + length));
      offset += length;
    }
  }
  return cells;
}

/** Terminate — the polite goodbye that lets the server close its side first. */
export const TERMINATE = Buffer.from([0x58, 0, 0, 0, 4]);
