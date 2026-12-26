# Changelog

## Sorgenti in sviluppo · 17 dicembre 2026

- M2A interno: controller sul tick esistente, scadenza pending e finestre zero solo con copertura attestata; slot incompleti segnalati senza cancellazioni automatiche. Verifiche locali passate, attivazione runtime ancora spenta.

- M2A interno: qualità incrementale da finestre passive del collector, con gap/pending espliciti e limiti di memoria. Nessuna completezza upstream o contatore zero inventato; tick e attivazione runtime ancora da collegare.

- M2A interno: adapter post-commit per nuovi eventi live, con coda limitata, ticket durevoli e perdite esplicite. Verificata parità di raccolta, DNS e Homepage nelle fixture; qualità delle finestre e attivazione runtime ancora da collegare.

- M2A interno: scheduler conserva risultati committati da consegnare dopo un rinvio e riusa i contatori di una sola finestra finalizzata, con controlli di integrità e proprietario. Benchmark sintetico completo e regressioni verificati; collector ancora scollegato.

- M2A interno: pannello Alert Center con stato esplicito, filtri, evidenze, audit e azioni revisionate; risposta persa o conflitto richiede rilettura. Test browser OFF/ON, funzione ancora inattiva di default in attesa del collector.

- M2A interno: elenco alert e audit paginati con limiti espliciti, API autenticate e azioni revisionate. Route inattiva di default; interfaccia e collector ancora da collegare.

- M2A interno: Alert Center e scheduler nel worker opt-in, con azioni revisionate, quota condivisa e recovery di epoch incerti. Test reali del worker, nessun collegamento collector/API/UI o notifica attivata.

- M2A interno: quota globale AlertStore e provider persistenti dello scheduler verificati isolati, con replay e crash ai confini del commit. Worker, qualità runtime, API e UI ancora da collegare; nessuna notifica o release.

- M2A interno: store Alert Center isolato con alert/ricevute/audit atomici, revisioni, deduplica e invalidazione epoch. Worker, quota globale, API e UI ancora da collegare; nessuna notifica attivata.

- M2A interno: contratto lifecycle volume con dedup, revisioni, acknowledge/resolve/reopen, mute con scadenza e invalidazione evidenze. Persistenza e Alert Center UI ancora da implementare; nessuna notifica attivata.

- M2A interno: scheduler closed-only bounded con qualità/lifecycle/consegna durevole obbligatori, replay e acknowledge conservativi. Ancora isolato in attesa di Alert Center persistente.

- M2A interno: valutazione a batch fino a 16 scope con checkpoint riusato, cancellazione e progresso esplicito; atomicità per scope e replay conservati. Runtime ancora scollegato.

- M2A interno: accumulatore nel worker con pending prima RAM, dedup, due bucket e loss/flush conservativi. Collector e scheduler ancora scollegati; nessuna attivazione.

- M2A: quota globale include database e companion Security Core anche con detector spento. Verificati pressure/recovery del collector e guard worker; il detector resta scollegato.

- M2A interno: worker/service Security Core con trasporto bounded, watchdog, cancellazione e gestione conservativa delle conferme perse. Runtime e collector ancora scollegati; nessuna attivazione o release.

- M2A interno: store SQLite separato con intent pending, checkpoint monotoni, baseline/continuità atomiche, replay e recovery conservativa. Test locali BUSY/FULL/crash passati; worker e runtime ancora scollegati, nessuna release.

- M2A interno: contratto volume/baseline robusta e aggregatore incrementale bounded, dedup query, scope segmento per revisione, unknown espliciti e domini distinti stimati con HLL. Checkpoint in memoria verificato; storage Security Core, runtime e Alert Center non ancora collegati. Nessuna attivazione, build o release.

## Sorgenti in sviluppo · 14 dicembre 2026

- NET-02 interno: worker bounded, ricevute durevoli e migrazione ATSH2, dedup/ACK/recovery/cancellazione e loss markers. Quota globale include il DB opzionale anche spento. Runtime collector e storico UI ancora scollegati, nessun nuovo flag abilitato.

- NET-02 interno: contratto e SQLite separata per snapshot orari segmenti, sequenze idempotenti/monotone e first/last hour atomici; test lock/FULL/crash. Nessun nuovo flag, runtime collector o storico UI abilitato.

- Segment Dashboard live opt-in: query/blocked rate con filteringKnown, country/provider deduplicati, domini osservati in uno/piu segmenti e filtri per istanza. Budget e unknown espliciti; confronto e nuovi paesi ancora N/D, nessuna raccolta storica aggiunta.

## Sorgenti in sviluppo · 13 dicembre 2026

- Segmenti live opt-in: sorgente osservata classificata una volta prima di enrichment, metadati/revisione coerenti sulle risposte; filtro e colore condivisi da vista live/export. Unknown distinto da Unassigned, nessun backfill o scope storico inventato.

- NET-01: API autenticata e pannello configurazione segmenti opt-in, default off; revisioni, conflitti, conferma delete e bozze conservate sugli errori. Classificazione traffico ancora scollegata.

- NET-01 interno: matching CIDR IPv4/IPv6 bounded, Unassigned, conflitti deterministici e CRUD persistente con revisioni. Ancora scollegato da API/UI/collector, senza attivazioni automatiche.

- Country Trends: sorgente ISO osservata opt-in con distinti, unknown rate query-based, confronto bounded e collegamento esplicito a Inspector30s. Legacy/Homepage e defaults invariati; nessuna nuova raccolta o retention.

- Volume width e Adaptive visual detail browser opt-in, off per default: hit query/cella osservati, dettaglio bounded/riusato, reduced motion e ripristino preferenze senza modificare metriche o raccolta. Fixture locali e limiti prestazionali documentati.

- Budget archi visibile in Type/Client/Outcome, conteggi visuali separati dalle query, riduzione cap applicata subito e sweep delle scadenze senza scansione per ogni rifiuto. Coordinate fuori range escluse dagli archi in tutti i modi.

- Fallback leggibile quando WebGL non inizializza: log, contatori, filtri, export e analytics restano usabili senza tentativi basemap o animazione mappa. Matrice M1 riconciliata col booklet e limiti di recovery dichiarati.

- Heatmap storica network 24h/7d opt-in con conteggi pesati per cella, API autenticata e budget condiviso con ASN/provider, scelta mappa esplicita e scope/cattura unknown visibili. Fixture locali e regressioni verificate, hardware pending.

- Ridotti campioni metadata inutili nella prevalidazione network, mantenendo budget e rollback. Verificati fault analytics/capture concorrenti e carico sintetico paced, con gap espliciti e ledger M0 preservato.

- Ranking storico network 24h/7d opt-in, API autenticata e pannello su richiesta, conteggi pesati deduplicati, filtri same-IP, coverage e rifiuti bounded verificati con fixture locali. Configurazione condivisa pending.

- Cattura network opt-in collegata dopo commit M0 riusciti, aggregazione nel worker con buffer limitati, gap/rifiuti espliciti e riavvio verificati. Ranking storico API/UI disponibile in anteprima opt-in.

- Worker network isolato con coda/pacchetti limitati, richieste correlate, timeout/abort, esito incerto delle scritture e close conservativo verificati. Non ancora collegato a M0 o API.

- Store network SQLite separato e reader isolati con snapshot idempotenti, marker crash, budget e test sintetici. Ancora scollegati dalla raccolta/API in attesa del worker bounded.
- network-history.sqlite già incluso nella quota attiva, senza creazione del file o attivazione di nuovi default.

- Quota attiva corretta per includere Continents e First Seen con i file SQLite ausiliari, anche con funzioni disattivate.
- API Resources con dettaglio dei database opzionali, campi ledger compatibili e totale corretto; stop/recupero M0 verificati con WAL opzionale reale.
- Modifica solo nei sorgenti. Nessuna nuova immagine o release ZIP. Gate M0 aperto.

## M0 · anteprima di revisione

- Inferenza DNS disattivata di default. L'opt-in etichetta le risposte inferite e le esclude dal ranking Homepage.
- Messaggi DNS live sospesi per socket oltre 1 MiB di buffer; contatore in /api/v1/system.
- Stato operativo minimo autenticato e rotazione dei log Compose.
- Roadmap, audit e baseline iniziale. Persistenza analytics e validazione su Raspberry Pi in sospeso.


### Incremento M0 persistente

- Collector SQLite continuous opt-in con checkpoint atomico per pagina e scan riprendibile.
- Precisione upstream conservata, molteplicità per fingerprint e risposte osservate complete nel raw.
- Limiti pagine, eventi e pending con rollback in saturazione.
- Enrichment separato dal salvataggio e otto test su SQLite reale.

### Incremento M0 rollup persistenti

- Rollup al minuto delle query e metriche Homepage persistenti in continuous.
- Enrichment e hit evento-paese nello stesso commit, precedente al broadcast.
- Migrazione schema analytics v2 con backup v1 consistente e validato.
- Suite collector estesa a 14 test.


### Incremento M0 profili e retention

- Settings → Resources con Eco, Balanced, Performance, override e preview firmata.
- Conferma per riduzioni retention e attivazione della cancellazione automatica.
- Manutenzione a batch, monitor DB/WAL e stop scritture sotto pressione.
- Concorrenza GeoIP e cap archi applicati al runtime; modifiche attive dopo riavvio.
- 24 test locali e limitazioni hardware documentate.

## 1.1.0-m0.5 · anteprima M0

- GeoIP City/Country e ASN locali da MMDB, cache con scadenza e metadati.
- Lookup remoti e dettagli DNS nei log su opt-in esplicito.
- Lockfile riconciliato, build production con npm ci e audit npm runtime senza advisory rilevati.
- Suite Vitest 74 test, core 24 test ed E2E Chromium riusciti, inclusa persistenza al riavvio.
- Rendering inattivo evita aggiornamenti GeoJSON ridondanti.

## 1.1.0-m0.6 · anteprima M0

- Batch transazionali raw/enrichment e flush a deadline 5/2/1 s per profilo.
- Recupero dal primo checkpoint anche dopo perdita del primo buffer e arresto coordinato.
- Timeout e limite del body AdGuard, backoff con jitter e segnalazione di confini ambigui.
- Identità query nel WebSocket e conteggio live corretto per risposte multiple.
- 76 test Vitest, 37 test core, Chromium E2E e tre prove di pipeline da 60 s.
- Verifica SQLite WAL/MMDB eseguita automaticamente durante le build Docker.


### 1.1.0-m0.7 · normalizzazione

- Corrette allowlist e rewrite classificati come bloccati per presenza di regole.
- Categoria, certezza e provenienza delle stime upstream additive nel raw e WebSocket.
- Analytics v3 con backup verificato, correzione degli aggregati ricostruibili e fingerprint compatibili per evitare duplicati dopo upgrade.
- Report dei limiti storici in API autenticata, fixture della precedente release, test di rollback/ripristino ed E2E con aggiornamento v2.
- 95 test Vitest e 43 core passati, Chromium e prova sintetica di migrazione da 10.000 righe. M0 resta aperta.

### 1.1.0-m0.8 · recupero dello spazio

M0.8 sospende il polling del query log quando lo storage è critico. Il checkpoint resta sul batch confermato. Alla ripresa registra un intervallo a copertura incerta. In Settings → Resources si può impostare lo spazio libero minimo (64 MiB iniziali) e leggere DB, WAL, backup e spazio disponibile. I nuovi database recuperano le pagine libere in piccoli lotti. Per i database precedenti è disponibile una copia compatta verificata offline.
