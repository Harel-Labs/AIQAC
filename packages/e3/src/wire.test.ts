import { afterAll, describe, expect, test } from "bun:test";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { frameMessages, startupMessage, textMessage } from "#src/hook/protocol.ts";
import { connect, parseConnectionUrl, WireError, type PostgresTarget } from "#src/hook/wire.ts";

/**
 * The client is exercised against a server that speaks back.
 *
 * Framing assertions alone would only prove the encoder agrees with itself; a
 * socket that answers in the real message shapes is what catches an off-by-one
 * in a length prefix, which is the failure mode this protocol punishes by
 * hanging rather than by erroring.
 */

function packet(type: string, body: Buffer): Buffer {
  const out = Buffer.alloc(5 + body.length);
  out.write(type, 0, "ascii");
  out.writeInt32BE(body.length + 4, 1);
  body.copy(out, 5);
  return out;
}

function int32(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeInt32BE(value, 0);
  return out;
}

function row(cells: readonly (string | null)[]): Buffer {
  const parts: Buffer[] = [Buffer.alloc(2)];
  parts[0]?.writeInt16BE(cells.length, 0);
  for (const cell of cells) {
    if (cell === null) {
      parts.push(int32(-1));
    } else {
      const text = Buffer.from(cell, "utf8");
      parts.push(int32(text.length), text);
    }
  }
  return packet("D", Buffer.concat(parts));
}

const READY = packet("Z", Buffer.from("I", "ascii"));
const AUTH_OK = packet("R", int32(0));

interface Fake {
  readonly target: PostgresTarget;
  readonly received: string[];
  close(): void;
}

/** A server that replies to the startup packet however the scenario says, then answers queries. */
async function fakeServer(options: {
  greet?: (socket: Socket) => void;
  answer?: (socket: Socket, sql: string) => void;
}): Promise<Fake> {
  const received: string[] = [];
  const server: Server = createServer((socket) => {
    let started = false;
    socket.on("data", (chunk: Buffer) => {
      if (!started) {
        started = true;
        (options.greet ?? ((s: Socket) => s.write(Buffer.concat([AUTH_OK, READY]))))(socket);
        return;
      }
      for (const message of frameMessages(chunk).messages) {
        if (message.type === "Q") {
          const sql = message.body.toString("utf8").replace(/\0$/, "");
          received.push(sql);
          (
            options.answer ??
            ((s: Socket) => {
              s.write(
                Buffer.concat([
                  row(["0/1A2B3C8"]),
                  packet("C", Buffer.from("SELECT 1\0", "utf8")),
                  READY,
                ]),
              );
            })
          )(socket, sql);
        }
      }
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  return {
    target: {
      host: "127.0.0.1",
      port: address.port,
      user: "postgres",
      password: "secret",
      database: "app",
    },
    received,
    close: () => {
      server.close();
    },
  };
}

const servers: Fake[] = [];
afterAll(() => {
  for (const server of servers) {
    server.close();
  }
});

async function open(options: Parameters<typeof fakeServer>[0] = {}): Promise<Fake> {
  const server = await fakeServer(options);
  servers.push(server);
  return server;
}

describe("a query and its answer", () => {
  test("connects, sends the statement, and reads the cell back", async () => {
    const server = await open({});
    const connection = await connect(server.target);
    expect(
      await connection.query("SELECT pg_logical_emit_message(true, 'qarth', 'begin:body:t1')"),
    ).toEqual([["0/1A2B3C8"]]);
    expect(server.received).toEqual([
      "SELECT pg_logical_emit_message(true, 'qarth', 'begin:body:t1')",
    ]);
    await connection.end();
  });

  test("a NULL cell is null, not an empty string", async () => {
    const server = await open({
      answer: (socket) => {
        socket.write(Buffer.concat([row([null, "x"]), READY]));
      },
    });
    const connection = await connect(server.target);
    expect(await connection.query("SELECT 1")).toEqual([[null, "x"]]);
    await connection.end();
  });

  test("a server error is thrown with the server's own words", async () => {
    let first = true;
    const server = await open({
      answer: (socket) => {
        if (first) {
          first = false;
          const fields = Buffer.from("SERROR\0C42883\0Mfunction does not exist\0\0", "utf8");
          socket.write(Buffer.concat([packet("E", fields), READY]));
        } else {
          socket.write(READY);
        }
      },
    });
    const connection = await connect(server.target);
    await expect(connection.query("SELECT nope()")).rejects.toThrow(
      /42883: function does not exist/,
    );
    // The connection survives its error: ReadyForQuery ended the exchange.
    expect(await connection.query("SELECT 1")).toEqual([]);
    await connection.end();
  });
});

describe("authentication as the server asks for it", () => {
  test("md5: the salt is answered, and the connection proceeds", async () => {
    let answered: string | null = null;
    const server = await open({
      greet: (socket) => {
        socket.write(packet("R", Buffer.concat([int32(5), Buffer.from([1, 2, 3, 4])])));
        socket.once("data", (chunk: Buffer) => {
          const [message] = frameMessages(chunk).messages;
          answered = message?.body.toString("utf8").replace(/\0$/, "") ?? null;
          socket.write(Buffer.concat([AUTH_OK, READY]));
        });
      },
    });
    const connection = await connect(server.target);
    expect(answered).toMatch(/^md5[0-9a-f]{32}$/);
    await connection.end();
  });

  test("a method this hook cannot do is refused by name, never downgraded", async () => {
    const server = await open({
      greet: (socket) => {
        socket.write(packet("R", int32(7))); // GSSAPI
      },
    });
    await expect(connect(server.target, { timeoutMs: 2000 })).rejects.toThrow(
      /authentication method 7/,
    );
  });

  test("a SASL offer without SCRAM-SHA-256 is refused rather than guessed at", async () => {
    const server = await open({
      greet: (socket) => {
        socket.write(
          packet("R", Buffer.concat([int32(10), Buffer.from("SCRAM-SHA-1\0\0", "utf8")])),
        );
      },
    });
    await expect(connect(server.target, { timeoutMs: 2000 })).rejects.toThrow(
      /offers only SCRAM-SHA-1/,
    );
  });

  test("a server that never answers times out instead of hanging the suite", async () => {
    const server = await open({
      greet: () => {
        /* silence */
      },
    });
    await expect(connect(server.target, { timeoutMs: 150 })).rejects.toThrow(
      /did not answer within 150ms/,
    );
  });
});

describe("framing", () => {
  test("splits whole messages and keeps the partial tail for the next chunk", () => {
    const whole = Buffer.concat([AUTH_OK, READY]);
    const split = frameMessages(whole.subarray(0, whole.length - 2));
    expect(split.messages.map((m) => m.type)).toEqual(["R"]);
    expect(split.rest.length).toBe(READY.length - 2);
    expect(
      frameMessages(Buffer.concat([split.rest, whole.subarray(whole.length - 2)])).messages[0]
        ?.type,
    ).toBe("Z");
  });

  test("a startup packet carries no type byte, and a query does", () => {
    const startup = startupMessage("postgres", "app");
    expect(startup.readInt32BE(0)).toBe(startup.length);
    expect(startup.readInt32BE(4)).toBe(196608);
    expect(startup.toString("utf8", 8)).toBe(
      "user\0postgres\0database\0app\0client_encoding\0UTF8\0\0",
    );

    const query = textMessage("Q", "SELECT 1");
    expect(String.fromCharCode(query[0] ?? 0)).toBe("Q");
    expect(query.readInt32BE(1)).toBe(query.length - 1);
  });
});

describe("the connection string", () => {
  test("reads host, port, user, password and database, decoding escapes", () => {
    expect(parseConnectionUrl("postgres://u%40s:p%3As@db.host:6543/form%20bricks")).toEqual({
      host: "db.host",
      port: 6543,
      user: "u@s",
      password: "p:s",
      database: "form bricks",
    });
  });

  test("defaults the port and the user the way libpq does", () => {
    expect(parseConnectionUrl("postgresql://localhost/app")).toMatchObject({
      port: 5432,
      user: "postgres",
    });
  });

  test("refuses what it cannot honour rather than connecting somewhere else", () => {
    expect(() => parseConnectionUrl("mysql://localhost/app")).toThrow(WireError);
    expect(() => parseConnectionUrl("postgres://localhost")).toThrow(/names no database/);
    expect(() => parseConnectionUrl("not a url")).toThrow(WireError);
  });
});
