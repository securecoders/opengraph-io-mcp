import { AuthContext } from "@/utils/sessionIdToAppId";

/**
 * Stable identity for a credential. A session id alone must never be enough to
 * act: it travels in client logs and through proxies, and the stored context
 * holds the opener's live OAuth token.
 *
 * An OAuth session is bound to the whole principal: subject, organization and
 * API key. Binding the subject alone let a token the same user holds for another
 * org or key replace the session's context, so calls billed one org and ran as
 * another. Each part is encoded so a `|` inside a claim cannot forge a boundary.
 */
export function ownerKey(ctx: AuthContext): string {
  if (!ctx.subject) return `app:${ctx.appId}`;
  const part = (v: string | undefined) => encodeURIComponent(v ?? "");
  return `sub:${part(ctx.subject)}|org:${part(ctx.organizationId)}|key:${part(ctx.apiKeyId)}`;
}

/** The subject part of an owner key; undefined for a legacy x-app-id owner. */
export function ownerSubject(owner: string): string | undefined {
  return owner.startsWith("sub:") ? owner.split("|", 1)[0] : undefined;
}
