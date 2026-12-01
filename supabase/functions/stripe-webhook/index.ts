// Stripe calls this when a checkout completes. The signature is verified before anything is trusted.
import { clean, createOrder, db, hmacHex, json, timingSafeEqual } from "../_shared/util.ts";

const SECRET = Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "";
const TOLERANCE_SECONDS = 300;

async function verified(raw: string, header: string): Promise<boolean> {
  if (!SECRET) return false;
  const parts = header.split(",").map((p) => p.trim().split("="));
  const t = parts.find(([k]) => k === "t")?.[1] ?? "";
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v ?? "");
  if (!/^\d+$/.test(t) || !sigs.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE_SECONDS) return false; // replay protection
  const expected = await hmacHex(SECRET, `${t}.${raw}`);
  return sigs.some((s) => timingSafeEqual(s, expected));
}

// deno-lint-ignore no-explicit-any
function address(a: any, name: string): Record<string, string> {
  return {
    name: clean(name, 200),
    line1: clean(a?.line1, 200), line2: clean(a?.line2, 200), city: clean(a?.city, 100),
    state: clean(a?.state, 100), postal: clean(a?.postal_code, 30), country: clean(a?.country, 10),
  };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(null, 405, { error: "method" });
  const raw = await req.text();
  if (raw.length > 500_000 || !(await verified(raw, req.headers.get("stripe-signature") ?? ""))) {
    return json(null, 400, { error: "signature" });
  }
  try {
    const event = JSON.parse(raw);
    const paidNow = event.type === "checkout.session.completed" && event.data?.object?.payment_status === "paid";
    const paidLater = event.type === "checkout.session.async_payment_succeeded";
    if (!paidNow && !paidLater) return json(null, 200, { ignored: true });

    const sb = db();
    const s = event.data.object;
    const sessionId = clean(s.id, 200);
    // Idempotency: Stripe retries deliveries, so each session is recorded once.
    const { error: seen } = await sb.from("webhook_events").insert({ id: "stripe:" + sessionId, source: "stripe" });
    if (seen) return json(null, seen.code === "23505" ? 200 : 500, { duplicate: true });

    const linkId = clean(s.payment_link, 100);
    let product: { id: string; title: string } | null = null;
    if (linkId) {
      const { data } = await sb.from("products").select("id,title").eq("stripe_payment_link_id", linkId).maybeSingle();
      product = data;
    }
    const customer = s.customer_details ?? {};
    const ship = s.collected_information?.shipping_details ?? s.shipping_details ?? null;
    const result = await createOrder(sb, {
      source: "stripe",
      externalId: sessionId,
      productId: product?.id ?? null,
      title: product?.title ?? "Annastalgia order",
      amountCents: Number(s.amount_total) || 0,
      currency: clean(s.currency, 8) || "usd",
      name: clean(customer.name, 200),
      email: clean(customer.email, 254),
      shipping: address(ship?.address ?? customer.address, clean(ship?.name ?? customer.name, 200)),
      attention: product ? "" : "Could not match this payment to a product. Check the product's Stripe payment link ID.",
    });
    if (!result.ok) {
      await sb.from("webhook_events").delete().eq("id", "stripe:" + sessionId); // let Stripe retry
      return json(null, 500, { error: "server" });
    }
    return json(null, 200, { ok: true });
  } catch {
    return json(null, 500, { error: "server" });
  }
});
