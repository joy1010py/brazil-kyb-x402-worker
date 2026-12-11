# Brazil KYB & Risk Pack API (Cloudflare Workers + x402)

Experimento #2 de MICROGOLD: microservicio HTTP en **Cloudflare Workers (TypeScript + Hono v4)** monetizado por llamada mediante **x402 v2 (USDC sobre red Base)**.

Porta 1:1 la lógica determinista de `brazil-kyb-pack` (validación de CNPJ numérico y alfanumérico IN RFB 2.229/2024, failover de 4 proveedores públicos, screening de sanciones CEIS/CNEP compatible con Workers Free y scoring de riesgo `0–100`) con **caché Edge de 24 horas** (`caches.default`) y costo fijo **US$0**.

## Endpoints

| Ruta | Precio x402 | Descripción |
| --- | --- | --- |
| `GET /` | Gratis | Resumen estructurado del servicio y precios |
| `GET /openapi.json` | Gratis | Especificación OpenAPI 3.1 |
| `GET /llms.txt` | Gratis | Guía compacta en texto plano para agentes de IA |
| `GET /.well-known/x402.json` | Gratis | Manifiesto estándar de descubrimiento x402 v2 |
| `GET /v1/validate/:cnpj` | Gratis | Valida formato y dígitos verificadores (Módulo 11) |
| `GET /v1/kyb/:cnpj` | `$0.008` USDC (Base) | Datos Receita Federal (4 proveedores) + QSA + sanciones + `risk_score` (0–100) |

> **Protección al comprador:** Un CNPJ mal formado responde `400 Bad Request` **antes** del middleware x402 (nunca se cobra). Si un CNPJ válido no existe (`404`) o fallan los proveedores (`503`), `@x402/hono` cancela la liquidación y tampoco debita USDC.

## Fase 1 — Desarrollo y Pruebas Locales (Base Sepolia Testnet)

```bash
npm install
npm test
npm run dev
```

En otra terminal, verificá todos los endpoints y el challenge `402 Payment Required`:

```bash
npm run test:x402
```

Para probar el ciclo completo `402 -> firma EIP-3009 en Base Sepolia -> 200 OK` usando una wallet **exclusiva de testnet** fondeada gratis en [Circle Faucet](https://faucet.circle.com):

```powershell
$env:TEST_EVM_PRIVATE_KEY="0xTU_LLAVE_DE_TESTNET"
npm run test:x402
```

## Fase 2 — Despliegue en Producción (Base Mainnet)

1. Editá `wrangler.jsonc`:
   - `X402_PAY_TO`: tu dirección pública EVM (`0x...`) en red Base (**nunca** pongas clave privada ni frase semilla).
   - `X402_NETWORK`: `"eip155:8453"` (Base Mainnet).
   - `FACILITATOR_URL`:
     - **Coinbase CDP** (indexación automática en x402 Bazaar, capa gratuita 1.000 tx/mes): `"https://api.cdp.coinbase.com/platform/v2/x402"`
     - **Alternativa abierta sin cuenta**: `"https://pay.openfacilitator.io"`
2. Iniciá sesión en Cloudflare y desplegá:

```bash
npx wrangler login
npm run deploy
```

3. Verificá que el endpoint HTTPS devuelva `402 Payment Required`:

```powershell
$env:WORKER_URL="https://brazil-kyb-x402-worker.<tu-subdominio>.workers.dev"
npm run test:x402
```
