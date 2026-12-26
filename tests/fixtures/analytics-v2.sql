-- Frozen fixture emitted by Atlas 1.1.0-m0.6, schema v2. Synthetic data only.
PRAGMA foreign_keys=ON;
CREATE TABLE checkpoints (
        instance TEXT PRIMARY KEY, state TEXT NOT NULL
      );
INSERT INTO checkpoints VALUES ('default','{"watermark":null,"coverage":"fixture","scan":{"cursor":"2026-11-27T11:59:59.000000001Z","pages":1}}');
CREATE TABLE scan_counts (
        instance TEXT NOT NULL, fingerprint TEXT NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY(instance, fingerprint)
      );
INSERT INTO scan_counts VALUES ('default','80491691211032ec9efb5a6465cef89a9178df229b93624372764db970453c2f',2);
INSERT INTO scan_counts VALUES ('default','eeda4adcd02cc38deca7276d53a25c859f8888b3171b2ec50a437e6dff710678',1);
INSERT INTO scan_counts VALUES ('default','bd2d58acaf94d1d44859579447689f14e04544e54334980da07eb906e0f59c50',1);
INSERT INTO scan_counts VALUES ('default','309bda932f0d290a9682f4738b92e0d79caa6662215e4f75d9e5aba185967218',1);
INSERT INTO scan_counts VALUES ('default','c6d3f769c51d89f765cb661ea4bacad06fa8c47d522a5dff0f87869134069642',1);
INSERT INTO scan_counts VALUES ('default','e68433c799093090f471c66f1dcbc1f6d7795c7fd391d81e60808105770b1ef8',1);
INSERT INTO scan_counts VALUES ('default','b97656e5b76b28b5af4e22eb030fe9645747109326b191da001b1d0f4cfb5557',1);
CREATE TABLE dns_events (
        id INTEGER PRIMARY KEY, instance TEXT NOT NULL, fingerprint TEXT NOT NULL,
        occurrence INTEGER NOT NULL, timestamp_ms INTEGER NOT NULL,
        payload TEXT NOT NULL, enriched INTEGER NOT NULL DEFAULT 0,
        UNIQUE(instance, fingerprint, occurrence)
      );
INSERT INTO dns_events VALUES (1,'default','80491691211032ec9efb5a6465cef89a9178df229b93624372764db970453c2f',1,1795780800123,'{"timestamp":"2026-11-27T12:00:00.123Z","timestampRaw":"2026-11-27T12:00:00.123456789Z","client":"192.168.1.2","domain":"notfilteredwhitelist.example","type":"A","status":"NOERROR","elapsed":"10.00","answer":["1.1.1.1","8.8.8.8"],"cname":null,"upstream":"https://fixture.invalid/dns-query","upstreamElapsed":8.5,"cached":false,"filtered":true,"reason":"NotFilteredWhiteList"}',1);
INSERT INTO dns_events VALUES (2,'default','80491691211032ec9efb5a6465cef89a9178df229b93624372764db970453c2f',2,1795780800123,'{"timestamp":"2026-11-27T12:00:00.123Z","timestampRaw":"2026-11-27T12:00:00.123456789Z","client":"192.168.1.2","domain":"notfilteredwhitelist.example","type":"A","status":"NOERROR","elapsed":"10.00","answer":["1.1.1.1","8.8.8.8"],"cname":null,"upstream":"https://fixture.invalid/dns-query","upstreamElapsed":8.5,"cached":false,"filtered":true,"reason":"NotFilteredWhiteList"}',1);
INSERT INTO dns_events VALUES (3,'default','eeda4adcd02cc38deca7276d53a25c859f8888b3171b2ec50a437e6dff710678',1,1795780800123,'{"timestamp":"2026-11-27T12:00:00.123Z","timestampRaw":"2026-11-27T12:00:00.123456789Z","client":"192.168.1.2","domain":"rewrite.example","type":"A","status":"NOERROR","elapsed":"10.00","answer":["1.1.1.1","8.8.8.8"],"cname":null,"upstream":"https://fixture.invalid/dns-query","upstreamElapsed":8.5,"cached":false,"filtered":true,"reason":"Rewrite"}',1);
INSERT INTO dns_events VALUES (4,'default','bd2d58acaf94d1d44859579447689f14e04544e54334980da07eb906e0f59c50',1,1795780800123,'{"timestamp":"2026-11-27T12:00:00.123Z","timestampRaw":"2026-11-27T12:00:00.123456789Z","client":"192.168.1.2","domain":"filteredblacklist.example","type":"A","status":"NOERROR","elapsed":"10.00","answer":["1.1.1.1","8.8.8.8"],"cname":null,"upstream":"https://fixture.invalid/dns-query","upstreamElapsed":8.5,"cached":false,"filtered":true,"reason":"FilteredBlackList"}',1);
INSERT INTO dns_events VALUES (5,'default','309bda932f0d290a9682f4738b92e0d79caa6662215e4f75d9e5aba185967218',1,1795780800123,'{"timestamp":"2026-11-27T12:00:00.123Z","timestampRaw":"2026-11-27T12:00:00.123456789Z","client":"192.168.1.2","domain":"notfilterednotfound.example","type":"A","status":"NOERROR","elapsed":"10.00","answer":["1.1.1.1","8.8.8.8"],"cname":null,"upstream":"https://fixture.invalid/dns-query","upstreamElapsed":8.5,"cached":false,"filtered":false,"reason":"NotFilteredNotFound"}',1);
INSERT INTO dns_events VALUES (6,'default','c6d3f769c51d89f765cb661ea4bacad06fa8c47d522a5dff0f87869134069642',1,1795780800123,'{"timestamp":"2026-11-27T12:00:00.123Z","timestampRaw":"2026-11-27T12:00:00.123456789Z","client":"192.168.1.2","domain":"rewriterule.example","type":"A","status":"NOERROR","elapsed":"10.00","answer":["1.1.1.1","8.8.8.8"],"cname":null,"upstream":"https://fixture.invalid/dns-query","upstreamElapsed":8.5,"cached":false,"filtered":true,"reason":"RewriteRule"}',0);
INSERT INTO dns_events VALUES (7,'default','e68433c799093090f471c66f1dcbc1f6d7795c7fd391d81e60808105770b1ef8',1,1795780800123,'{"timestamp":"2026-11-27T12:00:00.123Z","timestampRaw":"2026-11-27T12:00:00.123456789Z","client":"192.168.1.2","domain":"futurereason.example","type":"A","status":"NOERROR","elapsed":"10.00","answer":["1.1.1.1","8.8.8.8"],"cname":null,"upstream":"https://fixture.invalid/dns-query","upstreamElapsed":8.5,"cached":false,"filtered":true,"reason":"FutureReason"}',1);
INSERT INTO dns_events VALUES (8,'default','b97656e5b76b28b5af4e22eb030fe9645747109326b191da001b1d0f4cfb5557',1,1795176000123,'{"timestamp":"2026-11-20T12:00:00.123Z","timestampRaw":"2026-11-20T12:00:00.123456789Z","client":"192.168.1.2","domain":"rewriteetchosts.example","type":"A","status":"NOERROR","elapsed":"10.00","answer":["1.1.1.1","8.8.8.8"],"cname":null,"upstream":"https://fixture.invalid/dns-query","upstreamElapsed":8.5,"cached":false,"filtered":true,"reason":"RewriteEtcHosts"}',1);
CREATE TABLE dns_answers (
            event_id INTEGER NOT NULL REFERENCES dns_events(id) ON DELETE CASCADE,
            ip TEXT NOT NULL, provenance TEXT NOT NULL, destination TEXT,
            PRIMARY KEY(event_id,ip,provenance)
          );
INSERT INTO dns_answers VALUES (1,'1.1.1.1','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (1,'8.8.8.8','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (2,'1.1.1.1','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (2,'8.8.8.8','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (3,'1.1.1.1','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (3,'8.8.8.8','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (4,'1.1.1.1','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (4,'8.8.8.8','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (5,'1.1.1.1','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (5,'8.8.8.8','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (7,'1.1.1.1','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (7,'8.8.8.8','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (8,'1.1.1.1','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (8,'8.8.8.8','observed','{"country":"Italy"}');
INSERT INTO dns_answers VALUES (3,'9.9.9.9','inferred','{"country":"Canada"}');
CREATE TABLE query_rollups (
            minute INTEGER NOT NULL, instance TEXT NOT NULL, queries INTEGER NOT NULL,
            blocked INTEGER NOT NULL, nxdomain INTEGER NOT NULL, cached INTEGER NOT NULL,
            PRIMARY KEY(minute,instance)
          );
INSERT INTO query_rollups VALUES (29929680,'default',7,6,0,0);
INSERT INTO query_rollups VALUES (29918160,'default',5,3,0,0);
CREATE TABLE country_rollups (
            minute INTEGER NOT NULL, instance TEXT NOT NULL, country TEXT NOT NULL,
            hits INTEGER NOT NULL, PRIMARY KEY(minute,instance,country)
          );
INSERT INTO country_rollups VALUES (29929680,'default','Italy',1);
CREATE INDEX events_time ON dns_events(instance,timestamp_ms,id);
CREATE INDEX events_pending ON dns_events(enriched,id);
CREATE INDEX events_retention ON dns_events(timestamp_ms,id);
PRAGMA user_version=2;
