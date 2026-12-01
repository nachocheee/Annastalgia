// Backend connection. Filled in by tools/configure.py (see README → Backend setup).
// Both values are designed to be public: the key only grants what the database's
// row-level security allows (reading published products and site settings).
// NEVER put the service_role key, Stripe, PayPal or Resend secrets in this file.
window.ANNA_CONFIG = Object.freeze({
  supabaseUrl: 'https://mioqdnethvcamxkyohgx.supabase.co',
  supabaseKey: 'sb_publishable_43b2U0lMOn2zyKXbFzrwLA_hhgs2v9G'
});
