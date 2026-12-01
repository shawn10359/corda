-- Signed-in investors who are not eligible yet and asked to hear when Corda reaches them
CREATE TABLE waitlist_signup (
    did privy_did PRIMARY KEY REFERENCES investor,
    email email_address NOT NULL,
    source TEXT NOT NULL CHECK (source ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(source) <= 64),
    consent_version TEXT NOT NULL CHECK (length(btrim(consent_version)) > 0
                                         AND length(consent_version) <= 64),
    consented_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    signed_up_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- investor-backend upserts directly: ON CONFLICT DO UPDATE needs SELECT on the conflict columns.
GRANT SELECT, INSERT ON waitlist_signup TO records_investor;
GRANT UPDATE (email, consent_version, consented_at) ON waitlist_signup TO records_investor;
