/**
 * Local & testnet verification script for Brazil KYB x402 Worker.
 *
 * Usage:
 *   1) Start local Worker:  npm run dev
 *   2) Run free + 402 checks (no wallet needed):
 *        npm run test:x402
 *   3) Run full 402 -> sign USDC payment on Base Sepolia -> 200 OK:
 *        $env:TEST_EVM_PRIVATE_KEY="0x..." ; npm run test:x402
 *      (Use a dedicated TESTNET-ONLY wallet funded with free Base Sepolia USDC from https://faucet.circle.com)
 */

import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const BASE_URL = (process.env.WORKER_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
const VALID_CNPJ = process.env.TEST_CNPJ || "19131243000197"; // Open Knowledge Brasil
const INVALID_CNPJ = "00000000000000";

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

async function main() {
  console.log(`\n=== Brazil KYB x402 Verification (${BASE_URL}) ===\n`);

  // 1. Free discovery endpoints
  for (const path of ["/", "/openapi.json", "/llms.txt", "/.well-known/x402.json"]) {
    const res = await fetch(`${BASE_URL}${path}`);
    assert(res.status === 200, `GET ${path} expected 200, got ${res.status}`);
    console.log(`[PASS] GET ${path} -> ${res.status} (${res.headers.get("content-type")})`);
  }

  // 2. Free CNPJ validation
  const validateRes = await fetch(`${BASE_URL}/v1/validate/${VALID_CNPJ}`);
  const validateJson = (await validateRes.json()) as { valid: boolean; cnpj: string };
  assert(validateRes.status === 200 && validateJson.valid === true, "Free validate failed");
  console.log(`[PASS] GET /v1/validate/${VALID_CNPJ} -> 200 OK (valid=${validateJson.valid})`);

  // 3. Invalid CNPJ on paid route MUST return 400 BEFORE paywall
  const invalidRes = await fetch(`${BASE_URL}/v1/kyb/${INVALID_CNPJ}`);
  assert(
    invalidRes.status === 400,
    `GET /v1/kyb/${INVALID_CNPJ} expected 400 before paywall, got ${invalidRes.status}`
  );
  console.log(`[PASS] GET /v1/kyb/${INVALID_CNPJ} -> 400 Bad Request (no payment charged)`);

  // 4. Valid CNPJ without payment MUST return 402 Payment Required with PAYMENT-REQUIRED header
  const unpaidRes = await fetch(`${BASE_URL}/v1/kyb/${VALID_CNPJ}`);
  assert(
    unpaidRes.status === 402,
    `GET /v1/kyb/${VALID_CNPJ} expected 402 Payment Required, got ${unpaidRes.status}`
  );
  const paymentRequiredHeader = unpaidRes.headers.get("payment-required");
  assert(Boolean(paymentRequiredHeader), "Missing PAYMENT-REQUIRED header on 402 response");
  const decodedChallenge = JSON.parse(
    Buffer.from(paymentRequiredHeader!, "base64").toString("utf8")
  );
  console.log(`[PASS] GET /v1/kyb/${VALID_CNPJ} -> 402 Payment Required`);
  console.log("       x402 challenge:", JSON.stringify(decodedChallenge, null, 2));

  // 5. Optional full end-to-end testnet payment cycle (402 -> sign -> 200 OK)
  const privateKey = process.env.TEST_EVM_PRIVATE_KEY as `0x${string}` | undefined;
  if (!privateKey) {
    console.log(
      "\n[INFO] TEST_EVM_PRIVATE_KEY not set — skipping live testnet USDC payment step."
    );
    console.log(
      "       To test full 402 -> sign -> 200 OK on Base Sepolia, fund a testnet wallet at https://faucet.circle.com"
    );
    console.log(
      '       and run: $env:TEST_EVM_PRIVATE_KEY="0x..."; npm run test:x402\n'
    );
    return;
  }

  console.log("\n--- Running full x402 payment flow on Base Sepolia ---");
  const account = privateKeyToAccount(privateKey);
  console.log(`Using testnet payer wallet: ${account.address}`);

  const client = new x402Client().register("eip155:*", new ExactEvmScheme(account));
  const fetchWithPayment = wrapFetchWithPayment(fetch, client);

  const paidRes = await fetchWithPayment(`${BASE_URL}/v1/kyb/${VALID_CNPJ}`);
  console.log(`Paid response status: ${paidRes.status}`);
  const paymentResponseHeader = paidRes.headers.get("payment-response");
  if (paymentResponseHeader) {
    console.log("Settlement receipt:", decodePaymentResponseHeader(paymentResponseHeader));
  }
  const body = await paidRes.json();
  assert(paidRes.status === 200, `Expected 200 OK after payment, got ${paidRes.status}: ${JSON.stringify(body)}`);
  console.log("[PASS] Paid KYB report received:");
  console.log(JSON.stringify(body, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
