/**
 * OAuth 2.1 token verification for the OpenGraph MCP protected resource.
 *
 * Uses `jose` to verify RS256 JWTs issued by the OpenGraph.io authorization server against the remote
 * JWKS endpoint.  Key material is cached by jose's createRemoteJWKSet.
 *
 * Environment variables:
 *   OAUTH_JWKS_URL   — e.g. https://dashboard-api.opengraph.io/oauth/jwks.json
 *   OAUTH_ISSUER     — e.g. https://dashboard-api.opengraph.io
 *   OAUTH_AUDIENCE   — e.g. https://mcp.opengraph.io/mcp
 *
 * All three are required on the HTTP server and checked when a token is
 * verified; stdio never verifies tokens. The JWKS must be served from the
 * issuer's own origin.
 *
 * Token contract: RS256, exact iss and aud, exp required, sub/og_app_id/og_org_id
 * present, scope includes "mcp". `typ: at+jwt` (RFC 9068) is not required yet
 * because the issuer does not emit it; require it once it does. Tokens are not
 * introspected, so revocation takes effect at expiry (see SECURITY.md).
 */

import { createRemoteJWKSet, jwtVerify } from 'jose';
import { serviceUrl, trustedUrl } from '@/utils/serviceUrl';

export interface OAuthClaims {
  /** Token subject (sub) — the user the session belongs to */
  subject:        string;
  /** ApiKey.id (og_app_id) — not the key; resolveAppKey trades it for one */
  apiKeyId:       string;
  /** Organization UUID — used for marketing-tool billing (og_org_id) */
  organizationId: string;
  /** Space-separated scope string */
  scope:          string;
  /** Epoch ms after which the token must no longer be held */
  expiresAt?:     number;
}

// ---------------------------------------------------------------------------
// Config helpers
// ---------------------------------------------------------------------------

// An http JWKS URL would let anyone on the path swap the signing keys and mint tokens.
// Keys from anywhere but the issuer's own origin would let a second party mint
// tokens that carry the real issuer's name.
function getJwksUrl(issuer: string): string {
  const url = serviceUrl('OAUTH_JWKS_URL', '');
  if (!url) {
    throw new Error(
      'OAUTH_JWKS_URL is not set. ' +
      'Set it to the /oauth/jwks.json URL of the authorization server.',
    );
  }
  if (new URL(url).origin !== new URL(issuer).origin) {
    throw new Error('OAUTH_JWKS_URL must be on the same origin as OAUTH_ISSUER.');
  }
  return url;
}

// Required, but only checked when a token is verified: stdio never touches OAuth,
// so a missing value must not stop it starting. Unset used to skip the iss check.
function getIssuer(): string {
  const issuer = process.env.OAUTH_ISSUER;
  if (!issuer) {
    throw new Error(
      'OAUTH_ISSUER is not set. Set it to the exact issuer the authorization server signs with ' +
      '(its /.well-known/oauth-authorization-server "issuer").',
    );
  }
  trustedUrl('OAUTH_ISSUER', issuer);
  return issuer;
}

// Required: defaulting to production let a misconfigured deployment accept
// tokens minted for the production server.
function getAudience(): string {
  const audience = process.env.OAUTH_AUDIENCE;
  if (!audience) {
    throw new Error(
      'OAUTH_AUDIENCE is not set. Set it to this server\'s resource URL (e.g. https://mcp.opengraph.io/mcp).',
    );
  }
  return audience;
}

// ---------------------------------------------------------------------------
// Lazy-initialized remote JWKS
// ---------------------------------------------------------------------------

let _jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

function getJwks(issuer: string): ReturnType<typeof createRemoteJWKSet> {
  if (!_jwks) {
    _jwks = createRemoteJWKSet(new URL(getJwksUrl(issuer)));
  }
  return _jwks;
}

// Call after rotating OAUTH_JWKS_URL at runtime (rare).
export function resetJwksCache(): void {
  _jwks = null;
}

// ---------------------------------------------------------------------------
// Token verification
// ---------------------------------------------------------------------------

/**
 * Verify an RS256 JWT access token issued by the authorization server.
 *
 * @throws if the token is invalid, expired, or missing required claims.
 */
export async function verifyAccessToken(jwt: string): Promise<OAuthClaims> {
  const issuer   = getIssuer();
  const audience = getAudience();

  const { payload } = await jwtVerify(jwt, getJwks(issuer), {
    algorithms:    ['RS256'],
    audience,
    issuer,
    // jose only checks exp when present; a token without one would never expire.
    requiredClaims: ['exp'],
  });

  const subject        = typeof payload.sub       === 'string' ? payload.sub       : '';
  const apiKeyId       = typeof payload.og_app_id === 'string' ? payload.og_app_id : '';
  const organizationId = typeof payload.og_org_id === 'string' ? payload.og_org_id : '';
  const scope          = typeof payload.scope     === 'string' ? payload.scope     : '';

  if (!subject) {
    throw new Error('Access token missing sub claim');
  }
  if (!apiKeyId) {
    throw new Error('Access token missing og_app_id claim');
  }
  if (!organizationId) {
    throw new Error('Access token missing og_org_id claim');
  }
  // The OpenGraph.io API refuses a token without the mcp scope; a missing scope must not
  // be read here as full access.
  if (!scope.split(/\s+/).includes('mcp')) {
    throw new Error('Access token lacks the mcp scope');
  }

  const expiresAt = typeof payload.exp === 'number' ? payload.exp * 1000 : undefined;
  return { subject, apiKeyId, organizationId, scope, expiresAt };
}
