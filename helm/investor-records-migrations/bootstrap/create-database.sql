-- Run by psql against the server's maintenance database before Flyway, so the database and the
-- roles V1 grants to exist. Safe to re-run. The roles are NOLOGIN; the services connect as the
-- server admin.
SELECT format('CREATE DATABASE %I', :'db')
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'db')
\gexec

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'records_investor') THEN
        CREATE ROLE records_investor NOLOGIN;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'records_curator') THEN
        CREATE ROLE records_curator NOLOGIN;
    END IF;
END
$$;
