-- Runs once, when the Postgres volume is created: a role and a database per app, each owned by its own
-- non-superuser role. ShipScope's role must never bypass Row-Level Security (its tenant isolation).
-- Passwords come from the environment (psql 15+ \getenv), never from this file.
\set ON_ERROR_STOP on

\getenv keycloak_password KEYCLOAK_DB_PASSWORD
\getenv identity_password IDENTITY_DB_PASSWORD
\getenv shipscope_password SHIPSCOPE_DB_PASSWORD

CREATE ROLE keycloak LOGIN NOSUPERUSER PASSWORD :'keycloak_password';
CREATE DATABASE keycloak OWNER keycloak;

CREATE ROLE identity LOGIN NOSUPERUSER PASSWORD :'identity_password';
CREATE DATABASE identity OWNER identity;

CREATE ROLE shipscope_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'shipscope_password';
CREATE DATABASE shipscope OWNER shipscope_app;
