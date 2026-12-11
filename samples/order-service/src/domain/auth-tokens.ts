const TOKEN_PREFIX = "tok_";

export function issueToken(userId: string): string {
  return `${TOKEN_PREFIX}${userId}`;
}

export function userIdFromToken(token: string): string | undefined {
  return token.startsWith(TOKEN_PREFIX)
    ? token.slice(TOKEN_PREFIX.length)
    : undefined;
}

export function isWellFormed(token: unknown): token is string {
  return typeof token === "string" && token.startsWith(TOKEN_PREFIX);
}
