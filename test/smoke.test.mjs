import test from "node:test";
import assert from "node:assert/strict";

import { GoogleHealthClient, SUPPORTED_METRICS } from "../dist/googleHealthClient.js";

test("exports supported metrics", () => {
  assert.ok(Array.isArray(SUPPORTED_METRICS));
  assert.ok(SUPPORTED_METRICS.length >= 5);
  assert.ok(SUPPORTED_METRICS.includes("steps"));
  assert.ok(SUPPORTED_METRICS.includes("runVo2Max"));
});

test("creates OAuth URL with PKCE fields", () => {
  const client = new GoogleHealthClient({
    googleClientId: "client-id",
    googleClientSecret: "client-secret",
    googleRefreshToken: "refresh-token"
  });

  const result = client.createAuthorizationUrl("https://example.com/callback", "state-123");
  const url = new URL(result.authorizationUrl);

  assert.equal(result.state, "state-123");
  assert.ok(result.codeVerifier.length >= 20);
  assert.equal(url.hostname, "accounts.google.com");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("redirect_uri"), "https://example.com/callback");
});
