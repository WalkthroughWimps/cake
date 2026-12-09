-- Generated from a fresh local SQLite schema by cloudflare/generate-schema.mjs.
-- Schema only: no customer records, sessions, credentials, or provider state.
-- This is D1 port preparation, not a deployable Worker or a data migration.

CREATE TABLE orders (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL, reply TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 0);

CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL);

CREATE TABLE limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, until INTEGER NOT NULL);

CREATE TABLE history (id INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), created_at TEXT NOT NULL, status TEXT NOT NULL, reply TEXT NOT NULL);

CREATE TABLE submissions (key TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, receipt TEXT NOT NULL, until INTEGER NOT NULL);

CREATE TABLE menu_entries (id TEXT NOT NULL, group_name TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(id,group_name));

CREATE TABLE menu_version (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);

CREATE TABLE site_content (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, payload TEXT NOT NULL);

CREATE TABLE order_email_config(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,payload TEXT NOT NULL,checked_until INTEGER NOT NULL);

CREATE TABLE order_email_days(date TEXT PRIMARY KEY,payload TEXT NOT NULL);

CREATE TABLE order_email_jobs(id TEXT PRIMARY KEY,dedupe TEXT UNIQUE,created INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL,message TEXT NOT NULL DEFAULT '',provider_id TEXT);

CREATE TABLE order_email_job_orders(job_id TEXT NOT NULL REFERENCES order_email_jobs(id),order_id TEXT NOT NULL REFERENCES orders(id),PRIMARY KEY(job_id,order_id));

CREATE TABLE order_email_sent(order_id TEXT PRIMARY KEY REFERENCES orders(id),sent_at INTEGER NOT NULL);

CREATE TABLE response_settings(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,payload TEXT NOT NULL);

CREATE TABLE response_drafts(id TEXT PRIMARY KEY,order_id TEXT NOT NULL REFERENCES orders(id),order_revision INTEGER NOT NULL,revision INTEGER NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,payload TEXT NOT NULL,job_id TEXT);

CREATE TABLE response_routes(token_hash TEXT PRIMARY KEY,kind TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,payload TEXT NOT NULL);

CREATE TABLE response_inbound(id TEXT PRIMARY KEY,created INTEGER NOT NULL,state TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL,message TEXT NOT NULL DEFAULT '');

CREATE TABLE response_conversation(id TEXT PRIMARY KEY,order_id TEXT NOT NULL REFERENCES orders(id),created INTEGER NOT NULL,sender TEXT NOT NULL,body TEXT NOT NULL);
