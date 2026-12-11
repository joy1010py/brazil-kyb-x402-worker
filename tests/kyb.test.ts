import { describe, expect, it } from "vitest";
import {
  cleanCnpj,
  computeCnpjCheckDigits,
  formatCnpj,
  isAlphanumericCnpj,
  isValidCnpj,
} from "../src/cnpj";
import { computeKybRisk, normalizeProviderPayload } from "../src/kyb";
import { createApp, type WorkerBindings } from "../src/index";

const TEST_ENV: WorkerBindings = {
  X402_PAY_TO: "0x000000000000000000000000000000000000dEaD",
  X402_NETWORK: "eip155:84532",
  X402_PRICE_USD: "$0.008",
  FACILITATOR_URL: "https://x402.org/facilitator",
  SANCTIONS_SNAPSHOT_URL: "",
  CONTACT_EMAIL: "",
};

describe("CNPJ deterministic validation (parity with Python)", () => {
  it("validates numeric CNPJs and rejects malformed inputs", () => {
    expect(cleanCnpj("00.000.000/0001-91")).toBe("00000000000191");
    expect(isValidCnpj("00000000000191")).toBe(true);
    expect(isValidCnpj("19131243000197")).toBe(true);
    expect(isAlphanumericCnpj("19131243000197")).toBe(false);
    expect(formatCnpj("19131243000197")).toBe("19.131.243/0001-97");

    expect(isValidCnpj("19131243000190")).toBe(false);
    expect(isValidCnpj("11111111111111")).toBe(false);
    expect(isValidCnpj("00000000000000")).toBe(false);
    expect(isValidCnpj("12345")).toBe(false);
  });

  it("validates alphanumeric CNPJs (IN RFB 2.229/2024)", () => {
    const base = "12ABC3450001";
    const dvs = computeCnpjCheckDigits(base);
    const validAlnum = base + dvs;

    expect(validAlnum).toHaveLength(14);
    expect(isValidCnpj(validAlnum)).toBe(true);
    expect(isAlphanumericCnpj(validAlnum)).toBe(true);
    expect(isValidCnpj(cleanCnpj(`12.abc.345/0001-${dvs}`))).toBe(true);

    const badDv = String((Number(dvs[1]) + 1) % 10);
    expect(isValidCnpj(base + dvs[0] + badDv)).toBe(false);
    expect(isValidCnpj(base + "AB")).toBe(false);
  });
});

describe("Multi-provider payload normalization parity", () => {
  it("normalizes BrasilAPI, Minha Receita, CNPJ.ws and OpenCNPJA identically", () => {
    const brasilApiPayload = {
      razao_social: "EMPRESA EXEMPLO LTDA",
      nome_fantasia: "EXEMPLO",
      descricao_situacao_cadastral: "ATIVA",
      data_inicio_atividade: "2020-05-10",
      capital_social: 100000,
      cnae_fiscal: 6201501,
      cnae_fiscal_descricao: "Desenvolvimento de programas",
      uf: "SP",
      municipio: "SAO PAULO",
      natureza_juridica: "Sociedade Empresária Limitada",
      codigo_natureza_juridica: 2062,
      identificador_matriz_filial: 1,
      porte: "DEMAIS",
      qsa: [{ nome_socio: "JOAO SILVA", qualificacao_socio: "Sócio-Administrador" }],
    };
    const cnpjwsPayload = {
      razao_social: "EMPRESA EXEMPLO LTDA",
      capital_social: "100000.00",
      natureza_juridica: { id: "2062", descricao: "Sociedade Empresária Limitada" },
      porte: { id: "05", descricao: "DEMAIS" },
      estabelecimento: {
        nome_fantasia: "EXEMPLO",
        situacao_cadastral: "Ativa",
        tipo: "Matriz",
        data_inicio_atividade: "2020-05-10",
        atividade_principal: { id: "6201501", descricao: "Desenvolvimento de programas" },
        estado: { sigla: "SP" },
        cidade: { nome: "SAO PAULO" },
      },
      socios: [{ nome: "JOAO SILVA", qualificacao_socio: { descricao: "Sócio-Administrador " } }],
    };
    const opencnpjaPayload = {
      alias: "EXEMPLO",
      founded: "2020-05-10",
      head: true,
      status: { id: 2, text: "Ativa" },
      address: { state: "SP", city: "SAO PAULO" },
      mainActivity: { id: 6201501, text: "Desenvolvimento de programas" },
      company: {
        name: "EMPRESA EXEMPLO LTDA",
        equity: 100000,
        nature: { id: 2062, text: "Sociedade Empresária Limitada" },
        size: { acronym: "DEMAIS" },
        members: [{ person: { name: "JOAO SILVA" }, role: { text: "Sócio-Administrador" } }],
      },
    };

    const n1 = normalizeProviderPayload("brasilapi", brasilApiPayload);
    const n2 = normalizeProviderPayload("minhareceita", brasilApiPayload);
    const n3 = normalizeProviderPayload("cnpjws", cnpjwsPayload);
    const n4 = normalizeProviderPayload("opencnpja", opencnpjaPayload);

    expect(n1).toEqual(n2);
    expect(n1).toEqual(n3);
    expect(n1).toEqual(n4);
  });
});

describe("Deterministic KYB risk scoring edge cases (parity with Python)", () => {
  const refDate = new Date("2026-12-11T00:00:00Z");

  it("exempts non-profits (3999) from ZERO_DECLARED_CAPITAL", () => {
    const res = computeKybRisk(
      {
        situacao_cadastral: "ATIVA",
        capital_social: 0,
        codigo_natureza_juridica: "3999",
        natureza_juridica: "Associação Privada",
        is_branch: false,
        partners: [{ nome: "DIRETOR", qualificacao: "Diretor" }],
        data_inicio_atividade: "2013-10-03",
      },
      false,
      [],
      refDate
    );
    expect(res).toEqual({ risk_score: 0, risk_level: "LOW", risk_flags: [] });
  });

  it("exempts Empresário Individual (2135) and branches from EMPTY_QSA_PARTNERS", () => {
    const ei = computeKybRisk(
      {
        situacao_cadastral: "ATIVA",
        capital_social: 5000,
        codigo_natureza_juridica: "2135",
        natureza_juridica: "Empresário (Individual)",
        is_branch: false,
        partners: [],
        data_inicio_atividade: "2020-01-01",
      },
      false,
      [],
      refDate
    );
    expect(ei).toEqual({ risk_score: 0, risk_level: "LOW", risk_flags: [] });

    const branch = computeKybRisk(
      {
        situacao_cadastral: "ATIVA",
        capital_social: 0,
        codigo_natureza_juridica: "2062",
        natureza_juridica: "Sociedade Empresária Limitada",
        is_branch: true,
        partners: [],
        data_inicio_atividade: "2018-06-01",
      },
      false,
      [],
      refDate
    );
    expect(branch).toEqual({ risk_score: 0, risk_level: "LOW", risk_flags: [] });
  });

  it("flags young companies (<365 days), sanctions, inactive status, and unchecked sanctions", () => {
    const young = computeKybRisk(
      {
        situacao_cadastral: "ATIVA",
        capital_social: 10000,
        codigo_natureza_juridica: "2062",
        natureza_juridica: "Sociedade Empresária Limitada",
        is_branch: false,
        partners: [{ nome: "SOCIO", qualificacao: "Sócio" }],
        data_inicio_atividade: "2025-12-15",
      },
      false,
      [],
      new Date("2026-01-20T00:00:00Z")
    );
    expect(young.risk_score).toBe(15);
    expect(young.risk_flags).toContain("COMPANY_UNDER_1_YEAR");

    const sanctioned = computeKybRisk(
      {
        situacao_cadastral: "BAIXADA",
        capital_social: 0,
        codigo_natureza_juridica: "2062",
        natureza_juridica: "Sociedade Empresária Limitada",
        is_branch: false,
        partners: [],
        data_inicio_atividade: "2010-01-01",
      },
      true,
      [
        {
          registry: "CEIS",
          category: "Inidoneidade",
          agency: "CGU",
          start_date: "01/01/2024",
          end_date: "",
        },
      ],
      refDate
    );
    expect(sanctioned.risk_score).toBe(100);
    expect(sanctioned.risk_level).toBe("HIGH");
    expect(sanctioned.risk_flags).toContain("SANCTION_LIST_MATCH");
    expect(sanctioned.risk_flags).toContain("SANCTION_CEIS");
    expect(sanctioned.risk_flags).toContain("STATUS_BAIXADA");

    const unchecked = computeKybRisk(
      {
        situacao_cadastral: "ATIVA",
        capital_social: 10000,
        codigo_natureza_juridica: "2062",
        natureza_juridica: "Sociedade Empresária Limitada",
        is_branch: false,
        partners: [{ nome: "SOCIO", qualificacao: "Sócio" }],
        data_inicio_atividade: "2015-01-01",
      },
      null,
      [],
      refDate
    );
    expect(unchecked.risk_flags).toContain("SANCTIONS_NOT_CHECKED");
  });
});

describe("Hono HTTP routes & pre-paywall CNPJ guard", () => {
  const app = createApp();

  it("serves free discovery endpoints cleanly", async () => {
    const rootRes = await app.request("http://localhost/", {}, TEST_ENV);
    expect(rootRes.status).toBe(200);

    const openApiRes = await app.request("http://localhost/openapi.json", {}, TEST_ENV);
    expect(openApiRes.status).toBe(200);
    const spec = (await openApiRes.json()) as {
      openapi: string;
      info: { contact?: { email?: string } };
      paths: Record<string, { get?: { security?: unknown[] } }>;
    };
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.contact?.email).toBe("joylez29@hotmail.com");
    expect(spec.paths["/v1/validate/{cnpj}"]?.get?.security).toEqual([]);
    expect(spec.paths["/v1/kyb/{cnpj}"]).toBeDefined();

    const faviconRes = await app.request("http://localhost/favicon.ico", {}, TEST_ENV);
    expect(faviconRes.status).toBe(200);

    const llmsRes = await app.request("http://localhost/llms.txt", {}, TEST_ENV);
    expect(llmsRes.status).toBe(200);
    expect(await llmsRes.text()).toContain("Brazil KYB & Risk Pack API");

    const manifestRes = await app.request("http://localhost/.well-known/x402.json", {}, TEST_ENV);
    expect(manifestRes.status).toBe(200);
    const manifest = (await manifestRes.json()) as { version: number; resources: unknown[] };
    expect(manifest.version).toBe(2);
    expect(manifest.resources.length).toBe(1);
  });

  it("validates CNPJ for free on /v1/validate/:cnpj", async () => {
    const res = await app.request("http://localhost/v1/validate/19131243000197", {}, TEST_ENV);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { valid: boolean; cnpj: string };
    expect(json.valid).toBe(true);
    expect(json.cnpj).toBe("19131243000197");
  });

  it("rejects invalid CNPJ with 400 BEFORE hitting x402 paywall", async () => {
    const res = await app.request("http://localhost/v1/kyb/00000000000000", {}, TEST_ENV);
    expect(res.status).toBe(400);
    expect(res.headers.get("payment-required")).toBeNull();
    const json = (await res.json()) as { error: string; valid: boolean };
    expect(json.error).toBe("invalid_cnpj");
    expect(json.valid).toBe(false);
  });
});
