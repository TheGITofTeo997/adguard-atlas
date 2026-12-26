# Normalizzazione delle query · M0.7

La ragione restituita da AdGuard decide la classificazione. La presenza di rules/rule può indicare anche un allowlist o un rewrite. Il parser precedente la trattava come prova di blocco. La nuova normalizzazione segue [FilteringReason nell'OpenAPI ufficiale](https://github.com/AdguardTeam/AdGuardHome/blob/master/openapi/openapi.yaml).

| Ragione | filteringCategory | filtered | filteringKnown |
| --- | --- | --- | --- |
| Filtered… | blocked | true | true |
| NotFilteredWhiteList | allowlisted | false | true |
| Rewrite, RewriteEtcHosts, RewriteRule | rewritten | false | true |
| NotFilteredNotFound | allowed | false | true |
| NotFilteredError | filtering-error | false | true |
| Mancante o sconosciuta | unknown | false per nuove query | false |

La compatibilità conserva il booleano filtered e aggiunge categoria e certezza. Un valore false con filteringKnown=false non dimostra che la query sia stata consentita. Nelle righe storiche di ragione sconosciuta si conserva il vecchio flag e si marca l'incertezza. La migrazione non dispone delle regole scartate dal vecchio parser.

## Identità e checkpoint

identityFiltered riproduce esclusivamente il componente filtered del vecchio fingerprint. È una proiezione congelata di compatibilità e non viene usata per metriche, mappa, decisioni o classificazione. Il fingerprint resta identico tra M0.6 e M0.7 per lo stesso evento upstream. Le query identiche conservano la molteplicità e i timestamp raw conservano la precisione originaria. Identificatori, fingerprint, occurrence, scan_counts e checkpoint già persistiti rimangono intatti.

## Migrazione analytics v3

In continuous, al primo avvio su v1 o v2 viene creato analytics.sqlite.before-v3-UUID.sqlite tramite VACUUM INTO. Il backup viene riaperto read-only e verificato con quick_check e user_version prima di procedere. Se il backup fallisce, Atlas interrompe l'avvio senza migrare. Su un nuovo DB vuoto non serve un backup. In live-only il DB analytics non viene aperto.

Per v2, correzioni dei payload, blocked nei rollup, hit paese e versione schema condividono una transazione. La lettura del raw avviene in blocchi da 250 righe. Una query già arricchita e riclassificata recupera i paesi soltanto dalle risposte observed già salvate, una volta per paese. Risposte inferred e paesi ignoti restano esclusi. Le righe pending mantengono lo stato e passano dal normale enrichment. Rollup scaduti non vengono ricreati.

La migrazione da v1 usa due passi versionati. Prima crea lo schema v2, poi normalizza a v3. Un errore nel secondo passo lascia v2 coerente e ritentabile. Il backup iniziale resta v1. Destinazioni di eventi v1 già completati non erano conservate e restano sconosciute.

Gli aggregati la cui parte raw è stata eliminata conservano i valori precedenti. Non è possibile dedurne la ragione per correggerli. Il report persistente normalization_v3 contiene inspected, corrected, unknown e legacyRollupQueriesWithoutRaw, visibile all'utente autenticato in /api/v1/system → storage.normalization. Il report descrive il passaggio iniziale, non conta i nuovi eventi successivi. Backup e transazione richiedono spazio aggiuntivo. La quota fisica totale e i tempi su grandi volumi ARM restano parte del gate M0.

## Provenienza della durata upstream

upstreamElapsed conserva il campo numerico legacy. upstreamTiming è additivo nel raw e nel payload WebSocket.

| source | method | Significato |
| --- | --- | --- |
| estimated | legacy-ratio-0.85 | 85% del totale quando è indicato un upstream |
| estimated | legacy-ratio-0.5 | 50% del totale senza upstream indicato |
| derived | cache-no-upstream | Zero dedotto da cached |
| unavailable | null | Nessuna durata upstream disponibile |

Le due proporzioni servono alla compatibilità e non sono misure della rete. I futuri pannelli e gli export devono usare questa provenienza e non presentarle come misure reali.

## Verifica e ripristino in laboratorio

Le fixture analytics-v2.sql e normalization-adguard.json sono sintetiche e sono state emesse dal codice M0.6 prima della modifica. Includono timestamp nanosecondo, molteplicità, query completed/pending, allowlist, rewrite, blocco, ragione sconosciuta, risposte inferred e rollup senza raw.

Comandi dalla radice su Node 24

    npm ci
    npm test
    npm run test:core
    npx playwright install chromium
    npm run test:e2e
    node scripts/bench-normalization.mjs 10000

Il test Chromium usa un server Atlas reale avviato sul DB v2 della fixture. Tutte le API AdGuard sono locali e sintetiche, il basemap è sostituito e non ci sono richieste DNS di produzione.

Per provare il rollback, fermare l'istanza di laboratorio e conservarne integralmente il volume, inclusi DB, WAL, SHM e backup. Preparare un secondo volume dal backup before-v3, copiato come analytics.sqlite, senza WAL/SHM della versione nuova. Avviare la precedente build che supporta quella versione schema sul secondo volume. Verificare quick_check, versione, conteggi, checkpoint e widget. Conservare la copia v3 per gli eventi raccolti dopo il backup, che non esistono nel backup stesso. Non avviare un'immagine vecchia direttamente sul DB v3. Il test automatico riapre una copia del backup e verifica tutte le righe e l'idempotenza della precedente INSERT OR IGNORE.

La procedura sul NAS reale e l'immagine Alpine ARM64/AMD64 restano da verificare. Nessun volume di produzione è stato modificato durante lo sviluppo.
