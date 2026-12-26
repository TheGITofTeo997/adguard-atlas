# Roadmap Raspberry Pi-first · revisione 2.0

Checkpoint M2A · SEC-06 profilo locale in lettura su finestre finalizzate verificato con 102 prove seriali. Persistenza e collegamento al runtime aperti. Gate M0 aperto.

Matrice iniziale sullo snapshot del 27 novembre 2026, riconciliata per M1 il 13 dicembre 2026 in [M1-COVERAGE.md](M1-COVERAGE.md). Gli esiti indicano copertura del codice e lavoro residuo. Il gate M0 è aperto. Sequenza M0 → M1 → M2 → M2A → M3 → M4 → M5.

| ID | Requisito | Milestone | Priorità | Stato | Dipendenza e verifica principale |
| --- | --- | --- | --- | --- | --- |
| FND-01 | Collector | M0 | P0 | Parziale: continuous opt-in headless con batching e profili; default finale al gate | API AdGuard e storage; restart, overlap, burst, outage |
| FND-02 | Integrità e cursor | M0 | P0 | Parziale: checkpoint, identità compatibile e normalizzazione v3; confini upstream da verificare | API AdGuard e storage; restart, overlap, burst, outage |
| FND-03 | Catch-up e gap | M0 | P0 | Parziale: scan riprendibile e catch-up 1 h; copertura reale da verificare | API AdGuard e storage; restart, overlap, burst, outage |
| FND-04 | Resilienza | M0 | P0 | Parziale: timeout body, retry con jitter e batch bounded; breaker upstream da completare | API AdGuard e storage; restart, overlap, burst, outage |
| FND-05 | Enrichment locale | M0 | P0 | Parziale: MMDB locale, cache TTL e concorrenza; updater e ARM aperti | API AdGuard e storage; restart, overlap, burst, outage |
| FND-06 | Provenance e segreti | M0 | P0 | Parziale: locale, opt-in remoto/inferenza, reason e stime marcate; privacy completa nelle milestone successive | API AdGuard e storage; restart, overlap, burst, outage |
| GEO-01 | Live Traffic | M1 | P1 | Parziale: Outcome/legenda/cap e volume/adattamento opt-in verificati; segment source live opt-in verificato; hardware residuo | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| GEO-02 | Heatmap | M1 | P1 | Live e storico network 24h/7d API/UI opt-in verificati; scope client/segment e hardware pending | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| GEO-03 | Globe enhancement | M1 | P1 | Rotazione, pausa interazione, cinematica e reduced motion verificati; hardware pending | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| GEO-04 | Country Inspector | M1 | P1 | Parziale: dettaglio breve API/UI e collegamento dal ranking ISO osservato verificati; scope storici lunghi residui | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| GEO-05 | Filtri globali | M1 | P1 | Parziale: Inspector e vista live coerente opt-in; export JSON live e copia verso Inspector; filtro segment source live verificato; scope lunghi residui | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| GEO-06 | Rendering budget | M1 | P1 | Parziale: cap/omissioni/DOM/fallback e dettaglio adattivo opt-in verificati; rendering completo/context loss residui | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| GEO-07 | Country Ranking | M1 | P1 | Legacy preservato; ranking ISO osservato 24h/7d con distinti/unknown rate verificato opt-in; precedente7d N/D per retention, hardware pending | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| GEO-08 | Continent Breakdown | M1 | P1 | Opt-in verificato in laboratorio il 13 dicembre 2026 | Aggregati live 24h/7d, API e dettaglio territori. Copertura parziale. [Prove e limiti](IMPLEMENTATION_STATUS.md). Gate M0 aperto |
| GEO-09 | New Country | M1 | P1 | Registro first/last per istanza e prime osservazioni per segmento NET-02 verificati opt-in; client/avvisi estesi pending | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| GEO-10 | ASN Intelligence | M1 | P1 | Live opt-in verificato; cattura e ranking storico API/UI opt-in verificati; fault/concorrenza e campioni bounded verificati; full load/hardware pending | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| GEO-11 | Provider Ranking | M1 | P1 | Gruppi browser/per richiesta configurabili e ranking live/storico verificati; config condivisa come miglioramento, non gate ulteriore del booklet | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| GEO-12 | Geographic History | M1 | P1 | Timeline rollup e heatmap network 24h/7d API/UI verificate; filtri storici client/domain/segment pending | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| GEO-13 | Country Watchlist | M1 | P1 | Watchlist browser, filtro rapido e avvisi Info opt-in verificati; integrazioni in ECO-07/SEC-16 | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| GEO-14 | Geographic Distance | M1 | P3 opzionale | Implementare | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| GEO-15 | Country Streak | M1 | P3 opzionale | Implementare | FND e rollup; multi-IP, filtri, flat/globe e mobile |
| NET-01 | VLAN Awareness | M2 | P1/P2 | CRUD/CIDR e source live con revisioni, filtri e colori verificati opt-in; collaudo e raccordi NET/storici pending | FND e identità osservata; CIDR, alias e SNAT |
| NET-02 | Segment Dashboard | M2 | P1/P2 | Live e storico opt-in API/UI verificati in laboratorio: confronto24h se coperto,7d precedente N/D,prime osservazioni/gap; cap/refusal espliciti. Collaudo/RES residui | FND e identità osservata; CIDR, alias e SNAT |
| NET-03 | Client Explorer | M2 | P1/P2 | Parziale: cattura,directory/profilo,alias/icona e copertura non-IP con marker anonimi persistenti verificati opt-in; privacy/carico residui | FND e identità osservata; CIDR, alias e SNAT |
| NET-04 | Identity Management | M2 | P1/P2 | Parziale: alias/icona, import passivo e missing/empty/conflict verificati opt-in; privacy/carico residui | FND e identità osservata; CIDR, alias e SNAT |
| NET-05 | SNAT Awareness | M2 | P1/P2 | Dichiarazioni manuali IP-per-istanza API/UI opt-in verificate; current context separato da storico unknown, nessuna hidden identity; collaudo/carico residui | FND e identità osservata; CIDR, alias e SNAT |
| SEC-01 | Anomaly Detection | M2A | P1/P2 | Parziale: volume/EWMA,capture/quality e runtime opt-in API/UI verificati; altre regole e carico/hardware residui | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-02 | First Seen | M2A | P1/P2 | Parziale: registro/schema5, PSL/worker/owner/API e copie atomiche, tracker/seal/streak/chiusura, audit recupero e UI manuale verificati; warm-up privato verificato; schema6 e cattura ticket atomica verificati; assessment privato verificato; journal decisioni isolato verificato; schema 7, consegna Info e recupero storico verificati localmente, turno automatico e campione maturo locale verificati, gestione operatore delle perdite verificata localmente, validazione hardware aperta | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-03 | Threat Intelligence | M4 | P1/P2 | Implementare | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-04 | DNS Tunneling indicators | M4 | P1/P2 | Implementare | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-05 | Domain Entropy | M4 | P1/P2 | Implementare | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-06 | Behavioral Profile | M2A | P1/P2 | Parziale: frequenza, composizione DNS e stima domini per fascia su snapshot chiuso verificati. Persistenza, paesi, reset operatore e runtime aperti | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-07 | Threat Map | M4 | P1/P2 | Implementare | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-08 | Alert Center | M2A | P1/P2 | Parziale: store/worker/API/UI/lifecycle, runtime e recovery operatore con revisioni verificati; altre regole/notifiche residui, defaultoff | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-09 | Aggregazione | M2A | P1/P2 | Parziale: reducer bounded/ticket dedup/query e HLL per scope/revisione verificato; store/worker/capturepostcommit verificati; novità scoped e qualitàruntime pending | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-10 | Baseline | M2A | P1/P2 | Parziale: EWMA/learning atomico, qualità collector e runtime opt-in con evidence istanza verificati; altre metriche/carico/hardware residui | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-11 | Detection | M2A | P1/P2 | Parziale: soglia volume/zero/consecutive nel contratto isolato; ratio/burst/novelty e runtime pending | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-12 | Explainability | M2A | P1/P2 | Parziale: expected/observed/regola/coverage nel contratto isolato; alert persistenti/worker e dettaglioUI volume verificati; altre regole e runtime pending | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-13 | Scheduling | M2A | P1/P2 | Parziale: runtime/controller/quality, zero attestati, recovery operatore con audit e priorità M0 verificati; benchmark runtime concorrente/hardware pending | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-14 | Lifecycle | M2A | P1/P2 | Parziale: store/worker/API/UI revisionate, audit e runtime opt-in verificati; altre regole/notifiche residui, defaultoff | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-15 | Dashboard | M2A | P1/P2 | Parziale: pannello volume/stati/evidenze/audit/recovery e runtime opt-in verificati; altre regole/hardware residui | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-16 | Notifications | M2A | P1/P2 | Implementare | FND e NET; warm-up, spike, gap e falsi positivi |
| SEC-17 | Rule control | M2A | P1/P2 | Implementare | FND e NET; warm-up, spike, gap e falsi positivi |
| HIS-01 | Persisted History | M3 | P2 | Implementare | FND e storage; seek, gap, ordine e separazione live |
| HIS-02 | Replay Engine | M3 | P2 | Implementare | FND e storage; seek, gap, ordine e separazione live |
| HIS-03 | Modalità separate | M3 | P2 | Implementare | FND e storage; seek, gap, ordine e separazione live |
| HIS-04 | Visual Analytics | M3 | P2 | Implementare | FND e storage; seek, gap, ordine e separazione live |
| HIS-05 | Export | M3 | P2 | Implementare | FND e storage; seek, gap, ordine e separazione live |
| ECO-01 | Homepage backward compatibility | M1 | P2 | Presente: path, token, chiavi e bucket invariati; E2E con riavvio passato, AdGuard reale pending | Contratti e scope; auth, payload, stale e rollback |
| ECO-02 | Widget | M1 | P2 | Presente: YAML e header; stale/rotazione da estendere | Contratti e scope; auth, payload, stale e rollback |
| ECO-03 | REST API | M5 | P2 | Parziale: /api/v1/system protetto in M0 | Contratti e scope; auth, payload, stale e rollback |
| ECO-04 | Prometheus | M5 | P2 | Implementare | Contratti e scope; auth, payload, stale e rollback |
| ECO-05 | Multi-instance | M5 | P2 | Implementare | Contratti e scope; auth, payload, stale e rollback |
| ECO-06 | OPNsense | M5 | P2 | Implementare | Contratti e scope; auth, payload, stale e rollback |
| ECO-07 | Notifications | M5 | P2 | Implementare | Contratti e scope; auth, payload, stale e rollback |
| ECO-08 | GeoIP updater | M5 | P2 | Implementare | Contratti e scope; auth, payload, stale e rollback |
| ECO-09 | Retention | M5 | P2 | Implementare | Contratti e scope; auth, payload, stale e rollback |
| ECO-10 | Backup & Restore | M5 | P2 | Implementare | Contratti e scope; auth, payload, stale e rollback |
| ECO-11 | Privacy Mode | M5 | P2 | Implementare | Contratti e scope; auth, payload, stale e rollback |
| ECO-12 | Kiosk | M5 | P2 | Implementare | Contratti e scope; auth, payload, stale e rollback |
| RES-01 | Profili | M0 | P0 | Parziale: preset, override e flush; benchmark ARM aperti | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-02 | Switching | M0 | P0 | Parziale: preview, conferma e reset; applicazione al riavvio | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-03 | Degradation | M0 | P0 | Parziale: protezione buffer WS | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-04 | SQLite | M0 | P0 | Parziale: raw/rollup, schema v3 e backup/restore su copia Windows; Alpine pending | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-05 | Quota e retention | M0 | P0 | Parziale: quota ledger/sidecar, soglia libera, stop/recupero e crash test SQLite Windows; volume NAS e ARM pending | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-06 | Storage media | M0 | P0 | Parziale: rotazione log Compose | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-07 | Isolamento | M0 | P0 | Estendere: collector singolo attuale, cgroup e budget da verificare | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-08 | System Health | M2A (minimo M0) | P0 | Parziale: RSS, uptime e stato polling via API | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-09 | Health states | M2A (minimo M0) | P0 | Estendere: liveness separata; readiness e stati da fare | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-10 | Collection budget | M2A (minimo M0) | P0 | Implementare | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-11 | Alerts & API | M2A (minimo M0) | P0 | Parziale: endpoint, alert operativi aperti | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-12 | Budget | M0 | P0 | Target registrati; ARM pending | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-13 | Protocollo | M0 | P0 | Parziale: protocollo e microbenchmark riproducibile | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-14 | Risultati | M0 | P0 | Parziale: E2E e campioni sintetici locali; DNS reale, ARM e soak pending | Fixture, storage e hardware; cap, pressione e latenza DNS |
| RES-15 | Release gate | M0 | P0 | Bloccato per build e benchmark ARM/AMD64 | Fixture, storage e hardware; cap, pressione e latenza DNS |

## Prossimi incrementi M0

1. Estendere `server/adguard-client.js` con pagina limitata e cursore esatto. Fixture per timeout, cursore ripetuto, risposta troncata e timestamp uguali. Nessun polling extra di default prima del budget.
2. Aggiungere `server/collector.js` e `server/analytics-store.js`. Test di crash tra eventi e checkpoint, persistenza atomica, idempotenza e catch-up bounded. Validare SQLite Alpine prima delle migrazioni.
3. Separare `server/geo-service.js` dalla raccolta e aggiungere coda e provider locale. Test offline e concorrenza. Preservare il contratto di `server/homepage.js` mentre cambia la fonte dei rollup.
4. Introdurre profili e override in Settings e validazione server in un modulo dedicato. PDF p. 15: Eco raw/rollup 7/90 giorni, 5/5 s, 2.000 eventi, 10.000 IP, concorrenza 1, 100 archi, 1 GB. Balanced 30/180, 3/2 s, 10.000, 50.000, 2, 300, 5 GB. Performance 90/365, 1–3/1 s, 50.000, 200.000, 4, 1.000, 20 GB. Testare override, rollback e conferma di qualsiasi pruning.
5. Eseguire il protocollo RES prima di aprire M1. Quando fondazioni e identità sono affidabili, consegnare alert core e first seen prima di replay e feed avanzati.


## Stato del prossimo gate

Il collector e lo store sono ora implementati e collegati al percorso continuous opt-in. Il modello resta v1 additivo nel file analytics.sqlite. Prima di default continuous occorrono profili, raw/rollup coerenti, retention, upgrade/rollback e verifiche Raspberry Pi. Gli incrementi elencati sopra restano il piano M0 con avanzamento parziale.


## Avanzamento dei rollup

FND-02/04 e RES-04 ora includono rollup incrementali di query e paesi, completamento enrichment idempotente e migrazione v2 con backup verificato. ECO-01 mantiene il contratto Homepage su DB in continuous. Gate M0 ancora aperto per profili, retention e quote, provider locale, confini pagina upstream e verifiche hardware/E2E. I restanti requisiti e l’ordine delle milestone sono invariati.

## Avanzamento RES-01–07

RES-01/02 ora includono selezione Eco/Balanced/Performance in Settings, validazione e override persistenti, preview firmata, controllo revisione, conferma retention e dichiarazione del riavvio richiesto. RES-03/05 hanno watermark e stop scritture; RES-04/05 includono pruning limitato e rollback. RES-07 applica concorrenza GeoIP e cap rendering. Restano da verificare quote fisiche complete, compattazione e degradazione sotto carico; flush batching, cgroup e test ARM sono aperti. M0 non è chiuso.


## Avanzamento FND-05/06 e verifiche

GeoIP/ASN MMDB locale implementato con cache bounded e TTL, provenienza e stato dataset; remoto esplicitamente opt-in. Filtro IP e log diagnostici riducono l’esposizione predefinita. Suite Vitest, core ed E2E Chromium con processo reale eseguite. Restano aggiornamento locale atomico ECO-08, budget hardware, campionamento monitor e fallback cartografico. Il gate M0 resta aperto.

## Avanzamento M0.6

FND-01/04 includono separazione del poller, batching raw/enrichment, timer a deadline e limiti body/buffer. FND-02/03 includono anchor iniziale durevole, arresto coordinato e avviso per confini timestamp ambigui. Il contratto metrico live conta una query una volta anche quando ha più destinazioni. RES-01 applica le finestre di flush dei profili. RES-12–15 hanno ora un runner del processo reale con fixture sintetica, impronta sorgente e conteggi SQL verificati; validazione ARM e durata completa restano aperte. Docker include un check runtime per le build future.

Prossimi blocchi del gate M0 sono quota fisica/recupero, classificazione completa live/backfill/stale e fallback cartografico locale. Non aprire M1 prima della revisione richiesta.


Priorità aggiuntiva FND-02/06 prima di M1. Riconciliare la normalizzazione reason/rules (allowlist e rewrite), rendere esplicita la provenienza delle stime legacy e migrare l'identità senza duplicare dati già creati. Aggiungere fixture sui dati precedenti e rollback prima della modifica.


## Avanzamento M0.7

FND-02/06 ora includono reason autorevole per allowlist/rewrite, categoria e certezza, compatibilità del fingerprint tramite proiezione legacy separata e provenance delle stime upstream. RES-04 include migrazione v3 con backup verificato, correzioni transazionali e prova di ripristino su copia. I dati aggregati senza raw e le ragioni storiche sconosciute sono dichiarati nel report, senza ricostruzione inventata. E2E ora parte da un database v2 reale sintetico. Normalizzazione residua segnalata in M0.6 risolta nei casi documentati. Quota fisica/recupero, fase di raccolta, offline basemap e validazioni upstream/hardware restano prioritari nel gate M0. Tutti i 75 requisiti e le milestone successive restano nel goal.
