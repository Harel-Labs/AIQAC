import { createConnection, type Socket } from "node:net";
import {
  dataRow,
  errorText,
  frameMessages,
  saslInitialMessage,
  saslResponseMessage,
  startupMessage,
  TERMINATE,
  textMessage,
  type Message,
} from "./protocol.ts";
import {
  checkServerFinal,
  md5Password,
  scramClientFinal,
  scramClientFirst,
  type ScramFirst,
} from "./scram.ts";

/**
 * Enough of the Postgres v3 wire protocol to say one sentence and hear the
 * answer.
 *
 * It exists so the marker hook can reach the database the suite is already
 * pointed at without adding a driver to the suite's dependency tree. Simple
 * query only: the hook sends `SELECT pg_logical_emit_message(...)` and reads
 * back an LSN. No prepared statements, no binary format, no notifications, no
 * pooling, no TLS — a target that needs TLS is a target this hook refuses, out
 * loud, rather than one it silently downgrades.
 */

export interface PostgresTarget {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly database: string;
}

export class WireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WireError";
  }
}

/** `postgres://user:pass@host:5432/db`. A `host=` socket path is not a host and is refused. */
export function parseConnectionUrl(url: string): PostgresTarget {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new WireError(`connection string is not a URL: ${JSON.stringify(url.slice(0, 40))}`);
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new WireError(`connection string is not postgres://: ${parsed.protocol}`);
  }
  if (parsed.hostname === "") {
    throw new WireError("connection string has no host — a unix socket path is not supported");
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (database === "") {
    throw new WireError("connection string names no database");
  }
  return {
    host: parsed.hostname,
    port: parsed.port === "" ? 5432 : Number(parsed.port),
    user: decodeURIComponent(parsed.username) || "postgres",
    password: decodeURIComponent(parsed.password),
    database,
  };
}

class Inbox {
  #ready: Message[] = [];
  #waiting: { resolve: (message: Message) => void; reject: (error: Error) => void }[] = [];
  #failure: Error | null = null;
  #rest: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): void {
    const framed = frameMessages(Buffer.concat([this.#rest, chunk]));
    this.#rest = framed.rest;
    for (const message of framed.messages) {
      const waiter = this.#waiting.shift();
      if (waiter === undefined) {
        this.#ready.push(message);
      } else {
        waiter.resolve(message);
      }
    }
  }

  fail(error: Error): void {
    this.#failure = error;
    for (const waiter of this.#waiting.splice(0)) {
      waiter.reject(error);
    }
  }

  next(): Promise<Message> {
    const ready = this.#ready.shift();
    if (ready !== undefined) {
      return Promise.resolve(ready);
    }
    if (this.#failure !== null) {
      return Promise.reject(this.#failure);
    }
    return new Promise((resolve, reject) => {
      this.#waiting.push({ resolve, reject });
    });
  }
}

export interface Connection {
  /** Rows of text cells. A statement that returns nothing returns no rows. */
  query(sql: string): Promise<(string | null)[][]>;
  end(): Promise<void>;
}

async function authenticate(
  inbox: Inbox,
  send: (data: Buffer) => void,
  target: PostgresTarget,
): Promise<void> {
  let scram: { first: ScramFirst; serverSignature?: string } | null = null;

  for (;;) {
    const message = await inbox.next();
    if (message.type === "E") {
      throw new WireError(errorText(message.body));
    }
    if (message.type === "Z") {
      return;
    }
    if (message.type !== "R") {
      continue; // ParameterStatus, BackendKeyData, NoticeResponse
    }
    const code = message.body.readInt32BE(0);
    const rest = message.body.subarray(4);
    if (code === 0) {
      continue; // AuthenticationOk — wait for ReadyForQuery
    } else if (code === 3) {
      send(textMessage("p", target.password));
    } else if (code === 5) {
      send(textMessage("p", md5Password(target.user, target.password, rest.subarray(0, 4))));
    } else if (code === 10) {
      const mechanisms = rest.toString("utf8").split("\0").filter(Boolean);
      if (!mechanisms.includes("SCRAM-SHA-256")) {
        throw new WireError(`server offers only ${mechanisms.join(", ") || "nothing"}`);
      }
      const first = scramClientFirst();
      scram = { first };
      send(saslInitialMessage("SCRAM-SHA-256", first.message));
    } else if (code === 11) {
      if (scram === null) {
        throw new WireError("SASL continue before SASL start");
      }
      const proof = scramClientFinal(target.password, scram.first, rest.toString("utf8"));
      scram = { first: scram.first, serverSignature: proof.serverSignature };
      send(saslResponseMessage(proof.message));
    } else if (code === 12) {
      if (scram?.serverSignature === undefined) {
        throw new WireError("SASL final before the client proof");
      }
      checkServerFinal(rest.toString("utf8"), scram.serverSignature);
    } else {
      throw new WireError(`authentication method ${String(code)} is not supported by this hook`);
    }
  }
}

export interface ConnectOptions {
  readonly timeoutMs?: number;
}

export async function connect(
  target: PostgresTarget,
  options: ConnectOptions = {},
): Promise<Connection> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const inbox = new Inbox();
  const socket: Socket = createConnection({ host: target.host, port: target.port });
  socket.setNoDelay(true);
  socket.on("data", (chunk: Buffer) => {
    inbox.push(chunk);
  });
  socket.on("error", (error: Error) => {
    inbox.fail(
      new WireError(`connection to ${target.host}:${String(target.port)} failed: ${error.message}`),
    );
  });
  socket.on("close", () => {
    inbox.fail(new WireError("connection closed"));
  });

  const send = (data: Buffer): void => {
    socket.write(data);
  };

  const deadline = <T>(work: Promise<T>, what: string): Promise<T> =>
    Promise.race([
      work,
      new Promise<T>((_resolve, reject) => {
        setTimeout(() => {
          reject(new WireError(`${what} did not answer within ${String(timeoutMs)}ms`));
        }, timeoutMs).unref();
      }),
    ]);

  await deadline(
    new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    }),
    `connecting to ${target.host}:${String(target.port)}`,
  );
  send(startupMessage(target.user, target.database));
  await deadline(authenticate(inbox, send, target), "authentication");
  // Idle, this connection must not be the reason the suite's process stays
  // alive; mid-query it must be the reason it does not exit.
  socket.unref();

  const query = async (sql: string): Promise<(string | null)[][]> => {
    socket.ref();
    try {
      send(textMessage("Q", sql));
      const rows: (string | null)[][] = [];
      let failure: Error | null = null;
      for (;;) {
        const message = await deadline(inbox.next(), "query");
        if (message.type === "D") {
          rows.push(dataRow(message.body));
        } else if (message.type === "E") {
          failure = new WireError(errorText(message.body));
        } else if (message.type === "Z") {
          // ReadyForQuery ends the exchange even when it failed: the connection is
          // reusable, so the error is thrown only once the server has finished.
          if (failure !== null) {
            throw failure;
          }
          return rows;
        }
      }
    } finally {
      socket.unref();
    }
  };

  const end = (): Promise<void> =>
    new Promise((resolve) => {
      socket.ref();
      socket.end(TERMINATE, () => {
        resolve();
      });
    });

  return { query, end };
}
