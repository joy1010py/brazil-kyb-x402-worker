/**
 * Multi-provider Brazilian CNPJ open-data client, deterministic KYB risk scoring,
 * edge-safe CEIS/CNEP sanctions screening, and 24-hour Cloudflare Edge Cache.
 *
 * Faithful TypeScript port of brazil-kyb-pack/src/{providers,scoring,sanctions,main}.py.
 */

import { isAlphanumericCnpj } from "./cnpj";

export interface Partner {
  nome: string;
  qualificacao: string;
}

export interface SanctionEntry {
  registry: string;
  category: string;
  agency: string;
  start_date: string;
  end_date: string;
}

export interface NormalizedCompany {
  razao_social: string | null;
  nome_fantasia: string | null;
  situacao_cadastral: string | null;
  data_inicio_atividade: string | null;
  capital_social: number;
  cnae_fiscal: string | null;
  cnae_fiscal_descricao: string | null;
  uf: string | null;
  municipio: string | null;
  natureza_juridica: string | null;
  codigo_natureza_juridica: string | null;
  is_branch: boolean;
  porte: string | null;
  partners: Partner[];
  data_source_type: string;
}

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH";

export interface KybRiskResult {
  risk_score: number;
  risk_level: RiskLevel;
  risk_flags: string[];
}

export interface KybSuccessRecord {
  cnpj: string;
  is_alphanumeric_cnpj: boolean;
  status: "ok";
  source: string;
  data_source_type: string;
  razao_social: string | null;
  nome_fantasia: string | null;
  situacao_cadastral: string | null;
  data_inicio_atividade: string | null;
  capital_social: number;
  cnae_fiscal: string | null;
  cnae_fiscal_descricao: string | null;
  natureza_juridica: string | null;
  codigo_natureza_juridica: string | null;
  is_branch: boolean;
  porte: string | null;
  uf: string | null;
  municipio: string | null;
  partners_count: number;
  partners: Partner[];
  sanctions_checked: boolean;
  sanctions_mode: string;
  sanctions_sources: string[];
  sanctions_snapshot_dates: Record<string, string>;
  sanction_match: boolean | null;
  sanctions_details: SanctionEntry[];
  risk_score: number;
  risk_level: RiskLevel;
  risk_flags: string[];
  checked_at: string;
  cache_hit: boolean;
}

export interface KybLookupOutcome {
  ok: boolean;
  httpStatus: 200 | 404 | 503;
  record?: KybSuccessRecord;
  error?: {
    cnpj: string;
    is_alphanumeric_cnpj: boolean;
    status: "not_found" | "unavailable";
    source: string;
    message: string;
    checked_at: string;
  };
}

export type ProviderName = "brasilapi" | "minhareceita" | "cnpjws" | "opencnpja";

const PROVIDERS: readonly [ProviderName, (cnpj: string) => string][] = [
  ["brasilapi", (cnpj) => `https://brasilapi.com.br/api/cnpj/v1/${cnpj}`],
  ["minhareceita", (cnpj) => `https://minhareceita.org/${cnpj}`],
  ["cnpjws", (cnpj) => `https://publica.cnpj.ws/cnpj/${cnpj}`],
  ["opencnpja", (cnpj) => `https://open.cnpja.com/office/${cnpj}`],
];

const NON_PROFIT_OR_PUBLIC_PREFIXES = ["1", "3"] as const;
const INDIVIDUAL_NATURE_CODES = new Set(["2135", "2305"]);

const CACHE_TTL_SECONDS = 86_400; // 24 hours
const PROVIDER_TIMEOUT_MS = 10_000;

function digitsOnly(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\D/g, "");
}

function toFloat(value: unknown): number {
  if (value === null || value === undefined || value === "") return 0.0;
  const num = Number(value);
  return Number.isFinite(num) ? num : 0.0;
}

function cleanStr(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function normalizeBrasilApiLike(data: Record<string, unknown>): NormalizedCompany {
  const qsa = Array.isArray(data.qsa) ? data.qsa : [];
  const partners: Partner[] = qsa
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object" && !Array.isArray(p)))
    .map((p) => ({
      nome: cleanStr(p.nome_socio) ?? "",
      qualificacao: cleanStr(p.qualificacao_socio) ?? "",
    }));

  const situacao = (cleanStr(data.descricao_situacao_cadastral) ?? "").toUpperCase();
  const matrizFilialId = data.identificador_matriz_filial;
  const matrizFilialDesc = (cleanStr(data.descricao_identificador_matriz_filial) ?? "").toUpperCase();
  const isBranch = matrizFilialId === 2 || matrizFilialDesc === "FILIAL";

  return {
    razao_social: cleanStr(data.razao_social),
    nome_fantasia: cleanStr(data.nome_fantasia),
    situacao_cadastral: situacao || null,
    data_inicio_atividade: cleanStr(data.data_inicio_atividade),
    capital_social: toFloat(data.capital_social),
    cnae_fiscal: digitsOnly(data.cnae_fiscal) || null,
    cnae_fiscal_descricao: cleanStr(data.cnae_fiscal_descricao),
    uf: (cleanStr(data.uf) ?? "").toUpperCase() || null,
    municipio: cleanStr(data.municipio),
    natureza_juridica: cleanStr(data.natureza_juridica),
    codigo_natureza_juridica: digitsOnly(data.codigo_natureza_juridica) || null,
    is_branch: isBranch,
    porte: cleanStr(data.porte),
    partners,
    data_source_type: "open_data_monthly_snapshot",
  };
}

export function normalizeCnpjWs(data: Record<string, unknown>): NormalizedCompany {
  const est = asRecord(data.estabelecimento);
  const natureza = asRecord(data.natureza_juridica);
  const porteObj = data.porte;
  const atividade = asRecord(est.atividade_principal);
  const estado = asRecord(est.estado);
  const cidade = asRecord(est.cidade);
  const socios = Array.isArray(data.socios) ? data.socios : [];

  const partners: Partner[] = socios
    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object" && !Array.isArray(s)))
    .map((s) => {
      const qual = s.qualificacao_socio;
      const qualDesc =
        qual && typeof qual === "object" && !Array.isArray(qual)
          ? (qual as Record<string, unknown>).descricao
          : qual;
      return {
        nome: cleanStr(s.nome) ?? "",
        qualificacao: cleanStr(qualDesc) ?? "",
      };
    });

  const tipo = (cleanStr(est.tipo) ?? "").toUpperCase();
  const situacao = (cleanStr(est.situacao_cadastral) ?? "").toUpperCase();
  const porteVal =
    porteObj && typeof porteObj === "object" && !Array.isArray(porteObj)
      ? (porteObj as Record<string, unknown>).descricao
      : porteObj;

  return {
    razao_social: cleanStr(data.razao_social),
    nome_fantasia: cleanStr(est.nome_fantasia),
    situacao_cadastral: situacao || null,
    data_inicio_atividade: cleanStr(est.data_inicio_atividade),
    capital_social: toFloat(data.capital_social),
    cnae_fiscal: digitsOnly(atividade.id) || null,
    cnae_fiscal_descricao: cleanStr(atividade.descricao),
    uf: (cleanStr(estado.sigla) ?? "").toUpperCase() || null,
    municipio: cleanStr(cidade.nome),
    natureza_juridica: cleanStr(natureza.descricao),
    codigo_natureza_juridica: digitsOnly(natureza.id) || null,
    is_branch: tipo === "FILIAL",
    porte: cleanStr(porteVal),
    partners,
    data_source_type: "open_data_monthly_snapshot",
  };
}

export function normalizeOpenCnpja(data: Record<string, unknown>): NormalizedCompany {
  const company = asRecord(data.company);
  const nature = asRecord(company.nature);
  const size = asRecord(company.size);
  const status = asRecord(data.status);
  const address = asRecord(data.address);
  const mainActivity = asRecord(data.mainActivity);
  const members = Array.isArray(company.members) ? company.members : [];

  const partners: Partner[] = members
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object" && !Array.isArray(m)))
    .map((m) => {
      const person = asRecord(m.person);
      const role = asRecord(m.role);
      return {
        nome: cleanStr(person.name) ?? "",
        qualificacao: cleanStr(role.text) ?? "",
      };
    });

  const isBranch = data.head === false;
  const situacao = (cleanStr(status.text) ?? "").toUpperCase();

  return {
    razao_social: cleanStr(company.name),
    nome_fantasia: cleanStr(data.alias),
    situacao_cadastral: situacao || null,
    data_inicio_atividade: cleanStr(data.founded),
    capital_social: toFloat(company.equity),
    cnae_fiscal: digitsOnly(mainActivity.id) || null,
    cnae_fiscal_descricao: cleanStr(mainActivity.text),
    uf: (cleanStr(address.state) ?? "").toUpperCase() || null,
    municipio: cleanStr(address.city),
    natureza_juridica: cleanStr(nature.text),
    codigo_natureza_juridica: digitsOnly(nature.id) || null,
    is_branch: isBranch,
    porte: cleanStr(size.acronym ?? size.text),
    partners,
    data_source_type: "open_data_monthly_snapshot",
  };
}

export function normalizeProviderPayload(
  sourceName: ProviderName,
  payload: Record<string, unknown>
): NormalizedCompany {
  if (sourceName === "brasilapi" || sourceName === "minhareceita") {
    return normalizeBrasilApiLike(payload);
  }
  if (sourceName === "cnpjws") {
    return normalizeCnpjWs(payload);
  }
  if (sourceName === "opencnpja") {
    return normalizeOpenCnpja(payload);
  }
  throw new Error(`Unsupported provider: ${String(sourceName)}`);
}

function parseStartDateUtcMs(rawDate: string | null | undefined): number | null {
  if (!rawDate) return null;
  const text = rawDate.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const [y, m, d] = text.split("-").map(Number);
  const dt = Date.UTC(y, m - 1, d);
  const check = new Date(dt);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    return null;
  }
  return dt;
}

/**
 * Deterministic KYB risk scoring (0-100), risk level, and audit flags.
 * Exact 1:1 port of brazil-kyb-pack/src/scoring.py.
 */
export function computeKybRisk(
  company: Pick<
    NormalizedCompany,
    | "situacao_cadastral"
    | "capital_social"
    | "codigo_natureza_juridica"
    | "natureza_juridica"
    | "is_branch"
    | "partners"
    | "data_inicio_atividade"
  >,
  sanctionMatch: boolean | null,
  sanctionsDetails: SanctionEntry[] = [],
  referenceDate?: Date
): KybRiskResult {
  let score = 0;
  const flags: string[] = [];

  const situacao = String(company.situacao_cadastral ?? "")
    .trim()
    .toUpperCase();
  if (situacao !== "ATIVA") {
    score += 55;
    flags.push(`STATUS_${situacao || "UNKNOWN"}`);
  }

  if (sanctionMatch === true) {
    score += 50;
    flags.push("SANCTION_LIST_MATCH");
    const registries = Array.from(
      new Set(
        sanctionsDetails
          .map((item) => String(item.registry ?? "").trim().toUpperCase())
          .filter(Boolean)
      )
    ).sort();
    for (const reg of registries) {
      flags.push(`SANCTION_${reg}`);
    }
  } else if (sanctionMatch === null) {
    flags.push("SANCTIONS_NOT_CHECKED");
  }

  const isBranch = Boolean(company.is_branch);
  const natCode = String(company.codigo_natureza_juridica ?? "").trim();
  const natDesc = String(company.natureza_juridica ?? "").toUpperCase();

  const capital = Number(company.capital_social ?? 0);
  const exemptZeroCapital =
    isBranch || NON_PROFIT_OR_PUBLIC_PREFIXES.some((prefix) => natCode.startsWith(prefix));
  if (capital <= 0 && !exemptZeroCapital) {
    score += 10;
    flags.push("ZERO_DECLARED_CAPITAL");
  }

  const partners = company.partners ?? [];
  const exemptEmptyQsa =
    isBranch ||
    INDIVIDUAL_NATURE_CODES.has(natCode) ||
    natDesc.includes("INDIVIDUAL") ||
    natDesc.includes("MICROEMPREENDEDOR");
  if (partners.length === 0 && !exemptEmptyQsa) {
    score += 10;
    flags.push("EMPTY_QSA_PARTNERS");
  }

  const startMs = parseStartDateUtcMs(company.data_inicio_atividade);
  if (startMs !== null) {
    const ref = referenceDate ?? new Date();
    const todayMs = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate());
    const ageDays = Math.floor((todayMs - startMs) / 86_400_000);
    if (ageDays >= 0 && ageDays < 365) {
      score += 15;
      flags.push("COMPANY_UNDER_1_YEAR");
    }
  }

  const cappedScore = Math.min(score, 100);
  const riskLevel: RiskLevel =
    cappedScore >= 50 ? "HIGH" : cappedScore >= 20 ? "MEDIUM" : "LOW";

  return {
    risk_score: cappedScore,
    risk_level: riskLevel,
    risk_flags: flags,
  };
}

export interface SanctionsSnapshotPayload {
  updated_at?: string;
  sources?: string[];
  snapshot_dates?: Record<string, string>;
  index?: Record<string, SanctionEntry[]>;
}

export interface SanctionsLookupResult {
  checked: boolean;
  mode: string;
  sources: string[];
  snapshot_dates: Record<string, string>;
  sanction_match: boolean | null;
  sanctions_details: SanctionEntry[];
}

export interface KybRuntimeDeps {
  contactEmail?: string;
  sanctionsSnapshotUrl?: string;
  sanctionsKv?: KVNamespace;
  fetchImpl?: typeof fetch;
  ctx?: { waitUntil(promise: Promise<unknown>): void };
}

function getDefaultCache(): Cache | null {
  try {
    // In Cloudflare Workers runtime, caches.default is defined.
    const cfCaches = caches as unknown as { default?: Cache };
    return cfCaches?.default ?? null;
  } catch {
    return null;
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function buildUserAgent(contactEmail?: string): string {
  const contact = (contactEmail ?? "").trim() || "open-data-client";
  return `Microgold-Brazil-KYB-x402/1.0 (+https://x402.org; ${contact})`;
}

async function fetchCompanyWithFailover(
  cnpj: string,
  userAgent: string,
  fetchImpl: typeof fetch
): Promise<
  | { status: "ok"; company: NormalizedCompany; source: ProviderName }
  | { status: "not_found" | "unavailable"; source: string }
> {
  const notFoundSources: string[] = [];

  for (const [sourceName, buildUrl] of PROVIDERS) {
    const url = buildUrl(cnpj);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await fetchImpl(url, {
          method: "GET",
          headers: {
            Accept: "application/json",
            "User-Agent": userAgent,
          },
          signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
        });

        if (resp.status === 200) {
          const payload = (await resp.json()) as Record<string, unknown>;
          return {
            status: "ok",
            company: normalizeProviderPayload(sourceName, payload),
            source: sourceName,
          };
        }

        if (resp.status === 404) {
          notFoundSources.push(sourceName);
          if (notFoundSources.includes("brasilapi") && notFoundSources.includes("minhareceita")) {
            return { status: "not_found", source: notFoundSources.join("+") };
          }
          break;
        }

        const mitigated = (resp.headers.get("x-vercel-mitigated") ?? "").toLowerCase() === "deny";
        if (resp.status === 429 || mitigated) {
          break;
        }

        if ([403, 500, 502, 503, 504].includes(resp.status)) {
          if (attempt === 0) {
            await sleep(400);
            continue;
          }
          break;
        }

        break;
      } catch {
        if (attempt === 0) {
          await sleep(400);
          continue;
        }
        break;
      }
    }
  }

  if (notFoundSources.length > 0) {
    return { status: "not_found", source: notFoundSources.join("+") };
  }

  return { status: "unavailable", source: "unavailable" };
}

/**
 * Edge-safe CEIS/CNEP sanctions lookup (<1ms CPU).
 * Priority:
 *   1. Free Cloudflare KV binding (SANCTIONS_KV), keyed by `sanction:{cnpj}` and `meta:sanctions`
 *   2. Optional public JSON snapshot URL (`SANCTIONS_SNAPSHOT_URL`), cached 24h in Cloudflare Cache API
 *   3. Otherwise returns `sanction_match: null` with explicit `SANCTIONS_NOT_CHECKED` flag
 */
async function checkSanctionsEdge(
  cnpj: string,
  deps: KybRuntimeDeps,
  userAgent: string,
  fetchImpl: typeof fetch
): Promise<SanctionsLookupResult> {
  if (deps.sanctionsKv) {
    try {
      const [rawEntry, rawMeta] = await Promise.all([
        deps.sanctionsKv.get(`sanction:${cnpj}`, "json"),
        deps.sanctionsKv.get("meta:sanctions", "json"),
      ]);
      const meta = asRecord(rawMeta);
      const details = Array.isArray(rawEntry) ? (rawEntry as SanctionEntry[]) : [];
      const sources = Array.isArray(meta.sources)
        ? meta.sources.map(String)
        : ["CEIS", "CNEP"];
      const snapshotDates = asRecord(meta.snapshot_dates) as Record<string, string>;
      return {
        checked: true,
        mode: "kv_open_data",
        sources,
        snapshot_dates: snapshotDates,
        sanction_match: details.length > 0,
        sanctions_details: details,
      };
    } catch {
      return {
        checked: false,
        mode: "kv_failed",
        sources: [],
        snapshot_dates: {},
        sanction_match: null,
        sanctions_details: [],
      };
    }
  }

  const snapshotUrl = (deps.sanctionsSnapshotUrl ?? "").trim();
  if (snapshotUrl) {
    try {
      const cache = getDefaultCache();
      const cacheKey = new Request(snapshotUrl, { method: "GET" });
      let resp = cache ? await cache.match(cacheKey) : undefined;

      if (!resp) {
        const fetched = await fetchImpl(snapshotUrl, {
          headers: { Accept: "application/json", "User-Agent": userAgent },
          signal: AbortSignal.timeout(8_000),
        });
        if (!fetched.ok) {
          throw new Error(`Snapshot HTTP ${fetched.status}`);
        }
        const bodyText = await fetched.text();
        resp = new Response(bodyText, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}`,
          },
        });
        if (cache) {
          const putPromise = cache.put(cacheKey, resp.clone());
          if (deps.ctx) deps.ctx.waitUntil(putPromise);
          else await putPromise;
        }
      }

      const payload = (await resp.json()) as SanctionsSnapshotPayload;
      const index = payload.index ?? {};
      const details = Array.isArray(index[cnpj]) ? index[cnpj] : [];
      return {
        checked: true,
        mode: "snapshot_url_cache",
        sources: Array.isArray(payload.sources) ? payload.sources : ["CEIS", "CNEP"],
        snapshot_dates: payload.snapshot_dates ?? {},
        sanction_match: details.length > 0,
        sanctions_details: details,
      };
    } catch {
      return {
        checked: false,
        mode: "snapshot_failed",
        sources: [],
        snapshot_dates: {},
        sanction_match: null,
        sanctions_details: [],
      };
    }
  }

  return {
    checked: false,
    mode: "not_configured",
    sources: [],
    snapshot_dates: {},
    sanction_match: null,
    sanctions_details: [],
  };
}

/**
 * Perform a full KYB lookup for a checksum-valid CNPJ with 24h Edge Cache (`caches.default`).
 */
export async function lookupKyb(
  cnpj: string,
  deps: KybRuntimeDeps = {}
): Promise<KybLookupOutcome> {
  const cache = getDefaultCache();
  const cacheKey = new Request(`https://brazil-kyb-cache.internal/v1/kyb/${cnpj}`, {
    method: "GET",
  });

  if (cache) {
    try {
      const cachedResp = await cache.match(cacheKey);
      if (cachedResp) {
        const cachedData = (await cachedResp.json()) as KybSuccessRecord;
        return {
          ok: true,
          httpStatus: 200,
          record: {
            ...cachedData,
            cache_hit: true,
          },
        };
      }
    } catch {
      // Fall through to live lookup if cache read fails
    }
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const userAgent = buildUserAgent(deps.contactEmail);
  const checkedAt = new Date().toISOString();
  const alnum = isAlphanumericCnpj(cnpj);

  const [providerRes, sanctionsRes] = await Promise.all([
    fetchCompanyWithFailover(cnpj, userAgent, fetchImpl),
    checkSanctionsEdge(cnpj, deps, userAgent, fetchImpl),
  ]);

  if (providerRes.status !== "ok") {
    return {
      ok: false,
      httpStatus: providerRes.status === "not_found" ? 404 : 503,
      error: {
        cnpj,
        is_alphanumeric_cnpj: alnum,
        status: providerRes.status,
        source: providerRes.source,
        message:
          providerRes.status === "not_found"
            ? "CNPJ not found in Receita Federal public datasets."
            : "All upstream Brazilian public CNPJ providers are temporarily unavailable.",
        checked_at: checkedAt,
      },
    };
  }

  const { company, source } = providerRes;
  const risk = computeKybRisk(company, sanctionsRes.sanction_match, sanctionsRes.sanctions_details);

  const record: KybSuccessRecord = {
    cnpj,
    is_alphanumeric_cnpj: alnum,
    status: "ok",
    source,
    data_source_type: company.data_source_type,
    razao_social: company.razao_social,
    nome_fantasia: company.nome_fantasia,
    situacao_cadastral: company.situacao_cadastral,
    data_inicio_atividade: company.data_inicio_atividade,
    capital_social: company.capital_social,
    cnae_fiscal: company.cnae_fiscal,
    cnae_fiscal_descricao: company.cnae_fiscal_descricao,
    natureza_juridica: company.natureza_juridica,
    codigo_natureza_juridica: company.codigo_natureza_juridica,
    is_branch: company.is_branch,
    porte: company.porte,
    uf: company.uf,
    municipio: company.municipio,
    partners_count: company.partners.length,
    partners: company.partners,
    sanctions_checked: sanctionsRes.checked,
    sanctions_mode: sanctionsRes.mode,
    sanctions_sources: sanctionsRes.checked ? sanctionsRes.sources : [],
    sanctions_snapshot_dates: sanctionsRes.checked ? sanctionsRes.snapshot_dates : {},
    sanction_match: sanctionsRes.sanction_match,
    sanctions_details: sanctionsRes.sanctions_details,
    risk_score: risk.risk_score,
    risk_level: risk.risk_level,
    risk_flags: risk.risk_flags,
    checked_at: checkedAt,
    cache_hit: false,
  };

  if (cache) {
    try {
      const toCache = new Response(JSON.stringify(record), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}`,
        },
      });
      const putPromise = cache.put(cacheKey, toCache);
      if (deps.ctx) deps.ctx.waitUntil(putPromise);
      else await putPromise;
    } catch {
      // Cache write failure should never fail a valid response
    }
  }

  return {
    ok: true,
    httpStatus: 200,
    record,
  };
}
