// Public endpoint: a visitor submits a commission request.
import {
  allow, body, browserGate, clean, cleanMulti, clientIp, codeHash, db, isEmail, json,
  limiterKey, newCode, notifyAdmin, readJson, sendEmail, SITE_ORIGIN, trackBlurb,
} from "../_shared/util.ts";

const KINDS = ["Painting", "Drawing", "Clothing", "Something else"];
const BUDGETS = ["", "Under $50", "$50 – $150", "$150 – $300", "$300+"];

Deno.serve(async (req) => {
  const gate = browserGate(req);
  if (gate) return gate;
  try {
    const sb = db();
    // Limits: 3 per hour per visitor, 60 per hour for the whole site.
    if (!(await allow(sb, await limiterKey("commission-ip", clientIp(req)), 3, 3600)) ||
        !(await allow(sb, "commission-all", 60, 3600))) {
      return json(req, 429, { error: "rate" });
    }
    const input = await readJson(req);
    if (!input) return json(req, 400, { error: "invalid" });
    if (clean(input._gotcha, 50)) return json(req, 200, { ok: true }); // bot trap: pretend success

    const name = clean(input.name, 80);
    const email = clean(input.email, 254);
    const kind = clean(input.type, 40);
    const budget = clean(input.budget, 40);
    const details = cleanMulti(input.details, 3000);
    if (!name || !isEmail(email) || !KINDS.includes(kind) || !BUDGETS.includes(budget) || details.length < 10) {
      return json(req, 400, { error: "invalid" });
    }
    // At most 3 requests per day per email address.
    if (!(await allow(sb, await limiterKey("commission-email", email), 3, 86400))) {
      return json(req, 429, { error: "rate" });
    }

    const { data: settings } = await sb.from("site_settings").select("commissions_open").single();
    if (!settings?.commissions_open) return json(req, 409, { error: "closed" });

    const code = newCode();
    const { error } = await sb.from("commissions").insert({
      name, email, kind, budget, details, code_hash: await codeHash(code),
    });
    if (error) return json(req, 500, { error: "server" });

    await sendEmail(sb, {
      to: email,
      kind: "commission-received",
      subject: "I got your commission request",
      text: body(
        `Hi ${name},`,
        `Thank you for your ${kind.toLowerCase()} commission request. I review every request personally and will email you soon to let you know whether I can take it on.`,
        trackBlurb(code),
      ),
    });
    await notifyAdmin(
      sb,
      `New commission request from ${name}`,
      `${name} <${email}> requested: ${kind}\nBudget: ${budget || "not given"}\n\n${details}\n\nAccept or decline: ${SITE_ORIGIN}/admin.html`,
      email,
    );
    return json(req, 200, { ok: true });
  } catch {
    return json(req, 500, { error: "server" });
  }
});
