// PayPal calls this when a payment is captured. The event is verified with PayPal's API before it is trusted.
import { clean, createOrder, db, json } from "../_shared/util.ts";

const API = (Deno.env.get("PAYPAL_API_BASE") ?? "https://api-m.paypal.com").replace(/\/+$/, "");
const CLIENT = Deno.env.get("PAYPAL_CLIENT_ID") ?? "";
const SECRET = Deno.env.get("PAYPAL_CLIENT_SECRET") ?? "";
const WEBHOOK_ID = Deno.env.get("PAYPAL_WEBHOOK_ID") ?? "";

async function token(): Promise<string> {
  const res = await fetch(API + "/v1/oauth2/token", {
    method: "POST",
    headers: { "Authorization": "Basic " + btoa(CLIENT + ":" + SECRET), "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  if (!res.ok) throw new Error("paypal auth");
  return (await res.json()).access_token;
}

async function verified(req: Request, raw: string, access: string): Promise<boolean> {
  const h = (n: string) => req.headers.get(n) ?? "";
  const certUrl = h("paypal-cert-url");
  try {
    if (!new URL(certUrl).hostname.endsWith(".paypal.com")) return false;
  } catch {
    return false;
  }
  // The raw body is embedded untouched so PayPal checks the exact bytes it signed.
  const payload = `{"auth_algo":${JSON.stringify(h("paypal-auth-algo"))},"cert_url":${JSON.stringify(certUrl)},` +
    `"transmission_id":${JSON.stringify(h("paypal-transmission-id"))},"transmission_sig":${JSON.stringify(h("paypal-transmission-sig"))},` +
    `"transmission_time":${JSON.stringify(h("paypal-transmission-time"))},"webhook_id":${JSON.stringify(WEBHOOK_ID)},"webhook_event":${raw}}`;
  const res = await fetch(API + "/v1/notifications/verify-webhook-signature", {
    method: "POST",
    headers: { "Authorization": "Bearer " + access, "Content-Type": "application/json" },
    body: payload,
  });
  return res.ok && (await res.json()).verification_status === "SUCCESS";
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(null, 405, { error: "method" });
  if (!CLIENT || !SECRET || !WEBHOOK_ID) return json(null, 503, { error: "not configured" });
  const raw = await req.text();
  if (raw.length > 500_000) return json(null, 400, { error: "size" });
  try {
    const event = JSON.parse(raw); // also guarantees `raw` is valid JSON before it is embedded above
    const access = await token();
    if (!(await verified(req, raw, access))) return json(null, 400, { error: "signature" });
    if (event.event_type !== "PAYMENT.CAPTURE.COMPLETED") return json(null, 200, { ignored: true });

    const sb = db();
    const capture = event.resource ?? {};
    const captureId = clean(capture.id, 200);
    const { error: seen } = await sb.from("webhook_events").insert({ id: "paypal:" + captureId, source: "paypal" });
    if (seen) return json(null, seen.code === "23505" ? 200 : 500, { duplicate: true });

    // Fetch the order from PayPal for the buyer, item and shipping details.
    const orderId = clean(capture.supplementary_data?.related_ids?.order_id, 100);
    // deno-lint-ignore no-explicit-any
    let order: any = {};
    if (/^[A-Z0-9]+$/.test(orderId)) {
      const res = await fetch(`${API}/v2/checkout/orders/${orderId}`, { headers: { "Authorization": "Bearer " + access } });
      if (res.ok) order = await res.json();
    }
    const unit = order.purchase_units?.[0] ?? {};
    const itemName = clean(unit.items?.[0]?.name ?? unit.description, 127);
    let product: { id: string; title: string } | null = null;
    if (itemName) {
      for (const column of ["paypal_item_name", "title"]) {
        const { data } = await sb.from("products").select("id,title").eq(column, itemName).limit(1).maybeSingle();
        if (data) { product = data; break; }
      }
    }
    const payer = order.payer ?? {};
    const a = unit.shipping?.address ?? {};
    const name = clean(unit.shipping?.name?.full_name ?? [payer.name?.given_name, payer.name?.surname].filter(Boolean).join(" "), 200);
    const result = await createOrder(sb, {
      source: "paypal",
      externalId: captureId,
      productId: product?.id ?? null,
      title: product?.title ?? (itemName || "Annastalgia order"),
      amountCents: Math.round(Number(capture.amount?.value) * 100) || 0,
      currency: clean(capture.amount?.currency_code, 8) || "usd",
      name,
      email: clean(payer.email_address, 254),
      shipping: {
        name, line1: clean(a.address_line_1, 200), line2: clean(a.address_line_2, 200), city: clean(a.admin_area_2, 100),
        state: clean(a.admin_area_1, 100), postal: clean(a.postal_code, 30), country: clean(a.country_code, 10),
      },
      attention: product ? "" : "Could not match this PayPal payment to a product. Set the product's PayPal item name to match.",
    });
    if (!result.ok) {
      await sb.from("webhook_events").delete().eq("id", "paypal:" + captureId);
      return json(null, 500, { error: "server" });
    }
    return json(null, 200, { ok: true });
  } catch {
    return json(null, 500, { error: "server" });
  }
});
