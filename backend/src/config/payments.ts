export type PaymentConfig = { provider: "simulated" } | {
  provider: "mercadopago_test";
  accessToken: string;
  webhookSecret: string;
  sellerId: string;
  webhookUrl: string;
  returnBaseUrl: string;
};

export function readPaymentConfig(values: NodeJS.ProcessEnv): PaymentConfig {
  const provider = values.PAYMENT_PROVIDER ?? "simulated";
  if (provider === "simulated") return { provider };
  if (provider !== "mercadopago_test") throw new Error("PAYMENT_PROVIDER debe ser simulated o mercadopago_test");
  const accessToken = values.MP_ACCESS_TOKEN ?? "";
  const webhookSecret = values.MP_WEBHOOK_SECRET ?? "";
  const sellerId = values.MP_TEST_SELLER_ID ?? "";
  if (!/^APP_USR-/.test(accessToken) || webhookSecret.length < 16 || !/^\d+$/.test(sellerId)) {
    throw new Error("Mercado Pago requiere credenciales del vendedor de prueba, MP_WEBHOOK_SECRET y MP_TEST_SELLER_ID");
  }
  const httpsUrl = (key: string) => {
    const raw = values[key] ?? "";
    let url: URL;
    try { url = new URL(raw); } catch { throw new Error(`Falta ${key} con una URL HTTPS pública`); }
    if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error(`${key} debe ser una URL HTTPS`);
    return url.toString();
  };
  return { provider, accessToken, webhookSecret, sellerId, webhookUrl: httpsUrl("MP_WEBHOOK_URL"), returnBaseUrl: httpsUrl("MP_RETURN_BASE_URL") };
}
