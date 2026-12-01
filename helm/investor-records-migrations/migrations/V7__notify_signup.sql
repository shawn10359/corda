CREATE DOMAIN email_address AS VARCHAR(254) CHECK (
    VALUE = lower(btrim(VALUE))
    AND VALUE ~ '^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$'
    AND position('@' IN VALUE) <= 65
);

CREATE TABLE notify_signup (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email email_address NOT NULL,
    upcoming_vault TEXT NOT NULL CHECK (upcoming_vault ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
                                        AND length(upcoming_vault) <= 64),
    -- The wording the person most recently agreed to, and when.
    consent_version TEXT NOT NULL CHECK (length(btrim(consent_version)) > 0
                                         AND length(consent_version) <= 64),
    consented_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    signed_up_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (email, upcoming_vault)
);

-- investor-backend upserts directly: ON CONFLICT DO UPDATE needs SELECT on the conflict columns.
GRANT SELECT, INSERT ON notify_signup TO records_investor;
GRANT UPDATE (consent_version, consented_at) ON notify_signup TO records_investor;
