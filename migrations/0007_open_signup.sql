-- Open sign-up (docs/design/open-signup.md, docs/adr/0010-open-signup.md).

-- 1: the person created their own account (MINUTECA_SIGNUP=open); 0: an admin added them, or they
-- are in MINUTECA_ADMIN_EMAILS. Hosted keys may treat the two groups differently.
ALTER TABLE users ADD COLUMN signup INTEGER NOT NULL DEFAULT 0;

-- Which hosted allowance paid for a transcription (only when key_source = 'hosted'). The ledger has
-- no foreign key, so a deleted account's minutes still count against its pool this month.
ALTER TABLE usage ADD COLUMN pool TEXT;
UPDATE usage SET pool = 'members' WHERE key_source = 'hosted';
CREATE INDEX usage_pool ON usage(month, pool);

-- Sign-in codes: the same email carries a link and a short code (for when the email is read on
-- another device). Only a hash is stored, salted with the link's own hash; wrong tries are counted.
ALTER TABLE login_tokens ADD COLUMN code_hash TEXT;
ALTER TABLE login_tokens ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
CREATE INDEX login_tokens_email ON login_tokens(email, client, expires_at);
