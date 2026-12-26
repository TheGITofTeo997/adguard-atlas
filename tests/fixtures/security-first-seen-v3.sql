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
