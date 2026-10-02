import { describe, expect, test } from "bun:test";
import {
  checkServerFinal,
  md5Password,
  ScramError,
  scramClientFinal,
  scramClientFirst,
} from "#src/hook/scram.ts";

/**
 * RFC 7677 §3, verbatim.
 *
 * The vector is the point: an authentication routine checked only against
 * itself is a tautology, and this one was written from a specification rather
 * than from a working connection. If the arithmetic is wrong, the proof below
 * is wrong, and no amount of round-tripping our own output would say so.
 */
const RFC = {
  username: "user",
  password: "pencil",
  clientNonce: "rOprNGfwEbeRWgbNEkqO",
  serverFirst:
    "r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096",
  clientFinal:
    "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=",
  serverFinal: "v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=",
};

describe("SCRAM-SHA-256 against the RFC's own vector", () => {
  const first = scramClientFirst(RFC.clientNonce, RFC.username);

  test("the client's first message is the one the RFC shows", () => {
    expect(first.message).toBe("n,,n=user,r=rOprNGfwEbeRWgbNEkqO");
  });

  test("the proof matches, which means every step before it did", () => {
    expect(scramClientFinal(RFC.password, first, RFC.serverFirst).message).toBe(RFC.clientFinal);
  });

  test("the server's signature is checked, not assumed", () => {
    const proof = scramClientFinal(RFC.password, first, RFC.serverFirst);
    expect(() => {
      checkServerFinal(RFC.serverFinal, proof.serverSignature);
    }).not.toThrow();
    expect(() => {
      checkServerFinal("v=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", proof.serverSignature);
    }).toThrow(ScramError);
    expect(() => {
      checkServerFinal("e=other-error", proof.serverSignature);
    }).toThrow(ScramError);
  });

  test("the wrong password produces a different proof rather than a silent success", () => {
    expect(scramClientFinal("pencil2", first, RFC.serverFirst).message).not.toBe(RFC.clientFinal);
  });
});

describe("what SCRAM refuses", () => {
  const first = scramClientFirst("clientnonce");

  test("a server nonce that does not extend ours — the replay the check exists for", () => {
    expect(() => scramClientFinal("p", first, "r=somethingelse,s=c2FsdA==,i=4096")).toThrow(
      ScramError,
    );
    expect(() => scramClientFinal("p", first, "r=clientnonce,s=c2FsdA==,i=4096")).toThrow(
      ScramError,
    );
  });

  test("a server-first message missing the salt or the iteration count", () => {
    expect(() => scramClientFinal("p", first, "r=clientnonceX,i=4096")).toThrow(ScramError);
    expect(() => scramClientFinal("p", first, "r=clientnonceX,s=c2FsdA==")).toThrow(ScramError);
    expect(() => scramClientFinal("p", first, "r=clientnonceX,s=c2FsdA==,i=0")).toThrow(ScramError);
  });

  test("Postgres' own shape: the user name travels in the startup packet, not here", () => {
    expect(scramClientFirst("abc").message).toBe("n,,n=,r=abc");
  });
});

describe("md5, for a server old enough to ask for it", () => {
  const salt = Buffer.from([1, 2, 3, 4]);

  test("is the documented shape — 'md5' and 32 hex characters", () => {
    expect(md5Password("postgres", "secret", salt)).toMatch(/^md5[0-9a-f]{32}$/);
  });

  test("depends on the user and the salt, which is what makes it not a password", () => {
    expect(md5Password("postgres", "secret", salt)).not.toBe(md5Password("other", "secret", salt));
    expect(md5Password("postgres", "secret", salt)).not.toBe(
      md5Password("postgres", "secret", Buffer.from([4, 3, 2, 1])),
    );
  });
});
