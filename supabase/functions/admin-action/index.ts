// Admin-only endpoint: every change that touches customer data or sends email goes through here.
// Requires a signed-in admin whose session passed two-factor (aal2).
import {
  allow, body, browserGate, clean, cleanMulti, codeHash, COMMISSION_STAGES, createOrder, db, intIn, isEmail, isUuid,
  json, money, newCode, ORDER_STAGES, readJson, sendEmail, shippingUrl, trackBlurb,
} from "../_shared/util.ts";

function claims(token: string): Record<string, unknown> {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "=")));
  } catch {
    return {};
  }
}

Deno.serve(async (req) => {
  const gate = browserGate(req);
  if (gate) return gate;
  try {
    const sb = db();
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: auth, error: authError } = await sb.auth.getUser(token); // validates the token with Supabase Auth
    const user = auth?.user;
    if (authError || !user) return json(req, 401, { error: "auth" });
    if (claims(token).aal !== "aal2") return json(req, 403, { error: "mfa" });
    const { data: admin } = await sb.from("admins").select("user_id").eq("user_id", user.id).maybeSingle();
    if (!admin) return json(req, 403, { error: "forbidden" });
    if (!(await allow(sb, "admin:" + user.id, 120, 60))) return json(req, 429, { error: "rate" });

    const input = await readJson(req);
    if (!input) return json(req, 400, { error: "invalid" });
    const action = clean(input.action, 40);
    const now = new Date().toISOString();

    if (action === "commission.decide") {
      if (!isUuid(input.id) || typeof input.accept !== "boolean") return json(req, 400, { error: "invalid" });
      const message = cleanMulti(input.message, 1000);
      const quote = input.quoteCents == null ? null : intIn(input.quoteCents, 0, 100_000_00);
      const { data: c } = await sb.from("commissions")
        .update({ status: input.accept ? "accepted" : "declined", stage: 0, public_note: message, quote_cents: quote, decided_at: now, updated_at: now })
        .eq("id", input.id).eq("status", "pending") // only a pending request can be decided
        .select("name,email,kind").maybeSingle();
      if (!c) return json(req, 409, { error: "not_pending" });
      await sendEmail(sb, {
        to: c.email,
        kind: input.accept ? "commission-accepted" : "commission-declined",
        subject: input.accept ? "Your commission request was accepted" : "About your commission request",
        text: input.accept
          ? body(`Hi ${c.name},`, `Good news — I'd love to take on your ${c.kind.toLowerCase()} commission.`,
              quote != null ? `Quote: ${money(quote)}` : "", message,
              "You can follow progress with the tracking code from my first email. Just reply to this email with any questions.")
          : body(`Hi ${c.name},`, `Thank you for thinking of me for your ${c.kind.toLowerCase()} commission. Unfortunately I'm not able to take this one on.`, message),
      });
      return json(req, 200, { ok: true });
    }

    if (action === "commission.update") {
      const stage = intIn(input.stage, 0, 4);
      if (!isUuid(input.id) || stage === null) return json(req, 400, { error: "invalid" });
      const note = cleanMulti(input.note, 1000);
      const { data: c } = await sb.from("commissions")
        .update({ stage, public_note: note, updated_at: now }).eq("id", input.id).eq("status", "accepted")
        .select("name,email,kind").maybeSingle();
      if (!c) return json(req, 409, { error: "not_accepted" });
      if (input.notify === true) {
        await sendEmail(sb, {
          to: c.email, kind: "commission-update", subject: "Commission update: " + COMMISSION_STAGES[stage],
          text: body(`Hi ${c.name},`, `Your ${c.kind.toLowerCase()} commission is now at: ${COMMISSION_STAGES[stage]}.`, note),
        });
      }
      return json(req, 200, { ok: true });
    }

    if (action === "commission.cancel") {
      if (!isUuid(input.id)) return json(req, 400, { error: "invalid" });
      const { data: c } = await sb.from("commissions").update({ status: "cancelled", updated_at: now })
        .eq("id", input.id).in("status", ["pending", "accepted"]).select("id").maybeSingle();
      return c ? json(req, 200, { ok: true }) : json(req, 409, { error: "state" });
    }

    if (action === "order.update") {
      const stage = intIn(input.stage, 0, 3);
      if (!isUuid(input.id) || stage === null) return json(req, 400, { error: "invalid" });
      const note = cleanMulti(input.note, 1000);
      const link = shippingUrl(input.shippingLink);
      if (clean(input.shippingLink, 500) && !link) return json(req, 400, { error: "shipping_link" });
      const patch: Record<string, unknown> = { stage, public_note: note, shipping_link: link, updated_at: now };
      if (input.clearAttention === true) { patch.needs_attention = false; patch.attention_reason = ""; }
      const { data: o } = await sb.from("orders").update(patch).eq("id", input.id)
        .select("title,customer_name,customer_email").maybeSingle();
      if (!o) return json(req, 404, { error: "not_found" });
      if (input.notify === true && isEmail(o.customer_email)) {
        await sendEmail(sb, {
          to: o.customer_email, kind: "order-update", subject: `Order update: ${ORDER_STAGES[stage]}`,
          text: body(`Hi ${o.customer_name || "there"},`, `Your order "${o.title}" is now: ${ORDER_STAGES[stage]}.`,
            link ? `Track the package: ${link}` : "", note),
        });
      }
      return json(req, 200, { ok: true });
    }

    if (action === "order.create") {
      const title = clean(input.title, 200);
      const email = clean(input.email, 254);
      const amount = intIn(input.amountCents, 0, 100_000_00);
      const productId = clean(input.productId, 60);
      if (!title || amount === null || (email && !isEmail(email)) || (productId && !/^[a-z0-9-]{1,60}$/.test(productId))) {
        return json(req, 400, { error: "invalid" });
      }
      const result = await createOrder(sb, {
        source: input.source === "paypal" ? "paypal" : "manual", externalId: null, productId: productId || null,
        title, amountCents: amount, currency: "usd", name: clean(input.name, 200), email, shipping: {},
      });
      return result.ok ? json(req, 200, { ok: true }) : json(req, 500, { error: "server" });
    }

    if (action === "code.reissue") {
      const table = input.kind === "commission" ? "commissions" : input.kind === "order" ? "orders" : "";
      if (!table || !isUuid(input.id)) return json(req, 400, { error: "invalid" });
      const code = newCode();
      const cols = table === "orders" ? "customer_email,customer_name" : "email,name";
      const { data: row } = await sb.from(table).update({ code_hash: await codeHash(code) }).eq("id", input.id).select(cols).maybeSingle();
      if (!row) return json(req, 404, { error: "not_found" });
      // deno-lint-ignore no-explicit-any
      const r = row as any;
      const to = r.customer_email ?? r.email ?? "";
      if (!isEmail(to)) return json(req, 409, { error: "no_email" });
      await sendEmail(sb, {
        to, kind: "code-reissue", subject: "Your new Annastalgia tracking code",
        text: body(`Hi ${r.customer_name ?? r.name ?? "there"},`, "Here is a fresh tracking code. Your old code no longer works.", trackBlurb(code)),
      });
      return json(req, 200, { ok: true });
    }

    return json(req, 400, { error: "unknown_action" });
  } catch {
    return json(req, 500, { error: "server" });
  }
});
