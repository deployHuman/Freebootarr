/**
 * API tokens: the terminal's way to mint, list and revoke one.
 *
 * `tokens create` is the only command in the CLI that prints a plaintext
 * secret, because the server shows it exactly once. Everything else here reads
 * the listable `TokenView` — id, name, prefix, scopes and timestamps — which
 * carries neither the secret nor the hash by construction. The secret is the
 * stdout line (and, under `--quiet`, the only stdout line) so a pipeline can
 * capture it; the notice follows it in the human form and nothing else does.
 *
 * `--dry-run` cannot mint: the server generates the secret, so the CLI sends
 * nothing and shows the request body, which has no secret in it to leak.
 */

import type { CommandDefinition } from "../command.js";
import type {
  TokenIssuedResponse,
  TokenResponse,
  TokensResponse,
  TokenScopesResponse,
} from "../api-types.js";
import { UsageError } from "../errors.js";
import { keyValues, requireOption, requirePositional } from "./helpers.js";

const BASE = "/api/tokens";

export const tokensListCommand: CommandDefinition = {
  name: "tokens list",
  summary: "List API tokens by id, name, prefix and lifecycle; a secret is never listed.",
  mutates: false,
  endpoint: `GET ${BASE}`,
  args: [],
  example: "freebootarr tokens list --json",
  async run({ client }) {
    const payload = await client.get<TokensResponse>(BASE);
    return {
      data: payload,
      table: {
        columns: [
          "id",
          "name",
          "prefix",
          "scopes",
          "createdAt",
          "expiresAt",
          "revokedAt",
          "lastUsedAt",
        ],
        rows: payload.tokens.map((token) => [
          token.id,
          token.name,
          token.prefix,
          token.scopes.join(","),
          token.createdAt,
          token.expiresAt ?? "",
          token.revokedAt ?? "",
          token.lastUsedAt ?? "",
        ]),
      },
      quiet: payload.tokens.map((token) => token.id),
    };
  },
};

export const tokensCreateCommand: CommandDefinition = {
  name: "tokens create",
  summary:
    "Mint an API token; the secret is the stdout line and cannot be shown again.",
  mutates: true,
  endpoint: `POST ${BASE}`,
  args: [
    {
      name: "--name",
      required: true,
      type: "string",
      description: "label shown by `tokens list`",
    },
    {
      name: "--scope",
      required: true,
      type: "string",
      description: "read or write; write implies read; the server owns the vocabulary",
    },
    {
      name: "--expires-at",
      required: false,
      type: "string",
      target: "expiresAt",
      description: "ISO-8601 timestamp; omit for a token that does not expire",
    },
  ],
  example: "freebootarr tokens create --name nightly --scope read --expires-at 2027-01-01T00:00:00Z",
  async run({ client }, args) {
    const name = requireOption(args, "--name");
    const scope = requireOption(args, "--scope");
    const expiresAt = args.string("--expires-at");
    if (expiresAt !== undefined && !Number.isFinite(Date.parse(expiresAt))) {
      throw new UsageError("--expires-at must be an ISO-8601 timestamp");
    }

    const payload = await client.request<TokenIssuedResponse>("POST", BASE, {
      body: {
        name,
        // The route stores a list; the command exposes the one scope the
        // vocabulary has, and `write` implies `read` on the server. The value
        // is not checked here: `tokens scopes` is the server's own answer and
        // a second copy in the CLI would drift the moment a scope is added.
        scopes: [scope],
        ...(expiresAt === undefined ? {} : { expiresAt }),
      },
    });

    return {
      data: payload,
      // The secret first and alone: it is the useful output. The warning is
      // the only other line, and it is true for every response that gets here.
      text: `${payload.secret}\nThis secret cannot be shown again; store it now.`,
      quiet: [payload.secret],
    };
  },
};

export const tokensRevokeCommand: CommandDefinition = {
  name: "tokens revoke",
  summary: "Revoke a token by id; the secret stops working immediately and revocation is one-way.",
  mutates: true,
  endpoint: `DELETE ${BASE}/:id`,
  args: [
    { name: "id", required: true, type: "string", positional: true, description: "token id" },
  ],
  example: "freebootarr tokens revoke tok-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<TokenResponse>(
      "DELETE",
      `${BASE}/${encodeURIComponent(id)}`,
    );
    return {
      data: payload,
      table: keyValues([
        ["id", payload.token.id],
        ["name", payload.token.name],
        ["prefix", payload.token.prefix],
        ["revokedAt", payload.token.revokedAt],
      ]),
      quiet: [payload.token.id],
    };
  },
};

export const tokensScopesCommand: CommandDefinition = {
  name: "tokens scopes",
  summary: "List the token scope vocabulary the server accepts.",
  mutates: false,
  endpoint: `GET ${BASE}/scopes`,
  args: [],
  example: "freebootarr tokens scopes --json",
  async run({ client }) {
    const payload = await client.get<TokenScopesResponse>(`${BASE}/scopes`);
    return {
      data: payload,
      table: { columns: ["scope"], rows: payload.scopes.map((scope) => [scope]) },
      quiet: payload.scopes,
    };
  },
};
