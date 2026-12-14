-- A role and a database per app, each owned by its own non-superuser role. ShipScope's and DI Definition's roles
-- never bypass Row-Level Security (tenant isolation). Passwords come from the environment (psql 15+ \getenv), never
-- from this file.
--
-- Runs by itself once, when the Postgres volume is created; scripts/db-init.sh runs it again on a running database
-- after an app is added. Idempotent: an existing role or database is left as it is (its password too).
\set ON_ERROR_STOP on

\getenv keycloak_password KEYCLOAK_DB_PASSWORD
\getenv identity_password IDENTITY_DB_PASSWORD
\getenv shipscope_password SHIPSCOPE_DB_PASSWORD
\getenv definition_password DEFINITION_DB_PASSWORD
\getenv release_control_password RELEASE_CONTROL_DB_PASSWORD
\getenv quality_password QUALITY_DB_PASSWORD

SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD %L', role, password)
FROM (VALUES
    ('keycloak', :'keycloak_password'),
    ('identity', :'identity_password'),
    ('shipscope_app', :'shipscope_password'),
    ('definition', :'definition_password'),
    ('release_control', :'release_control_password'),
    ('quality', :'quality_password')
) AS wanted(role, password)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = wanted.role)
\gexec

SELECT format('CREATE DATABASE %I OWNER %I', db, owner)
FROM (VALUES
    ('keycloak', 'keycloak'),
    ('identity', 'identity'),
    ('shipscope', 'shipscope_app'),
    ('definition', 'definition'),
    ('release_control', 'release_control'),
    ('quality', 'quality')
) AS wanted(db, owner)
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = wanted.db)
\gexec
