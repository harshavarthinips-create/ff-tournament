CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE admins(id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'admin', created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE teams(
 id SERIAL PRIMARY KEY, reg_id TEXT UNIQUE NOT NULL,
 team_name TEXT NOT NULL, leader_name TEXT NOT NULL, leader_mobile TEXT NOT NULL,
 player_count INT NOT NULL CHECK (player_count IN (3,4)),
 amount_paise INT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
 payment_status TEXT NOT NULL DEFAULT 'created', created_at TIMESTAMPTZ DEFAULT now());
CREATE UNIQUE INDEX uq_team_name ON teams(lower(team_name));
CREATE TABLE players(
 id SERIAL PRIMARY KEY, team_id INT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
 name TEXT NOT NULL, ff_uid TEXT NOT NULL UNIQUE, ign TEXT NOT NULL);
CREATE TABLE payments(
 id SERIAL PRIMARY KEY, team_id INT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
 order_id TEXT UNIQUE NOT NULL, payment_id TEXT UNIQUE, amount_paise INT NOT NULL,
 status TEXT NOT NULL DEFAULT 'created', created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE session(sid varchar PRIMARY KEY, sess json NOT NULL, expire timestamp(6) NOT NULL);
