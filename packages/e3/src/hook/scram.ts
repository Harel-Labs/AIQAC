import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Password authentication, as the server asks for it.
 *
 * The hook runs inside the target's own test process, so it brings no
 * dependencies: a `pg` added to the suite's tree is a change to the suite, and
 * R8 says the suite runs unmodified. That leaves the wire protocol, and the
 * wire protocol means doing the auth arithmetic here.
 *
 * SCRAM-SHA-256 without channel binding (RFC 5802/7677) is what a default
 * Postgres 14+ image asks for; md5 is what older ones ask for; `trust` asks for
 * nothing. Anything else is refused by name rather than guessed at.
 */

export function md5Password(user: string, password: string, salt: Buffer): string {
  const inner = createHash("md5")
    .update(password + user, "utf8")
    .digest("hex");
  const outer = createHash("md5")
    .update(Buffer.concat([Buffer.from(inner, "utf8"), salt]))
    .digest("hex");
  return `md5${outer}`;
}

function hmac(key: Buffer, text: string): Buffer {
  return createHmac("sha256", key).update(text, "utf8").digest();
}

function xor(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i += 1) {
    out[i] = (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return out;
}

export interface ScramFirst {
  readonly clientNonce: string;
  /** `n=<user>,r=<nonce>` — repeated verbatim inside the auth message, so it is kept, not rebuilt. */
  readonly bare: string;
  /** `n,,<bare>` — the gs2 header says no channel binding. */
  readonly message: string;
}

/**
 * Postgres sends the user name in the startup packet and an empty `n=` here,
 * which is why the default is empty. The field is the protocol's, not ours:
 * RFC 7677's test vector uses it, and that vector is the only outside check
 * this arithmetic gets.
 */
export function scramClientFirst(
  nonce = randomBytes(18).toString("base64"),
  username = "",
): ScramFirst {
  const bare = `n=${username},r=${nonce}`;
  return { clientNonce: nonce, bare, message: `n,,${bare}` };
}

export class ScramError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScramError";
  }
}

function attributes(message: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const part of message.split(",")) {
    const key = part.slice(0, 1);
    if (part.slice(1, 2) === "=" && key !== "") {
      found.set(key, part.slice(2));
    }
  }
  return found;
}

export interface ScramProof {
  /** `c=biws,r=<nonce>,p=<proof>` */
  readonly message: string;
  /** What the server must return in its final message, base64. */
  readonly serverSignature: string;
}

/**
 * The client's proof, and what the server owes back.
 *
 * The server signature is checked rather than ignored: it costs one HMAC and it
 * is the only thing distinguishing a server that knows the password from one
 * that merely accepted ours.
 */
export function scramClientFinal(
  password: string,
  first: ScramFirst,
  serverFirst: string,
): ScramProof {
  const parts = attributes(serverFirst);
  const nonce = parts.get("r");
  const salt = parts.get("s");
  const iterations = Number(parts.get("i"));

  if (
    nonce === undefined ||
    salt === undefined ||
    !Number.isInteger(iterations) ||
    iterations < 1
  ) {
    throw new ScramError(`server-first-message is not SCRAM: ${JSON.stringify(serverFirst)}`);
  }
  if (!nonce.startsWith(first.clientNonce) || nonce === first.clientNonce) {
    throw new ScramError("server nonce does not extend the client nonce");
  }

  const saltedPassword = pbkdf2Sync(
    password,
    Buffer.from(salt, "base64"),
    iterations,
    32,
    "sha256",
  );
  const clientKey = hmac(saltedPassword, "Client Key");
  const storedKey = createHash("sha256").update(clientKey).digest();
  const withoutProof = `c=biws,r=${nonce}`;
  const authMessage = `${first.bare},${serverFirst},${withoutProof}`;
  const proof = xor(clientKey, hmac(storedKey, authMessage));
  const serverKey = hmac(saltedPassword, "Server Key");

  return {
    message: `${withoutProof},p=${proof.toString("base64")}`,
    serverSignature: hmac(serverKey, authMessage).toString("base64"),
  };
}

/** Throws unless the server proved it holds the same secret. */
export function checkServerFinal(serverFinal: string, expected: string): void {
  const signature = attributes(serverFinal).get("v");
  if (signature === undefined) {
    throw new ScramError(
      `server-final-message carries no signature: ${JSON.stringify(serverFinal)}`,
    );
  }
  const got = Buffer.from(signature, "base64");
  const want = Buffer.from(expected, "base64");
  if (got.length !== want.length || !timingSafeEqual(got, want)) {
    throw new ScramError(
      "server signature does not match — the server does not hold this password",
    );
  }
}
