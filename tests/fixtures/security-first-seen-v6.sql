-- Frozen legacy schema: intentionally independent of current migration constants.
PRAGMA application_id=1096045382;
PRAGMA user_version=3;
CREATE TABLE state(id INTEGER PRIMARY KEY CHECK(id=1),instance TEXT NOT NULL,owner TEXT NOT NULL,retention_days INTEGER NOT NULL,created INTEGER NOT NULL,last_clock INTEGER NOT NULL,generation INTEGER NOT NULL,gap_at INTEGER,gap_from INTEGER,gap_to INTEGER,last_sequence INTEGER NOT NULL,entries_count INTEGER NOT NULL,entries_bytes INTEGER NOT NULL,namespaces_count INTEGER NOT NULL,namespaces_bytes INTEGER NOT NULL);
CREATE TABLE namespaces(key TEXT PRIMARY KEY,created INTEGER NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL);
CREATE TABLE entries(key TEXT PRIMARY KEY,namespace TEXT NOT NULL REFERENCES namespaces(key),updated INTEGER NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL);
CREATE INDEX entries_age ON entries(updated,key);
CREATE INDEX entries_scope ON entries(namespace,updated,key);
CREATE TABLE receipt(id INTEGER PRIMARY KEY CHECK(id=1),sequence INTEGER NOT NULL,fingerprint TEXT NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL,committed_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE maintenance(id INTEGER PRIMARY KEY CHECK(id=1),cursor_created INTEGER,cursor_key TEXT);
INSERT INTO maintenance VALUES(1,NULL,NULL);
CREATE INDEX namespaces_age ON namespaces(created,key);
CREATE TABLE copy_state(id INTEGER PRIMARY KEY CHECK(id=1),rows INTEGER NOT NULL);
INSERT INTO copy_state VALUES(1,1);
CREATE TABLE copy_windows(namespace TEXT NOT NULL REFERENCES namespaces(key),from_ms INTEGER NOT NULL,generation INTEGER NOT NULL,represented INTEGER NOT NULL,unknown INTEGER NOT NULL,last_sequence INTEGER NOT NULL,interrupted INTEGER NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(namespace,from_ms));
CREATE INDEX copy_windows_age ON copy_windows(from_ms,namespace);

-- Frozen schema4 window projection; no current production constants imported.
PRAGMA user_version=4;UPDATE copy_state SET rows=0;
CREATE TABLE window_state(id INTEGER PRIMARY KEY CHECK(id=1),rows INTEGER NOT NULL,bytes INTEGER NOT NULL,streak_rows INTEGER NOT NULL,streak_bytes INTEGER NOT NULL,unweighted_from INTEGER,unweighted_to INTEGER);INSERT INTO window_state VALUES(1,0,0,0,0,NULL,NULL);
CREATE TABLE window_seals(namespace TEXT NOT NULL REFERENCES namespaces(key),from_ms INTEGER NOT NULL,generation INTEGER NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(namespace,from_ms));CREATE INDEX window_seals_age ON window_seals(from_ms,namespace);
CREATE TABLE window_streaks(namespace TEXT PRIMARY KEY REFERENCES namespaces(key),last_to INTEGER NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL);CREATE INDEX window_streaks_age ON window_streaks(last_to,namespace);

-- Frozen schema5 recovery tables, no production DDL imports.
CREATE TABLE recovery_state(id INTEGER PRIMARY KEY CHECK(id=1),next_id INTEGER NOT NULL,rows INTEGER NOT NULL,bytes INTEGER NOT NULL,evicted INTEGER NOT NULL);INSERT INTO recovery_state VALUES(1,1,0,0,0);CREATE TABLE recovery_items(id INTEGER PRIMARY KEY,token TEXT NOT NULL,created_at INTEGER NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL);CREATE UNIQUE INDEX recovery_token ON recovery_items(token);CREATE INDEX recovery_age ON recovery_items(created_at,id);PRAGMA user_version=5;

CREATE TABLE novelty_state(id INTEGER PRIMARY KEY CHECK(id=1),rows INTEGER NOT NULL,bytes INTEGER NOT NULL,expired INTEGER NOT NULL);INSERT INTO novelty_state VALUES(1,0,0,0);CREATE TABLE novelty_pending(key TEXT PRIMARY KEY,namespace TEXT NOT NULL REFERENCES namespaces(key),from_ms INTEGER NOT NULL,created_at INTEGER NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL);CREATE INDEX novelty_age ON novelty_pending(created_at,key);CREATE INDEX novelty_window ON novelty_pending(namespace,from_ms,key);
PRAGMA user_version=6;
