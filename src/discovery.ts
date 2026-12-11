/**
 * Machine-readable discovery documents for developers and AI agents:
 *   - GET /
 *   - GET /openapi.json
 *   - GET /llms.txt
 *   - GET /.well-known/x402.json
 */

export interface DiscoveryConfig {
  baseUrl: string;
  network: string;
  priceUsd: string;
  payTo: string;
  facilitatorUrl: string;
  contactEmail?: string;
}

export function buildRootDocument(cfg: DiscoveryConfig) {
  return {
    service: "Brazil KYB & Risk Pack API (x402)",
    version: "1.0.0",
    description:
      "Deterministic Brazilian company verification (Receita Federal open data with 4-provider failover, QSA partners, optional CEIS/CNEP sanctions screening, and 0-100 KYB risk score). Pay-per-call via x402 USDC on Base.",
    payment: {
      protocol: "x402",
      version: 2,
      scheme: "exact",
      network: cfg.network,
      asset: "USDC",
      price: cfg.priceUsd,
      pay_to: cfg.payTo,
      facilitator: cfg.facilitatorUrl,
    },
    endpoints: {
      validate_free: {
        method: "GET",
        path: "/v1/validate/:cnpj",
        price: "free",
        example: `${cfg.baseUrl}/v1/validate/19131243000197`,
      },
      kyb_paid: {
        method: "GET",
        path: "/v1/kyb/:cnpj",
        price: cfg.priceUsd,
        example: `${cfg.baseUrl}/v1/kyb/19131243000197`,
      },
    },
    discovery: {
      openapi: `${cfg.baseUrl}/openapi.json`,
      llms_txt: `${cfg.baseUrl}/llms.txt`,
      x402_manifest: `${cfg.baseUrl}/.well-known/x402.json`,
    },
  };
}

export function buildOpenApiSpec(cfg: DiscoveryConfig) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Brazil KYB & Risk Pack API (x402)",
      version: "1.0.0",
      description:
        "Pay-per-call Brazilian CNPJ KYB verification and deterministic risk scoring (0-100) powered by Cloudflare Workers and x402 USDC micropayments on Base. Supports both numeric and 2026 alphanumeric CNPJs (IN RFB 2.229/2024).",
      contact: {
        name: "Brazil KYB & Risk Pack",
        email: cfg.contactEmail || "joylez29@hotmail.com",
      },
    },
    servers: [{ url: cfg.baseUrl }],
    paths: {
      "/v1/validate/{cnpj}": {
        get: {
          operationId: "validateCnpj",
          summary: "Validate Brazilian CNPJ check digits (Free)",
          description:
            "Performs offline Modulo 11 checksum validation for numeric and alphanumeric Brazilian CNPJs. Always free.",
          security: [],
          parameters: [
            {
              name: "cnpj",
              in: "path",
              required: true,
              description: "14-character Brazilian CNPJ (formatted or digits/alphanumeric only).",
              example: "19131243000197",
              schema: { type: "string", default: "19131243000197", example: "19131243000197" },
            },
          ],
          responses: {
            "200": {
              description: "Checksum validation result.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      input: { type: "string" },
                      cnpj: { type: "string" },
                      formatted: { type: "string" },
                      valid: { type: "boolean" },
                      is_alphanumeric_cnpj: { type: "boolean" },
                    },
                    required: ["input", "cnpj", "valid", "is_alphanumeric_cnpj"],
                  },
                },
              },
            },
          },
        },
      },
      "/v1/kyb/{cnpj}": {
        get: {
          operationId: "getBrazilKybReport",
          summary: `Full Brazil KYB & Risk Score report (${cfg.priceUsd} USDC via x402)`,
          description:
            "Returns Receita Federal open company data (4-provider failover: BrasilAPI -> Minha Receita -> CNPJ.ws -> OpenCNPJA), QSA partners, optional CEIS/CNEP sanctions screening, and deterministic risk_score (0-100). Invalid CNPJs return 400 Bad Request before the x402 paywall (never charged). Cached 24h at the Cloudflare Edge.",
          "x-payment-info": {
            protocols: ["x402"],
            pricingMode: "fixed",
            price: cfg.priceUsd,
            network: cfg.network,
            scheme: "exact",
          },
          parameters: [
            {
              name: "cnpj",
              in: "path",
              required: true,
              description: "Valid 14-character Brazilian CNPJ (e.g., 19131243000197).",
              example: "19131243000197",
              schema: { type: "string", default: "19131243000197", example: "19131243000197" },
            },
          ],
          responses: {
            "200": {
              description: "KYB report and deterministic risk assessment.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      cnpj: { type: "string" },
                      is_alphanumeric_cnpj: { type: "boolean" },
                      status: { type: "string", enum: ["ok"] },
                      source: { type: "string" },
                      data_source_type: { type: "string" },
                      razao_social: { type: ["string", "null"] },
                      nome_fantasia: { type: ["string", "null"] },
                      situacao_cadastral: { type: ["string", "null"] },
                      data_inicio_atividade: { type: ["string", "null"] },
                      capital_social: { type: "number" },
                      cnae_fiscal: { type: ["string", "null"] },
                      cnae_fiscal_descricao: { type: ["string", "null"] },
                      natureza_juridica: { type: ["string", "null"] },
                      codigo_natureza_juridica: { type: ["string", "null"] },
                      is_branch: { type: "boolean" },
                      porte: { type: ["string", "null"] },
                      uf: { type: ["string", "null"] },
                      municipio: { type: ["string", "null"] },
                      partners_count: { type: "integer" },
                      partners: {
                        type: "array",
                        items: {
                          type: "object",
                          properties: {
                            nome: { type: "string" },
                            qualificacao: { type: "string" },
                          },
                        },
                      },
                      sanctions_checked: { type: "boolean" },
                      sanctions_mode: { type: "string" },
                      sanction_match: { type: ["boolean", "null"] },
                      sanctions_details: { type: "array", items: { type: "object" } },
                      risk_score: { type: "integer", minimum: 0, maximum: 100 },
                      risk_level: { type: "string", enum: ["LOW", "MEDIUM", "HIGH"] },
                      risk_flags: { type: "array", items: { type: "string" } },
                      checked_at: { type: "string", format: "date-time" },
                      cache_hit: { type: "boolean" },
                    },
                  },
                },
              },
            },
            "400": {
              description: "Invalid CNPJ checksum or format (returned BEFORE payment wall, never charged).",
            },
            "402": {
              description: "Payment Required — x402 challenge in PAYMENT-REQUIRED header.",
            },
            "404": {
              description: "Valid CNPJ not found in Receita Federal public datasets.",
            },
            "503": {
              description: "Upstream Brazilian open-data providers temporarily unavailable.",
            },
          },
        },
      },
    },
  };
}

export function buildLlmsTxt(cfg: DiscoveryConfig): string {
  return [
    "# Brazil KYB & Risk Pack API (x402)",
    "",
    "> Deterministic Brazilian company verification (CNPJ) and KYB risk scoring (0-100) paid per call in USDC on Base via x402.",
    "",
    "## Base URL",
    cfg.baseUrl,
    "",
    "## Endpoints",
    `- GET ${cfg.baseUrl}/v1/validate/{cnpj} — FREE. Offline Modulo 11 checksum validation (supports numeric & 2026 alphanumeric CNPJs).`,
    `- GET ${cfg.baseUrl}/v1/kyb/{cnpj} — PAID (${cfg.priceUsd} USDC on ${cfg.network} via x402). Returns Receita Federal company data, QSA partners, optional CEIS/CNEP sanctions screening, and deterministic risk_score (0-100).`,
    `- GET ${cfg.baseUrl}/openapi.json — FREE. OpenAPI 3.1 specification.`,
    `- GET ${cfg.baseUrl}/.well-known/x402.json — FREE. Standard x402 discovery manifest.`,
    "",
    "## Payment Protocol (x402 v2)",
    `- Network: ${cfg.network}`,
    `- Scheme: exact (USDC)`,
    `- Price per KYB lookup: ${cfg.priceUsd}`,
    `- Pay-To Address: ${cfg.payTo}`,
    `- Facilitator: ${cfg.facilitatorUrl}`,
    "- Safety guarantee: Invalid CNPJs return HTTP 400 BEFORE the x402 paywall (you are never charged for malformed CNPJs).",
    "- Performance: Successful 200 OK lookups are cached 24 hours at the Cloudflare Edge (<20ms on cache hits).",
    "",
    "## Deterministic Risk Scoring (0-100)",
    "- situacao_cadastral != ATIVA: +55 (STATUS_*)",
    "- CEIS/CNEP sanction match: +50 (SANCTION_LIST_MATCH, SANCTION_CEIS / SANCTION_CNEP)",
    "- Company age < 365 days: +15 (COMPANY_UNDER_1_YEAR)",
    "- Zero declared capital (exempt: branches, public/non-profit 1xxx/3xxx): +10 (ZERO_DECLARED_CAPITAL)",
    "- Empty QSA partners (exempt: branches, Empresário Individual 2135/2305, MEI): +10 (EMPTY_QSA_PARTNERS)",
    "- Risk levels: LOW (<20), MEDIUM (20-49), HIGH (>=50, capped at 100).",
    "",
    "## Quick Example",
    `1. Free check: GET ${cfg.baseUrl}/v1/validate/19131243000197`,
    `2. Paid KYB (use @x402/fetch): GET ${cfg.baseUrl}/v1/kyb/19131243000197`,
    "",
  ].join("\n");
}

export function buildWellKnownX402(cfg: DiscoveryConfig) {
  return {
    version: 2,
    service: {
      name: "Brazil KYB & Risk Pack API",
      description:
        "Deterministic Brazilian CNPJ verification, QSA partners, CEIS/CNEP sanctions screening, and 0-100 KYB risk score.",
      homepage: cfg.baseUrl,
      openapi: `${cfg.baseUrl}/openapi.json`,
      llms: `${cfg.baseUrl}/llms.txt`,
    },
    resources: [
      {
        url: `${cfg.baseUrl}/v1/kyb/{cnpj}`,
        method: "GET",
        description:
          "Fetch normalized Receita Federal company profile, QSA partners, sanctions check, and deterministic KYB risk_score (0-100) for a valid Brazilian CNPJ.",
        mimeType: "application/json",
        accepts: [
          {
            scheme: "exact",
            network: cfg.network,
            price: cfg.priceUsd,
            payTo: cfg.payTo,
            facilitator: cfg.facilitatorUrl,
          },
        ],
        example: `${cfg.baseUrl}/v1/kyb/19131243000197`,
      },
    ],
  };
}
