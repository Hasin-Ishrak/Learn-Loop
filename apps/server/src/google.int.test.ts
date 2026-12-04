import "reflect-metadata";
import { createHash, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  REFRESH_COOKIE,
} from "@learnloop/shared";
import { SignJWT, exportJWK, generateKeyPair, type JWK } from "jose";
import * as oidc from "openid-client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  GoogleOidcConfig,
  OIDC_STATE_COOKIE,
} from "./modules/auth/google-auth.service.js";
import {
  ORIGIN,
  startHarness,
  type Harness,
} from "./test-support/int-harness.js";

/**
 * Google login (FR-1.3) against a local OpenID Connect issuer that behaves
 * like Google for the code flow: discovery, a token endpoint that checks
 * the PKCE verifier and single-use codes, and RS256-signed ID tokens.
 */

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const CLIENT_SECRET = "test-client-secret";
const REDIRECT_URI = "http://localhost:3000/auth/google/callback";

interface PendingCode {
  challenge: string;
  idTokenClaims: Record<string, unknown>;
}

class FakeIssuer {
  private server!: Server;
  private key!: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
  private jwk!: JWK;
  private codes = new Map<string, PendingCode>();
  url = "";

  async start(): Promise<void> {
    const pair = await generateKeyPair("RS256", { extractable: true });
    this.key = pair.privateKey;
    this.jwk = {
      ...(await exportJWK(pair.publicKey)),
      kid: "k1",
      alg: "RS256",
    };
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve) =>
      this.server.listen(0, "127.0.0.1", resolve),
    );
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  /**
   * Plays the user's visit to Google: reads the authorization URL the API
   * redirected to and returns the callback query Google would send back.
   */
  authorize(
    authorizationUrl: string,
    claims: Record<string, unknown>,
    overrides: { nonce?: string; state?: string } = {},
  ): string {
    const url = new URL(authorizationUrl);
    expect(url.origin + url.pathname).toBe(`${this.url}/authorize`);
    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT_URI);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    const code = randomUUID();
    this.codes.set(code, {
      challenge: url.searchParams.get("code_challenge")!,
      idTokenClaims: {
        nonce: overrides.nonce ?? url.searchParams.get("nonce"),
        ...claims,
      },
    });
    return `?${new URLSearchParams({
      code,
      state: overrides.state ?? url.searchParams.get("state")!,
    }).toString()}`;
  }

  private async handle(
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
  ): Promise<void> {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/.well-known/openid-configuration") {
      return json(200, {
        issuer: this.url,
        authorization_endpoint: `${this.url}/authorize`,
        token_endpoint: `${this.url}/token`,
        jwks_uri: `${this.url}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (req.url === "/jwks") return json(200, { keys: [this.jwk] });
    if (req.url === "/token" && req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += String(chunk);
      const form = new URLSearchParams(raw);
      const code = form.get("code") ?? "";
      const pending = this.codes.get(code);
      this.codes.delete(code); // single use, like Google
      const verifier = form.get("code_verifier") ?? "";
      const challenge = createHash("sha256")
        .update(verifier)
        .digest("base64url");
      if (
        !pending ||
        pending.challenge !== challenge ||
        form.get("redirect_uri") !== REDIRECT_URI
      ) {
        return json(400, { error: "invalid_grant" });
      }
      const idToken = await new SignJWT(pending.idTokenClaims)
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(this.url)
        .setAudience(CLIENT_ID)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(this.key);
      return json(200, {
        access_token: "fake-access-token",
        token_type: "Bearer",
        expires_in: 3600,
        id_token: idToken,
      });
    }
    json(404, { error: "not_found" });
  }
}

const issuer = new FakeIssuer();
let h: Harness;

beforeAll(async () => {
  await issuer.start();
  h = await startHarness({
    env: {
      GOOGLE_CLIENT_ID: CLIENT_ID,
      GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      GOOGLE_REDIRECT_URI: REDIRECT_URI,
    },
    override: (b) =>
      b.overrideProvider(GoogleOidcConfig).useValue({
        enabled: true,
        redirectUri: REDIRECT_URI,
        // Plain http is allowed for this local issuer only.
        configuration: () =>
          oidc.discovery(
            new URL(issuer.url),
            CLIENT_ID,
            CLIENT_SECRET,
            undefined,
            { execute: [oidc.allowInsecureRequests] },
          ),
      }),
  });
});

afterAll(async () => {
  await h?.close();
  await issuer.stop();
});

beforeEach(async () => {
  const keys = await h.redis.keys("rl:*");
  if (keys.length > 0) await h.redis.del(...keys);
});

// ------------------------------------------------------------------ helpers

function cookies(res: { headers: Record<string, unknown> }): string[] {
  return (res.headers["set-cookie"] as string[] | undefined) ?? [];
}

function cookieValue(
  res: { headers: Record<string, unknown> },
  name: string,
): string | null {
  const line = cookies(res).find((c) => c.startsWith(`${name}=`));
  const value = line?.split(";")[0]!.slice(name.length + 1);
  return value ? value : null;
}

/** GET /auth/google/start: the authorization URL and the state cookie. */
async function start(): Promise<{ location: string; stateCookie: string }> {
  const res = await h.http().get("/auth/google/start").expect(302);
  const stateCookie = cookieValue(res, OIDC_STATE_COOKIE);
  expect(stateCookie).not.toBeNull();
  return {
    location: res.headers.location as string,
    stateCookie: stateCookie!,
  };
}

function callback(query: string, stateCookie?: string) {
  const req = h.http().get(`/auth/google/callback${query}`);
  if (stateCookie) req.set("cookie", `${OIDC_STATE_COOKIE}=${stateCookie}`);
  return req;
}

function googleClaims(over: Record<string, unknown> = {}) {
  return {
    sub: `g-${randomUUID()}`,
    email: `g-${randomUUID()}@gmail.test`,
    email_verified: true,
    name: "Google User",
    ...over,
  };
}

async function userByEmail(email: string) {
  const res = await h.admin.query<{
    id: string;
    google_sub: string | null;
    password_hash: string | null;
    full_name: string;
  }>(
    `SELECT id, google_sub, password_hash, full_name FROM users WHERE email = $1`,
    [email],
  );
  return res.rows[0];
}

async function seedUser(email: string, googleSub: string | null = null) {
  const res = await h.admin.query<{ id: string }>(
    `INSERT INTO users (email, full_name, google_sub)
     VALUES ($1, 'Existing', $2) RETURNING id`,
    [email, googleSub],
  );
  return res.rows[0]!.id;
}

// -------------------------------------------------------------------- tests

describe("Google login (FR-1.3)", () => {
  it("start redirects to Google with PKCE, state and nonce in a Lax cookie", async () => {
    const res = await h.http().get("/auth/google/start").expect(302);
    const url = new URL(res.headers.location as string);
    expect(url.searchParams.get("code_challenge")).toMatch(/^[\w-]{43}$/);
    expect(url.searchParams.get("state")).toBeTruthy();
    expect(url.searchParams.get("nonce")).toBeTruthy();
    const line = cookies(res).find((c) =>
      c.startsWith(`${OIDC_STATE_COOKIE}=`),
    )!;
    expect(line).toMatch(/HttpOnly/i);
    expect(line).toMatch(/SameSite=Lax/i);
    expect(line).toMatch(/Path=\/auth\/google/);
  });

  it("signs up a new user and starts a session", async () => {
    const claims = googleClaims();
    const { location, stateCookie } = await start();
    const res = await callback(
      issuer.authorize(location, claims),
      stateCookie,
    ).expect(302);
    expect(res.headers.location).toBe(`${ORIGIN}/auth/google/done`);
    const refreshCookie = cookieValue(res, REFRESH_COOKIE);
    expect(refreshCookie).not.toBeNull();
    // The state cookie is cleared (single use).
    expect(
      cookies(res).find((c) => c.startsWith(`${OIDC_STATE_COOKIE}=;`)),
    ).toBeDefined();

    const user = await userByEmail(claims.email);
    expect(user).toMatchObject({
      google_sub: claims.sub,
      password_hash: null,
      full_name: "Google User",
    });

    // The web app then exchanges the cookie for an access token.
    const refreshed = await h
      .http()
      .post("/auth/refresh")
      .set(CSRF_HEADER, CSRF_HEADER_VALUE)
      .set("origin", ORIGIN)
      .set("cookie", `${REFRESH_COOKIE}=${refreshCookie}`)
      .expect(200);
    const me = await h
      .http()
      .get("/auth/me")
      .set("authorization", `Bearer ${refreshed.body.accessToken}`)
      .expect(200);
    expect(me.body).toMatchObject({ id: user!.id, email: claims.email });

    // Next time the Google subject finds the same account.
    const again = await start();
    await callback(
      issuer.authorize(again.location, { ...claims, email: "other@x.test" }),
      again.stateCookie,
    ).expect(302);
    expect(await userByEmail("other@x.test")).toBeUndefined();
  });

  it("links an existing account only when Google verified the email", async () => {
    const email = `existing-${randomUUID()}@school.test`;
    const userId = await seedUser(email);

    const unverified = await start();
    const refused = await callback(
      issuer.authorize(
        unverified.location,
        googleClaims({ email, email_verified: false }),
      ),
      unverified.stateCookie,
    ).expect(403);
    expect(refused.body.detail).toMatch(/not verified/);
    expect(cookieValue(refused, REFRESH_COOKIE)).toBeNull();
    expect((await userByEmail(email))!.google_sub).toBeNull();

    const verified = await start();
    const claims = googleClaims({ email: email.toUpperCase() });
    await callback(
      issuer.authorize(verified.location, claims),
      verified.stateCookie,
    ).expect(302);
    expect(await userByEmail(email)).toMatchObject({
      id: userId,
      google_sub: claims.sub,
    });
  });

  it("refuses an account already linked to another Google user (409)", async () => {
    const email = `linked-${randomUUID()}@school.test`;
    await seedUser(email, `g-${randomUUID()}`);
    const { location, stateCookie } = await start();
    await callback(
      issuer.authorize(location, googleClaims({ email })),
      stateCookie,
    ).expect(409);
  });

  it("rejects a missing or forged state cookie, a wrong state and a wrong nonce", async () => {
    const claims = googleClaims();

    const a = await start();
    await callback(issuer.authorize(a.location, claims)).expect(400);
    const b = await start();
    await callback(
      issuer.authorize(b.location, claims),
      `${b.stateCookie.slice(0, -2)}xx`,
    ).expect(400);
    const c = await start();
    await callback(
      issuer.authorize(c.location, claims, { state: "attacker-state" }),
      c.stateCookie,
    ).expect(400);
    const d = await start();
    await callback(
      issuer.authorize(d.location, claims, { nonce: "attacker-nonce" }),
      d.stateCookie,
    ).expect(400);
    expect(await userByEmail(claims.email)).toBeUndefined();
  });

  it("binds the code to the browser that started (PKCE) and uses it once", async () => {
    const claims = googleClaims();
    const victim = await start();
    const attacker = await start();
    const query = issuer.authorize(victim.location, claims);
    // Another browser's cookie: wrong state and wrong verifier.
    await callback(query, attacker.stateCookie).expect(400);

    const fresh = await start();
    const ok = issuer.authorize(fresh.location, claims);
    await callback(ok, fresh.stateCookie).expect(302);
    // Replaying the same callback fails: the code is spent.
    await callback(ok, fresh.stateCookie).expect(400);
  });

  it("an account with 2FA gets an MFA ticket in the fragment, not a session", async () => {
    const claims = googleClaims();
    const { location, stateCookie } = await start();
    await callback(issuer.authorize(location, claims), stateCookie).expect(302);
    await h.admin.query(
      `UPDATE users SET totp_secret_enc = 'v1.x.y.z', totp_enabled_at = now()
       WHERE google_sub = $1`,
      [claims.sub],
    );

    const second = await start();
    const res = await callback(
      issuer.authorize(second.location, claims),
      second.stateCookie,
    ).expect(302);
    const target = new URL(res.headers.location as string);
    expect(`${target.origin}${target.pathname}`).toBe(`${ORIGIN}/auth/mfa`);
    expect(target.search).toBe("");
    expect(new URLSearchParams(target.hash.slice(1)).get("ticket")).toEqual(
      expect.any(String),
    );
    expect(cookieValue(res, REFRESH_COOKIE)).toBeNull();
  });

  it("a disabled account cannot sign in with Google", async () => {
    const claims = googleClaims();
    const first = await start();
    await callback(
      issuer.authorize(first.location, claims),
      first.stateCookie,
    ).expect(302);
    await h.admin.query(
      `UPDATE users SET status = 'disabled' WHERE google_sub = $1`,
      [claims.sub],
    );
    const second = await start();
    const res = await callback(
      issuer.authorize(second.location, claims),
      second.stateCookie,
    ).expect(401);
    expect(cookieValue(res, REFRESH_COOKIE)).toBeNull();
  });
});
