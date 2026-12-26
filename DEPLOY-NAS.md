# AdGuard Atlas 1.1.0-m0.8 · sorgente Docker per NAS

Questa è un'anteprima M0. Il pacchetto contiene sorgente e lockfile per costruire sul NAS, documentazione e test. Il gate M0 resta aperto e M1 attende la revisione richiesta. Build Alpine ARM64/AMD64 e benchmark Raspberry Pi non sono stati eseguiti in questo ambiente.

## Installazione o aggiornamento in laboratorio

Per un aggiornamento conserva il file .env, il volume atlas-data e lo stesso nome del progetto Compose. Esegui dalla stessa directory/progetto dell'installazione esistente. Estrarre in una directory diversa può cambiare il nome Compose e creare un volume differente. Lo ZIP non contiene .env o dati privati. Non usare docker compose down -v.

Per una nuova installazione copia .env.example in .env e imposta ADGUARD_URL, ADGUARD_USERNAME, ADGUARD_PASSWORD e una DASHBOARD_PASSWORD stabile. L'URL di esempio raggiunge AdGuard sul Docker host, da adattare al tuo NAS. Milano è la posizione iniziale. Il volume conserva configurazione, segreto sessione generato, 2FA e analytics. Mantieni SESSION_SECRET se già configurato.

Dalla directory del progetto, in ambiente di verifica

    docker compose build --pull --no-cache
    docker compose up -d
    docker compose logs --tail=100 adguard-atlas

Il Dockerfile usa npm ci e avvia docker/check-runtime.mjs come utente node durante la build. Il check verifica SQLite WAL, transazioni e import del lettore MMDB sull'architettura che sta costruendo. L'immagine finale usa dumb-init, utente non-root e Compose con rootfs in sola lettura, tmpfs e volume dati scrivibile.

## Geografia e raccolta

Il provider predefinito è locale. Per gli archi serve un database MMDB City di produzione, montato in sola lettura secondo [GEOIP.md](docs/GEOIP.md). Country e ASN sono opzionali e possono fornire risultati parziali. I dataset di test nello ZIP sono sintetici e non entrano nell'immagine. Senza database, query e log funzionano con destinazioni sconosciute.

Per scegliere esplicitamente il servizio remoto precedente imposta ATLAS_GEOIP_MODE=remote nel .env. Il servizio riceve gli IP pubblici di destinazione. Il provider locale mancante non attiva un fallback remoto. I preset cartografici usano ancora risorse esterne e il fallback offline resta in sviluppo.

La raccolta persistente continuous è opt-in tramite ATLAS_COLLECTION_MODE=continuous oppure Settings → Resources. Il default iniziale resta live-only. Profili Eco/Balanced/Performance e override salvati prevalgono sui valori iniziali del .env e diventano attivi dopo il riavvio. Il flush usa finestre 5/2/1 secondi, con buffer bounded e checkpoint transazionale. La retention automatica parte disabilitata e richiede conferma in Settings prima di eliminare dati.

Nel checkpoint sorgenti M2A, ATLAS_SECURITY_CORE_ENABLED=true abilita la preview Security Core soltanto con raccolta continuous. Il default è spento; non richiede Geography o Client Explorer. Cattura solo nuove query live già committate, senza nuove richieste AdGuard o replay storico, e rinvia lavoro con backlog M0 o pressione storage. Il pannello Alert Center usa la sessione autenticata e letture esplicite. I database security-core.sqlite e security-alerts.sqlite, con i relativi file SQLite ausiliari, contano nella quota condivisa anche dopo la disattivazione. Learning mostra evidenza dell'istanza per contesto UTC, non maturità di tutti i client/segmenti. Recovery manuale nel pannello Alert Center: lettura esplicita, accettazione della copertura incompleta e revisione verificata; niente retry automatico dopo esito incerto. Notifiche e altre regole da completare; gate M0 e collaudo Pi/DNS reali restano aperti. Questo checkpoint non è una nuova release Docker.

## Aggiornamento analytics e rollback

In continuous, al primo avvio M0.7 aggiorna analytics v1/v2 allo schema v3. Prima crea un backup analytics.sqlite.before-v3-UUID.sqlite e ne verifica integrità e versione. Servono spazio aggiuntivo e tempo per backup e aggiornamento. Allowlist e rewrite conservati vengono corretti nei payload e negli aggregati ricostruibili. ID, fingerprint, molteplicità e checkpoint restano compatibili, evitando duplicati durante il recupero.

Leggi [NORMALIZATION.md](docs/NORMALIZATION.md) per i dati storici non ricostruibili e la procedura di ripristino su una copia del volume. Le vecchie immagini rifiutano lo schema v3. Il rollback richiede il backup della versione compatibile e la conservazione separata del volume aggiornato, contenente anche eventi successivi al backup. In live-only il database analytics non viene aperto.

## Verifiche della tranche

- 95 test Vitest e 43 test core passati su Windows x64, Node 24.22.3.
- Chromium con avvio Atlas reale su fixture v2, migrazione, query allowlist, login/TOTP, Remember me, profili, widget, temi, mobile e riavvio passati. Basemap sintetico e nessun traffico AdGuard di produzione.
- Smoke M0 e check runtime Windows superati.
- Prova sintetica di migrazione da 10.000 righe verificata e report in docs/benchmark-results. Le prove pipeline M0.6 si riferiscono alla precedente impronta sorgente.

Quote fisiche, recupero da pressione/disco pieno, fasi live/backfill/stale, confini upstream, circuit breaker e prove Linux/hardware restano da completare prima del gate. [IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) e [ROADMAP.md](docs/ROADMAP.md) mantengono stato e requisiti delle milestone successive. Nessun deploy o volume di produzione è stato modificato durante lo sviluppo.

## Storage M0.8

Lo schema analytics resta v3. Conserva .env, atlas-data e lo stesso progetto Compose. La modalità live-only può usare la nuova release senza aprire il database analytics.

In continuous, se manca spazio per inizializzare un database nuovo o migrare una v1/v2, Atlas rinvia l'avvio prima di creare il database o il backup. Libera spazio o amplia il volume e riprova. Una v3 esistente può avviarsi senza costruire l'indice di retention: la cancellazione automatica resta sospesa finché un riavvio con spazio sufficiente non crea l'indice. Il margine di avvio è una stima dello spazio di lavoro di SQLite, non un limite rigido dei byte scritti.

Settings → Resources mostra utilizzo, spazio libero, quota e tipo di manutenzione. La quota attiva comprende analytics.sqlite, continents.sqlite, country-first-seen.sqlite e il file riservato network-history.sqlite, con i rispettivi WAL/SHM/journal. I database opzionali già presenti contano anche con funzione spenta. Backup e copie di compattazione restano separati dalla quota e richiedono spazio libero aggiuntivo. Alla soglia critica (95% oppure spazio libero sotto il minimo configurato) il collector attende. Se il volume scende sotto la riserva, libera spazio esternamente o amplia il volume. Per una pressione dovuta al WAL, chiudi eventuali lettori esterni che tengono aperta una transazione. Atlas ritenta il checkpoint. Le eliminazioni di eventi seguono la retention approvata. Il pruning lascia validi gli aggregati con retention più lunga.

I nuovi database recuperano le pagine libere automaticamente a piccoli lotti. Per uno storico esistente con “offline maintenance”, il file può riusare pagine libere. Se serve ridurre la dimensione fisica, prova prima il seguente procedimento su una copia del volume, conservando il volume di partenza e un backup verificato. Arresta Atlas e qualunque writer su quella copia. Con Compose configurato per montare la copia in /data esegui

    docker compose run --rm --no-deps --entrypoint node adguard-atlas docker/compact-storage.mjs /data/analytics.sqlite --confirm-stopped

Il comando crea un file analytics.sqlite.compact-UUID.sqlite, verifica struttura, chiavi esterne, versione, modalità incrementale e numero di eventi, poi stampa il percorso. Serve spazio libero pari al doppio di DB + WAL più 64 MiB. Una copia interrotta prima del report verified richiede una nuova verifica. Per provare l'avvio, prepara un volume distinto con il file verificato come analytics.sqlite e la configurazione Atlas salvata, senza riutilizzare i WAL/SHM del database originale. Il cambio di volume è una scelta dell'operatore. L'utility è stata provata su SQLite Windows. L'esecuzione Compose sul NAS resta da verificare.

Per continuità DNS e durata del supporto, preferire SSD locale per continuous. Su microSD usare il profilo Eco e misurare le scritture sul dispositivo. WAL richiede un filesystem con locking e shared memory locali al processo. [SQLite WAL](https://www.sqlite.org/wal.html)
