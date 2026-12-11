import { Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { HTTPFacilitatorClient, type RoutesConfig } from "@x402/core/server";
import type { Network } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { paymentMiddlewareFromConfig } from "@x402/hono";
import { cleanCnpj, formatCnpj, isAlphanumericCnpj, isValidCnpj } from "./cnpj";
import {
  buildLlmsTxt,
  buildOpenApiSpec,
  buildRootDocument,
  buildWellKnownX402,
  type DiscoveryConfig,
} from "./discovery";
import { lookupKyb } from "./kyb";

export interface WorkerBindings {
  X402_PAY_TO: string;
  X402_NETWORK: string;
  X402_PRICE_USD: string;
  FACILITATOR_URL: string;
  SANCTIONS_SNAPSHOT_URL?: string;
  CONTACT_EMAIL?: string;
  SANCTIONS_KV?: KVNamespace;
}

interface AppVariables {
  cleanedCnpj: string;
}

const DEFAULT_PAY_TO = "0x000000000000000000000000000000000000dEaD";
const DEFAULT_NETWORK = "eip155:84532";
const DEFAULT_PRICE = "$0.008";
const DEFAULT_FACILITATOR = "https://x402.org/facilitator";

function resolveConfig(env: Partial<WorkerBindings> | undefined, requestUrl: string): DiscoveryConfig {
  const origin = new URL(requestUrl).origin;
  return {
    baseUrl: origin,
    payTo: (env?.X402_PAY_TO || DEFAULT_PAY_TO).trim(),
    network: (env?.X402_NETWORK || DEFAULT_NETWORK).trim(),
    priceUsd: (env?.X402_PRICE_USD || DEFAULT_PRICE).trim(),
    facilitatorUrl: (env?.FACILITATOR_URL || DEFAULT_FACILITATOR).trim(),
    contactEmail: (env?.CONTACT_EMAIL || "").trim() || "joylez29@hotmail.com",
  };
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0f5132"/><circle cx="32" cy="32" r="18" fill="#ffc107"/><circle cx="32" cy="32" r="9" fill="#0d6efd"/></svg>`;

/**
 * Cache compiled x402 Hono middleware per static env tuple so facilitator `/supported`
 * metadata is reused across warm Worker invocations without leaking per-request state.
 */
const middlewareCache = new Map<string, MiddlewareHandler>();

function getX402Middleware(cfg: DiscoveryConfig): MiddlewareHandler {
  const key = `${cfg.network}|${cfg.payTo}|${cfg.priceUsd}|${cfg.facilitatorUrl}`;
  const cached = middlewareCache.get(key);
  if (cached) return cached;

  const network = cfg.network as Network;
  const facilitatorClient = new HTTPFacilitatorClient({
    url: cfg.facilitatorUrl,
  });

  const routes: RoutesConfig = {
    "GET /v1/kyb/[cnpj]": {
      accepts: {
        scheme: "exact",
        price: cfg.priceUsd,
        network,
        payTo: cfg.payTo,
      },
      description:
        "Brazil KYB & Risk Pack: Receita Federal company profile (4-provider failover), QSA partners, optional CEIS/CNEP sanctions check, and deterministic risk_score (0-100).",
      mimeType: "application/json",
    },
  };

  const mw = paymentMiddlewareFromConfig(
    routes,
    facilitatorClient,
    [{ network, server: new ExactEvmScheme() }],
    undefined,
    undefined,
    true // Sync facilitator `/supported` kinds inside request lifecycle (cached per config tuple)
  );

  middlewareCache.set(key, mw);
  return mw;
}

export function createApp() {
  const app = new Hono<{ Bindings: WorkerBindings; Variables: AppVariables }>();

  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "OPTIONS"],
      allowHeaders: [
        "Content-Type",
        "Accept",
        "PAYMENT-SIGNATURE",
        "X-PAYMENT",
      ],
      exposeHeaders: [
        "PAYMENT-REQUIRED",
        "PAYMENT-RESPONSE",
        "X-PAYMENT-RESPONSE",
        "X-Cache-Status",
      ],
    })
  );

  // --- Free discovery & health endpoints ---
  app.get("/", (c) => {
    const cfg = resolveConfig(c.env, c.req.url);
    return c.json(buildRootDocument(cfg));
  });

  app.get("/openapi.json", (c) => {
    const cfg = resolveConfig(c.env, c.req.url);
    return c.json(buildOpenApiSpec(cfg));
  });

  app.get("/llms.txt", (c) => {
    const cfg = resolveConfig(c.env, c.req.url);
    return c.text(buildLlmsTxt(cfg), 200, {
      "Content-Type": "text/plain; charset=utf-8",
    });
  });

  app.get("/.well-known/x402.json", (c) => {
    const cfg = resolveConfig(c.env, c.req.url);
    return c.json(buildWellKnownX402(cfg));
  });

  app.get("/favicon.ico", (c) => {
    return c.body(FAVICON_SVG, 200, {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
    });
  });

  app.get("/health", (c) => {
    const cfg = resolveConfig(c.env, c.req.url);
    return c.json({
      status: "ok",
      network: cfg.network,
      price: cfg.priceUsd,
      timestamp: new Date().toISOString(),
    });
  });

  // --- Free mathematical CNPJ validator (numeric + 2026 alphanumeric) ---
  app.get("/v1/validate/:cnpj", (c) => {
    const raw = c.req.param("cnpj");
    const cleaned = cleanCnpj(raw);
    const valid = isValidCnpj(cleaned);
    return c.json({
      input: raw,
      cnpj: cleaned,
      formatted: cleaned.length === 14 ? formatCnpj(cleaned) : cleaned,
      valid,
      is_alphanumeric_cnpj: isAlphanumericCnpj(cleaned),
    });
  });

  // --- Rule #4: Validate CNPJ checksum BEFORE x402 paywall (never charge invalid CNPJs) ---
  app.use("/v1/kyb/:cnpj", async (c, next) => {
    const raw = c.req.param("cnpj");
    let decodedRaw = raw;
    try {
      decodedRaw = decodeURIComponent(raw);
    } catch {
      decodedRaw = raw;
    }
    const hasPaymentHeader = Boolean(
      c.req.header("payment-signature") || c.req.header("x-payment")
    );
    // Allow OpenAPI template discovery probes (e.g. GET /v1/kyb/{cnpj} without payment)
    // to reach the x402 paywall and receive the 402 Payment Required challenge.
    if ((raw === "{cnpj}" || decodedRaw === "{cnpj}") && !hasPaymentHeader) {
      c.set("cleanedCnpj", "");
      await next();
      return;
    }

    const cleaned = cleanCnpj(raw);
    if (!isValidCnpj(cleaned)) {
      return c.json(
        {
          error: "invalid_cnpj",
          message:
            "Invalid Brazilian CNPJ format or Modulo 11 check digits. No payment was requested or charged.",
          input: raw,
          cleaned_cnpj: cleaned,
          valid: false,
        },
        400
      );
    }
    c.set("cleanedCnpj", cleaned);
    await next();
  });

  // --- x402 paywall middleware (runs only for checksum-valid CNPJs) ---
  app.use("/v1/kyb/:cnpj", async (c, next) => {
    const cfg = resolveConfig(c.env, c.req.url);
    const mw = getX402Middleware(cfg);
    return mw(c, next);
  });

  // --- Paid KYB & Risk Pack endpoint ($0.008 USDC on Base) ---
  app.get("/v1/kyb/:cnpj", async (c) => {
    const raw = c.req.param("cnpj");
    const cleaned = c.get("cleanedCnpj") || cleanCnpj(raw);
    if (!cleaned || !isValidCnpj(cleaned)) {
      return c.json(
        {
          error: "invalid_cnpj",
          message:
            "Invalid Brazilian CNPJ format or Modulo 11 check digits. Payment settlement cancelled.",
          input: raw,
          cleaned_cnpj: cleaned,
          valid: false,
        },
        400
      );
    }

    let ctx: { waitUntil(promise: Promise<unknown>): void } | undefined;
    try {
      ctx = c.executionCtx;
    } catch {
      ctx = undefined;
    }

    const outcome = await lookupKyb(cleaned, {
      contactEmail: c.env?.CONTACT_EMAIL,
      sanctionsSnapshotUrl: c.env?.SANCTIONS_SNAPSHOT_URL,
      sanctionsKv: c.env?.SANCTIONS_KV,
      ctx,
    });

    if (!outcome.ok || !outcome.record) {
      return c.json(outcome.error, outcome.httpStatus);
    }

    c.header("X-Cache-Status", outcome.record.cache_hit ? "HIT" : "MISS");
    return c.json(outcome.record, 200);
  });

  return app;
}

const app = createApp();
export default app;
