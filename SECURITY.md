# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 3.x     | :white_check_mark: |
| < 3.0   | :x:                |

## Reporting a Vulnerability

We take security vulnerabilities seriously. If you discover a security issue, please report it responsibly.

### How to Report

1. **Do NOT open a public GitHub issue** for security vulnerabilities
2. Open a private security advisory on GitHub (Security tab, **Report a vulnerability**), or email **security@securecoders.io**
3. Include as much detail as possible:
   - Description of the vulnerability
   - Steps to reproduce
   - Potential impact
   - Suggested fix (if any)

### What to Expect

- **Acknowledgment**: We will acknowledge receipt of your report within 48 hours
- **Assessment**: We will investigate and assess the vulnerability within 7 days
- **Resolution**: Critical vulnerabilities will be addressed as quickly as possible
- **Disclosure**: We will coordinate with you on public disclosure timing

### Security Best Practices for Users

When using this MCP server:

1. **API Keys**: Keep your OpenGraph.io App ID out of shared or committed files. The CLI installer writes client configs readable by your user only, and the Claude Desktop extension marks it as sensitive so Claude Desktop stores it securely.
2. **Prefer OAuth for the hosted server**: it avoids putting a key in any config file, and access can be revoked from your dashboard.
3. **Web content is untrusted**: pages your agent fetches can contain instructions aimed at it. Review what an agent proposes before letting it act on your files or accounts.
4. **Updates**: Keep the package updated to receive security patches

## HTTP Server: Sessions and Credentials

These are the guarantees `dist/server-http.js` makes. The stdio server has no sessions and does not depend on them.

- **The credential is checked on every request.** The bearer token's signature, issuer, audience, expiry and `mcp`
  scope are verified on each POST, GET and DELETE. Holding a session id is never enough to act.
- **A session is bound to one principal**: the token's subject, organization and API key. A token for anyone else
  gets 403. A token the same user holds for a different organization or key gets 404, so the client opens a new
  session.
- **Sessions are bounded in time.** A session closes after 30 minutes idle (`MCP_SESSION_IDLE_MS`) and 24 hours after
  it opened, however active (`MCP_SESSION_MAX_AGE_MS`). The server drops a stored token as soon as it expires.
- **Revocation.** The server does not introspect tokens, so a revoked token stays usable until it expires. Keep
  access-token lifetimes short. The token's API key is looked up again at least every 5 minutes, and the
  OpenGraph.io API refuses a revoked key on every call.
- **Limits.** New sessions and failed authentications are rate limited per client address. Tool calls and resource
  reads share one budget per principal across all of that principal's sessions, and that budget includes a cap on
  concurrent calls.
- **Network.** The server binds to loopback by default. Binding elsewhere (`MCP_HOST`) requires `MCP_ALLOWED_HOSTS`,
  or the server will not start. A browser `Origin` that is not listed in `MCP_ALLOWED_ORIGINS` is refused.

## Scope

This security policy covers:
- The `opengraph-io-mcp` npm package and the Claude Desktop extension
- The source code in this repository

## Out of Scope

- Vulnerabilities in dependencies (report to respective maintainers)
- Issues with the OpenGraph.io API itself (report to OpenGraph.io)
- Social engineering attacks
- Denial of service attacks against infrastructure

Thank you for helping keep this project secure! 🔐
