# Baseline e protocollo prestazionale

## SEC-06 · Ingombro iniziale del profilo sintetico

Riprodurre con Node 24 dalla radice.

```powershell
node --test --test-name-pattern="193 scopes" scripts/check-security-core-store.mjs
```

SQLite locale su Windows x64, 128 IP sintetici e 64 segmenti più istanza, una richiesta per IP. 193 stati iniziali, 99808 byte JSON sommati in 13 pagine, una decodifica condivisa e contatori persistenti invariati. Il test fissa il clock di cooperazione e misura cardinalità. Tempo di esecuzione, picco RAM, WAL, 48 contesti maturi per ambito, contesa sul Raspberry e latenza DNS restano da misurare.

## SEC-02 · Consegna Info con storico maturo

Riproduzione dalla radice con Node 24 e scrittura consentita nella cartella temporanea del sistema.

```powershell
node --test --test-name-pattern='mature Info load' scripts/check-security-first-seen-sealer.mjs
```

La fixture anticipa il clock per chiudere 2016 finestre vuote tramite il vero worker. Il batch successivo attraversa AnalyticsStore, entrambi i worker, il controllo RAM di copertura, il salvataggio della finestra e il turno automatico. Il cronometro della consegna parte dopo la chiusura. Un turno dista sei secondi sintetici dal precedente. Il log riporta mediana inferiore, percentile empirico 95 per rango, massimo, CPU di processo, campioni RSS, RPC e dimensioni dei tre file SQLite. Il test esige un solo evento per avviso e sequenza e generazione della sorgente costanti durante la consegna.

Regressione seriale finale su win32 x64, Node v24.24.0. In 24 turni, 743,65 ms reali, 657 ms CPU di processo, mediana 30,32 ms, p95 35,42 ms e massimo 36,75 ms. RSS massimo campionato 123.355.136 byte. File First Seen 1.728.512 byte, Core 53.248 e Alert Center 114.688. Completate 130 RPC First Seen e 48 Core. Il processo include i due worker. Considerare spazio aggiuntivo per i journal temporanei.

Questo campione misura l’elaborazione locale di un batch già chiuso. L’attesa per il turno successivo dipende dal clock del collector, dal carico primario e dal periodo minimo di cinque secondi. Su 24 valori occorrono 24 turni utili. I sette giorni di maturazione sono simulati. Il p95 descrive soltanto questi 24 campioni. Rimangono da misurare latenza DNS su rete reale, concorrenza continuativa, cache fredda, ARM64 e supporti SD sul Raspberry Pi.


## Assessment privato SEC-02: limiti delle prove

Nuova lettura puntuale per singolo ticket, in snapshot breve e senza nuovo hook/timer. I quattro test aggiuntivi verificano funzionalità e rilascio del reader, non throughput o latenza DNS.777 test seriali passati; nessun benchmark nuovo. I campioni schema6 precedenti contengono hash anteriori al nuovo metodo assessNovelty: sono storici e non esercitano assessment o consegna Info. Non attribuire quei numeri ai file attuali. Restano da misurare il percorso maturo completo e ARM/Pi/SD/carico reale, senza modificare budget per far passare i test.


## Campione schema6 prima della maturazione del warm-up

Report locali pipeline/sealer aggiornati,15 e13 hash selezionati inclusa novelty queue. Una esecuzione OFF poi ON su Windowsx64/Node24: non randomizzata, cache/GC/ordine/filesystem non controllati, nessuna prova di miglioramento, p95, QPS, latenza DNS o picco RSS. Non esercita ticket maturi, valutazione o consegna Info, Core/PSL insieme, ARM/Pi/SD o soak. La storia temporale è un clock iniettato.

Pipeline1024 query/32batch: OFF commit74,57ms,complete66,91,ingest152,24,CPU172ms,RSS61.841.408byte; ON commit78,90,complete61,57,ingest293,78,flush96,86 incluso startup worker,CPU311,RSS91.443.200,DB139.264byte. Snapshot M0/country equivalenti verificati dallo script. Nessun ticket maturo: non dedurne il costo di consegna o del cap.

Owner32 query/4client/10 namespace-window: OFF ingest9,73ms,CPU0 arrotondato,RSS60.710.912; ON ingest111,79 con startup,turni40,81/33,14/19,77ms per4/4/2 seal,CPU250,RSS85.741.568,DB159.744byte. Snapshot M0 equivalenti. Report benchmark-results esclusi dal package; il costo della pipeline con ticket maturi e i benchmark su hardware restano pending. Nessuna modifica ai budget produzione per ottenere questi risultati.


## SEC-02 warm-up: ambito delle evidenze correnti

La nuova lettura privata usa accessi puntuali indicizzati e nessun raw scan o callback di ingestion. I test sintetici verificano reader release e concorrenza SQLite, non latenza DNS, throughput, p95 o picco RSS. Non sono stati aggiunti budget, timer o nuove letture al runtime automatico. I 759 test seriali sono evidenza funzionale, non benchmark.

I report benchmark pipeline/sealer del checkpoint748 sono storici: contengono hash di sorgenti precedenti alla lettura windowWarmup. Non attribuire quei numeri ai file correnti. Nessun nuovo benchmark, browser/E2E, smoke, Docker/ARM/Pi, SD o powerloss è stato eseguito per la tranche warm-up. Le prove browser e i tre E2E del checkpoint748 restano registrati con il loro ambito originale. Prima di dichiarare performance della futura pipeline Info occorrono nuovi campioni riproducibili che esercitino anche tale percorso.


## SEC-02 audit e UI: verifiche locali

748/748Node seriali, zero skipped:723 precedenti+18audit/migrazione/workerfault+3runtime/API+4validazioneUI. Audit intent/applied atomico congeneration, idempotenza canonica, BUSY/FULL veri, trigger/cancel rollback, cap256request->128retained, cursor/expirylogica/prune16, corruption/readerrelease/EXPLAINSEARCH, frozenV4 migrazione e rollbackDDL/version/settings/receipt. Veri worker bloccati aintent-after/gap-before/gap-after contimeout500ms e integrity_check distinguono intentpersistita, gaprollbackato e appliedcommittato; non simulazione di powerloss. NuoveAPI session/body/origin/rate e perditaRAM/intentACKperso verificati senza replay. Nessun budget produzione/heap/watchdog aumentato.

Pannello Chromium/Edge offline OFF/ON PASS: nessun read oSQLitebootstrap da pannellocollassato; apertura GETmetadata, audit manuale prima diinspection, rangeconcreto/revision60s e checkbox<=20px(16pxmisurati), applied visibile nell'audit, risposta persa/409 bloccano conferma, close abort e risposta tardiva ignorata, testo noninterpretatoHTML e baddata pulita. Palette reali Midnight/Daylight impostate dai PRESETS, mobile390px senza overflow. Screenshot locali esclusi dal package. Attesa fixture browser corretta per completamento risposta: datasetunknown era già presente daazione precedente; ora attende busyfalse+messagevalidato. QuattroUI-data rieseguiti dopo gli ultimi testi/metriche e browserfinale passato; nessuna modifica backend dopo il run748.

SmokeM0 e runtime locale SQLite/MMDB/PSL PASS win32/x64, NON Docker. Tre E2E app Core+scopedFirstSeenON/soloCore/entrambiOFF PASS auth/TOTP/remembered session/profile+restart, Resources8,mappa/globo/controlli/temi/mobile/Homepage/feednonIP. Test rapidi non sono soak7min né misureDNSrealhardware. Schema5 soloFirstSeen; audit128record/128KiB payload/1536byte ciascuno, page<=32, cleanup<=16. Cap fisico8MiB e inventario8DB invariati, retentionlogica rispettata anche prima di cleanupfisico.

Benchmark adapter+worker aggiornato:1024query/32batch/3scope/stessoFQDN/2paesi. OFF commit54,38ms(max9,91),complete40,97(max6,59),ingest101,97,CPU94ms,RSS61.710.336byte. ON commit60,68(max10,35),complete49,52(max9,22),ingest221,99,flush71,01 inclusostartupworker,CPU280ms,RSS90.845.184byte. SnapshotM0 identici;9216copie/9gruppi/18endpoint/6namespace-window/1observeRPC, zerodrop. DB110.592byte(schema5), tracker3350,catalog2966/6NS,seen245594,buffer11304byte. Capture da solo non produce seal/streak/audit0/0/0. Report security-first-seen-pipeline.json con14hash selezionati.

Benchmark owner OFFpoiON:32query/4client/FR-JP/10namespace-window, CoreOFF/PSLOFF. OFF ingest7,25ms,CPU0ms arrotondato,RSS60.698.624byte,nessunDB. ON ingest88,90ms inclusostartupworker,turni32,37/26,47/14,95ms con4/4/2seal e3statuschiusura,CPU188ms,RSS85.565.440byte,DB131.072byte. Nessun refusal/unknown;10NS,catalog4890byte,streakcountry1 e192copie confermate; snapshotM0/rollup uguali. Report security-first-seen-sealer.json con12hash selezionati. Audit è manuale e non aggiunge una transazione al flusso copiato perquery; non benchmark specifico di azioneutente.

Campioni singoli OFFprima/ONdopo non controllati perGC/cache/ordine/filesystem. Nessuno speedup/QPS/latenzaDNS/p95/piccoRSS/costo workerisolato dimostrato. Clocklateness iniettato, non attesa reale; Coreconcorrenza verificata funzionalmente, non loadbenchmarkcombinato/PSL/Pi/ARM/SD/soak/powerloss. Budgetmetadata logici non sono RSS garantito; parentquotarefresh può richiedere stat inventariofisso. Defaultoff/gateM0hardwareDNS aperto; nessuna build/release.


## SEC-02 chiusura automatica: campioni locali

723/723Node finali seriali, zero skipped:699 precedenti+24sealer. Include vero Core ingestion/settlement prima dei seal, parent quota invalidata tra RPC, priorità M0, zeri/countryparziale, capcatalogo/scan/RPC, source changing vs benign pressure, ACKalterati, not-started, veri timeout prima/dopoCOMMIT e recovery senza replay, late gap oltreRAM su streak ancora attivo5window, deduplica/gapprecapture e catalogogrande con vecchiawindow non attestata. Primo run720 era verde ma precedente ai3testaggiuntivi; final723 è il codice stabilizzato. Rossi prima dei fix: cachequota consentiva secondo seal; gapstorico lasciava streak retained; vecchiawindow non attestata impediva quella nuova valida. Nessun budget produzione/heap/watchdog aumentato.

Benchmark adapter+worker aggiornato (non owner):1024query/32batch/3scope, stessoFQDN/2paesi. OFF commit52,78ms(max8,83),complete44,21(max6,89),ingest103,00,CPU94ms,RSS61.906.944byte. ON commit59,57(max9,26),complete46,23(max7,18),ingest216,80,flush69,27 constartupworker,CPU328ms,RSS90.939.392byte. M0snapshot identici;9216copie/9gruppi/18endpoint/6namespace-window/1observeRPC, zero drop; DB94.208byte, tracker3350byte, catalog2966byte/6NS, seen245594byte, buffer11304byte. Report security-first-seen-pipeline.json con13hash selezionati. Metadata minimali non attestanti: adapter da solo non crea seal, verificato0/0.

Nuovo benchmark owner sintetico OFFpoiON:32query,4client, FR/JP osservati,10namespace-window (instance+4client per2kind), CoreOFF/PSLOFF. OFF ingest7,01ms,CPU0ms arrotondato,RSS60.551.168byte,nessunDB. ON ingest94,13ms inclusostartupworker, treturni31,82/26,24/15,22ms con4/4/2seal,3statusreadperchiusura,CPU171ms,RSS85.311.488byte,DB114.688byte. Zero refusal/unknown;10attempt/10NS,catalog4890byte,streakcountry1 verificato,192copie confermate; M0snapshot/countryrollup uguali OFF/ON. Report security-first-seen-sealer.json con11hash selezionati; lateness avanzata dal clock iniettato, NON attesa reale7min o soak. Budget4 massimo, non promessa4 perturno: anche CPUcooperativa/guard possono anticipare lo yield.

Entrambi campioni singoli OFFprima/ONdopo non controllati per GC/cache/ordine/filesystem. Nessuno speedup/QPS/latenzaDNS/p95/piccoRAM/costo isolato worker dimostrato. CPU/RSS campionati del processo, non hardlimit; catalog512KiB e capattempt sono accounting logico. Owner usa tick>=1s e signal2s esistenti, <=4seal+1status quando ha candidati, <=64check e5ms sincroni cooperativi, non hardpreemption di IO. Pruningcatalogo<=768entry una volta per cambiofinestra; invalidazione quota perRPC può aggiungere stat sull'inventario fisso8DB/36file. Nessuna scansione raw o nuovoDNS/timer. Ingest/Core concorrente verificato funzionalmente, non benchmarkloadcombinato/PSL/Pi/ARM/SD/soak/powerloss; gateM0 hardware/DNS aperto e defaultoff. Sezioni seguenti storiche ai rispettivi hash.


## SEC-02 schema4: protocollo persistente verificato

Ultimo adeguamento soltanto al cleanup delle nuove fixture: verifica realpath nella tempdir prevista, prefisso e directory non symlink prima di rimuovere ricorsivamente. Nuovi31/31 rieseguiti dopo il guard, zero skipped; log security-first-seen-windows-cleanup-final31.log. Nessuna modifica runtime dopo il run699. Packaging9/9 finale e12/12hash benchmark correnti, controlli già compresi nei699 (nessun conteggio cumulativo aggiunto).

699/699Node finali seriali, zero skipped:667 precedenti+31window/streak/migrazione+1integrazione M0. Nuovi oracoli: copie vs claim, zero/esclusioni/country, legacy unweighted, CAS dentro BEGIN, copie/namespace/seal/streak/accounting rollback, FULL/BUSY veri, migrazione congelataV3 e rollbackDDL/version, reader brevi/EXPLAINSEARCH, generation/stale/retention, cap sotto3072seal sintetici su768scope/4window e contatore seedato ai massimi1/28/90giorni (NON soak). Interruzioni reali del worker prima/dopoCOMMIT, fase osservata nel sidecar e timeout500ms, record/streak atomici e nessun autoreplay. NON test di powerloss/SD.

Test rosso prima dei fix per zero dopo batch legacy senza pesi e per migrazioneV3 con lastSequence/receipt incoerenti che aveva già committatoV4. Ora intervallo unweighted durevole e controllo atomico primaDDL. Target preliminare93/94: un'asserzione service aspettava schema3, corretta a4, non indeboliti budget. Harness dei nuovi test corretto per clock monotono/cutoff namespace e barrier worker reale (query URL non selezionava la fase; ora sidecar+assert entered). La suite699 sul codice stabilizzato è l'evidenza finale.

Benchmark adapter+worker aggiornato, NON benchmark di seal owner:1024query/32batch/3scope, stessoFQDN/2paesi. OFF commit51,47ms(max8,48),complete40,61(max6,13),ingest99,47,CPU78ms,RSS61.890.560byte. ON commit59,04(max9,34),complete45,53(max7,22),ingest202,06,flush69,98 con startupworker,CPU343ms,RSS90.411.008byte. M0snapshot identici;9216copie/9gruppi/18endpoint/6namespace-window/1observeRPC, zero drop; DB94.208byte(schema4), tracker3350byte, seen245594byte, buffer11304byte. Nessun seal/streak creato dal percorso automatico, verificato0/0: l'owner di chiusura non è collegato. Report security-first-seen-pipeline.json con12hash selezionati, escluso dal package.

Campioni singoli OFFprima/ONdopo non controllati per GC/cache/ordine/filesystem. Nessuno speedup/QPS/latenzaDNS/p95/piccoRAM/costo isolato worker dimostrato. Metadata collector minimali della fixture benchmark non attestanti; test separati esercitano candidatura completa e persistenza. Cap fisico8MiB invariato; nuovi budget payload1MiBseal/256KiBstreak non sono RSS. Nessun carico owner automatico/Corecombinato/PSL/Pi/ARM/SD/soak o hardware DNS misurato; gateM0 aperto, nessuna build Docker.


## SEC-02 tracker RAM: campione locale

Suite finale667/667Node seriali, zero skipped:641 precedenti+19 quality+7 integrazione. Primo giro58/59 mirati ha riprodotto zero falsamente attestabile dopo callback admission mancante; fix invalida anche le finestre zero della provenienza. Aggiunti test per generation/clock recovery e cap globale su quattro slot. Giro intermedio665 verde durante completamento test; solo667 è suite finale sul codice stabilizzato. Packaging hardlink inizialmente EPERM nel sandbox Windows, poi6/6 con esecuzione ordinaria approvata; nessun test rimosso o simulato.

Benchmark adapter+worker aggiornato:1024query/32batch, tre scope, FQDN ripetuto e due paesi. OFF commit67,36ms(max17,74),complete49,39(max7,10),ingest124,47,CPU47ms,RSS61.800.448byte. ON commit92,43(max16,28),complete62,85(max9,89),ingest276,17,flush81,06 con startupworker,CPU359ms,RSS90.353.664byte. M0snapshot identici;9216copie/9gruppi/18endpoint/6namespace-window/1observeRPC, zero drop, DB65536byte. Tracker6righe/3350byte accounting, seen245594byte, buffer11304byte. Report security-first-seen-pipeline.json con11hash selezionati; non incluso nel package.

Questi sono campioni singoli OFFprima/ONdopo non controllati per GC/cache/ordine/filesystem. Nessun speedup/QPS/p95/latenzaDNS/piccoRSS/costo isolato worker dimostrato. La fixture benchmark mantiene metadata collector minimali non attestanti: misura accounting/trasporto, non certifica finestre. Test separati con metadata live/bounded/cursor-window verificano il candidato interno. Nessuna misura owner/Core combinato/PSL/Pi/ARM/SD/soak/powerloss; budget RAM2MiB è accounting logico, non RSS garantito. Nessun budget produzione/heap/watchdog aumentato; nessun build Docker.


## SEC-02 ricevute atomiche copie · 19 dicembre 2026

641/641Node seriali (617+24copie), zero skipped; smokeM0/runtime locale e treE2E finali Core+FirstSeenON/soloCore/OFF PASS, NON Docker. Schema3 solo FirstSeen, legacycopie vuote; upgrade2->3 rollbackfault/BUSY/settings, v1->2->3 in passi atomici. Conteggi rappresentati/unknown, firstlast/receipt/sequence nello stesso commit; retryhistorical non incrementa, pesi alterati conflitto. Workerkillprima/dopoCOMMIT, FULL/BUSY/trigger veri, digestcorrotti, reader rilasciati e EXPLAINSEARCH verificati. Claimwriter corregge race receipt1 controsequence2 dentro il lock, test rosso/verde. Revisione automatica aveva rifiutato l'esecuzione per limiteaccount senza eseguirla; ripresa ordinaria poi approvata, nessun bypass.

Cap64gruppi/128endpoint,2windowUTC5min adiacenti/gruppo,65536pesi/gruppo; copyrows2304 e1048576osservazioni/namespace-window dentro8MiB DB preesistenti. AccountRAM overhead+128byte/gruppo, cap1MiB invariato; mappe non crescono su pause. GC copy<=192righe indicizzate perprune o in batch sotto rowcap, senza nuova transazione; entries/namespace64ciascuno e maintenance<=1/min. FK metadata conservata finché referenziata. Finestra oltre current-2 restituisce not-retained. Generazione/interrupted non azzerati come nuova copertura. Pesi non sono query o unique destinations, unknownclassificato non è transportunknown; nessuna copertura completa/maturità ancora attestata.

Benchmark adapter+worker641 (NON owner):1024query/32batch/3scope/stessoFQDN/2paesi. OFF commit66,72ms max13,25/complete50,16 max8,79/ingest124,87/CPU78ms/RSS61.837.312byte; ON commit70,03 max11,76/complete58,25 max7,87/ingest205,98/flush72,93/CPU266ms/RSS89.534.464byte. M0snapshot identici;9216copie confermate/9gruppi/18endpoint/6namespace-window/1observeRPC, zero drop. Seenaccount245594byte, buffer11304, DB65536. Report security-first-seen-pipeline.json con10hash selezionati, escluso dal package. Prima aspettativa benchmark9copyrows era errata: tre scope*due kind=6namespace; oracolo countryFR/JP distinto dai record positivi lo verifica. Nessun risultato del benchmark fallito dichiarato verde.

Campioni singoli OFFprima/ONdopo non controllati per GC/cache/ordine/filesystem; non speedup/QPS/p95/latenzaDNS/piccoRAM o costo isolato worker. No owner/Corecombinato/PSL/ARM/Pi/SD/soak/powerloss misurati; terminazione worker non è powerloss. Tracker admission/collector e coverage perkind-scope, audit/UI/Info/regole ancora pending; defaultoff/gateM0 aperto. Sezioni seguenti storiche ai rispettivi hash.

## SEC-02 owner runtime e API · 18 dicembre 2026

617/617Node con concorrenza1 (594+22runtime/API+1cadence), zero skipped; smokeM0/runtime locale e treE2E app (Core+FirstSeenON,soloCore,OFF) PASS, nessuna build Docker. GETstatus non apre worker/SQLite; healthcheck bounded usa inventario8DB/36stat/cache1s esistente. Owner dal tick esistente>=1s, prune<=1/min/64righe, nessun nuovo polling periodico. Budget AbortSignal2s perturno più watchdog perRPC; non hardpreemption di IO già iniziato o garanzia di durata suSD. Gate M0/Core a dispatch e tra RPC; nuova attività primaria può sovrapporsi a una RPC già iniziata. Cache quota parent invalidata con attività worker, non per turni vuoti. WAL reale ferma M0/owner senza cancellare dati. Nessuna misura hardware combinata.

Deferred/busy senza mutazioni confermate non consuma cadenza60s: test rosso prima del fix, ritenta al tick successivo senza aumentare batchcap o replay unknown. Preview60s/owner/recoveryRevision/generation/sequence, CAS dentro SQLite e reader rilasciato; body2KiB/rate1s-3s/disconnect, nessuna SQL raw o perquerywrite. Timeout reale dopo commit ->inspectionnuovoowner/markgap/newobservations, non replay. Prima prova combinata interrotta con caso Core fallito e worker aperto: corretti ordine fixture e attesa fine turno, isolato/combinati/suitefinale verdi; non risultato iniziale simulato o budget prodotto alzato. Dettagli nel checkpoint.

Benchmark adapter+worker aggiornato (NON nuovoowner):1024query/32batch/3scope, stessoFQDN/2paesi. OFF commit70,75ms max12,22/complete54,01 max8,38/ingest133,69/CPU94ms/RSS61.702.144byte; ON commit68,22 max9,88/complete57,68 max8,97/ingest195,10/flush62,30/CPU281ms/RSS87.085.056byte. M0snapshot identici;9gruppi/18endpoint/1observeRPC, firstlast/zero drop, seenaccount245594byte/buffer10152/DB49152. Report security-first-seen-pipeline.json con9hash, escluso dal package. Singola misura OFFprima/ONdopo con GC/cache/harness/ordine non controllati, nessun speedup/QPS/p95/latenzaDNS/piccoRAM/costo isolato worker dimostrato. Owner/Corecombinati/PSL/Pi/ARM/SD/coldcache/soak/powerloss non misurati da questo benchmark.

Copie durevoli/coverage perkind-scope, audit recovery completo, UI/Info/regole e hardware restano pending. Nessuna maturity o completezza traffico attestata; defaultoff/gateM0 aperto. Sezioni seguenti storiche ai rispettivi hash.

## SEC-02 adapter postcommit · 18 dicembre 2026

594/594Node finali con concorrenza1 (570+23pipeline+1markLoss), zero skipped; smokeM0/runtime locale e dueE2E app CoreON/OFF PASS, NON Docker. Test ledger/collector/poller/worker veri locali: rollback/cap/dedup/rowidreuse/expiry/timeout/prune, inputcopy e noIO, countryunion/provenance, OFF/ONstessiDNS/GeoIP/frames/Homepage/rawrollup. Due test temporali erano rossi prima del fix: marker espirava prima della tolleranza futura2s e gap veniva troncato a now; ora protezione sino al maggiore tra admission/eventtime+120s e intervallo completo. Budget produzione/heap/watchdog invariati. Queue128/512KiBaccounting, pending2000, seen4096/1MiBaccounting, cleanup64, chunk16/check5ms cooperativo tra query; staging/oggetti/transport aggiuntivi, non tettoRSS o deadline dentro una query. Nessun owner index/nuovi flag; appE2E verifica FirstSeenDB assente anche CoreON.

Benchmark finale scripts/bench-security-first-seen-pipeline:1024query sintetiche committate/enriched in32batch da32, stessoFQDN/2paesi osservati e3scope, OFF poiON nello stesso processo. Snapshot Homepage/countryrollup/eventcount identici, zeroFirstSeenDB/worker prima del tick. OFF commit76,54ms(max14,32),complete59,01(max9,41),ingest145,49,CPU124ms,RSS61.808.640byte. ON commit79,49ms(max13,90),complete67,88(max10,06),ingest227,48,flush68,65(incluso avvio worker),CPU297ms,RSS85.811.200byte.1024copie RAM/9216osservazioni ->9gruppi/18endpoint/1observeRPC, firstlast verificati, zero drop; seenaccounting245594byte, buffer10152prima del flush, DB49152. Report benchmark-results/security-first-seen-pipeline.json con9hash, escluso dal package. Misure singole OFFprima/ONdopo non randomizzate o isolate da GC/filesystem/harness; non claim di latenza DNS, throughput, speedup, piccoRAM o costo isolato worker. NoGeoIP/rete/PSL/Core/UI/ARM/SD/coldcache/soak/p95/powerloss reali. I precedenti report store/buffer restano storici ai propri hash, non benchmark della pipeline corrente.

M0 schema/statement/rollup invariati e nessuna querySQL nuova: readPending PK già esistente. Campi opzionali e payload copiano solo nuovi live postcommit, processing fanout differito; no perquery SQLite, nuove richieste DNS o GeoIP. Scopeclient/segment e countryunknown distinti da dati positivi; esclusioni note non sono perdite. bufferedQueries non prova ricevute durevoli. Owner runtime, gaterisorse combinato con Core/M0, coverage perkind/scope e Info restano da integrare; limite di perdita attuale globale conservativo. Nessuna validazione ARM/Pi/SD/DNS/soak/powerloss, gateM0 aperto e defaultoff. Sezioni seguenti storiche ai rispettivi hash.

## SEC-02 buffer RAM · 18 dicembre 2026

570/570Node finali con concorrenza1 (552+18buffer), zero skipped; smokeM0 e script locale runtime SQLite/MMDB/PSL PASS, nessuna build Docker. Prima suite568/569: marker mancante nel test Alertworker dopo un singolo step; scheduler può restituire delayed/pending entro budget50ms. Il risultato di quel passo non era registrato, causa puntuale non provata. Corretto solo il driver: massimo8step per risposte note delayed/pending, mai retry unknown, watchdog/heap/budget produzione invariati e stesse asserzioni di cancellazione/restart. Isolato10/10 e suite569/569 passati, poi nuova regressione generation18/18 e suite finale570/570.

Buffer cap256gruppi inclusi inflight,1MiB di accounting chiavi/payload con stima overhead; staging128, pacchetti, ricevute e oggetti bounded aggiuntivi, non tetto RSS. Tick esterno dopo60s, massimo4batch/64gruppi/128endpoint, risorse ricontrollate. Oltre120s perdita esplicita anziché replay. Nessun callback IO/DNS/PSL, provato con throw; unknown blocca fino a status/gap espliciti, not-started richiede nuovo handshake prima del retry. Nessun adapter runtime collegato o garanzia di latenza end-to-end.

Benchmark singolo Windowsx64/Node24.24.0:10000osservazioni FQDN positive su2destinazioni/1scope con clock sintetico60s, yield ogni128offer; admission66,52ms, flush66,03ms incluso avvio worker, CPU141ms, RSScampionato80.691.200byte, accountingRAM2312byte, DB45056byte.9998coalescings/2gruppi/4endpoint/1observeRPC, firstlast verificati e zeroDB/worker prima del tick. Report security-first-seen-buffer.json con6hash, escluso dal package. Include harness/GC/filesystem; non throughput reale, confronto seriale, piccoRAM o costo isolato worker; niente PSL/Core/M0/adapter/UI/DNS/ARM/SD/coldcache/soak/p95. Contatori gruppo/endpoint non sono query o novelty. Nessuna nuova prova browser/E2E (runtime/UI invariati); gate M0 aperto e defaultoff. Le sezioni seguenti restano storiche ai rispettivi hash.

## SEC-02 manutenzione e worker isolato · 18 dicembre 2026

552/552Node finali con concorrenza1 (534+8maintenance+10service), nessuno skipped; smokeM0 e runtime locale SQLite/MMDB/PSL PASS, nessuna build Docker. Suite concorrenza2:551/552, API Client History rifiutata per time-budget50ms; file isolato6/6 e suite seriale passati, nessun budget produzione cambiato. Non è garanzia di latenza sotto contesa. Migrazione schema1 rollback completo, receiptTTL24h, prune<=64entry+64namespace/lookahead65 con cursore durevole, workerqueue1/active1/packet2MiB/heap32+8MiB/deadline2s, PSL disponibile/degradata e interruzioni reali prima/dopo commit provati. Nessuna nuova E2E browser; app non collegata, precedenti prove storiche.

Benchmark finale schema2 Windowsx64/Node24.24.0,1024FQDN/1NS:batch128/8tx177,24ms/max28,41ms/CPU125ms/RSS63.246.336byte/DB892928; seriale1/1024tx6544,78ms/max10,92ms/CPU3141ms/RSS64.294.912/DB819200. Report locale security-first-seen.json con3hash, escluso dal package. Misure singole includono filesystem/GC/harness, non confronto controllato o speedup attribuibile rispetto a schema1. Nessun PSL/worker/collector/UI/DNS nel benchmark, nessun target QPS/p95/Pi/ARM/SD/coldcache/soak/powerloss dimostrato. PSL nel worker provata funzionalmente entro limiti heap, senza misura del picco o somma con Core. StorageHealth invariata8DB/36stat/cache1s. Coalescer/copertura/Info/runtime restano pending, defaultoff e gate M0 aperto.

## SEC-02 registro isolato e quota · 18 dicembre 2026

534/534Node con --test-concurrency=2 (515+17registro+2storage), smokeM0/runtime locale ed E2E app CoreON/OFF PASS. Prima suite533/534: un profilo client time-budget sotto carico parallelo; isolato20/20 e suite controllata passati, nessun budget produzione alzato. Quota8DB/36stat, cache1s36/36/72 a0/999/1000, WALfirstSeen reale ferma M0 prima del fetch e recupera senza cancellare righe. CapregistroDB8MiB+journalpot8,8192entry/4MiBlogici,768NS/512KiB,batch128,receipt128KiB,prune64; statement riusati senza lettori mantenuti, EXPLAINSEARCH perget/prune. Registro ancora non costruito dall'app.

Benchmark singoli FQDN1024/1NS: baselinebatch128192,93ms/8tx max28,56CPU141RSS64.233.472byte; seriale4676,16ms/1024tx CPU2297. Finalebatch128134,69ms max20,19CPU62RSS53.202.944/DB884736byte; seriale5444,04ms max12,40CPU2375RSS53.993.472/DB811008byte. Include harness/GC/filesystem; non controllo coldcache o confronto attributivo della sola cache, nessun claim generale di speedup/RAM (seriale peggiorato). Report baseline/finale con3hash. Nessun PSL/Coreworker/collector/UI/DNS nel benchmark, nessun p95/QPS/Pi/ARM/SD/soak/powerloss o nuova prestazione del detector. Cleanup receipt/namespace, coverage e driver da completare. Defaultoff e gate M0 aperto.

## SEC-02 PSL pura · 18 dicembre 2026

515/515Node pertinenti (502+13PSL), smokeM0 e script runtime locale SQLite/MMDB/PSL PASS, nessuna build Docker. Bundle352975byte/10602regole con pin/version/licenza; parser max1MiB/40000linee/20000regole, input1024byte/127label, lookup senza file/DNS. Oracle full-list solo nei test, non nell'app. Benchmark singolo win32/x64/Node24.24.0: load28,15ms,30000registrable117,13ms (25000noti/5000unknown/5004distinti),30000FQDN37,68ms, CPUprocesso250ms,totale192,21ms, RSS52.948.992→81.612.800byte/heapdopoload9.266.616byte. Include harness/generazione/GC, non picco o costo isolato parser; report locale con5hash. Nessun registry/workerCore/collector/UI/DNS/ARM/SD/coldcache/soak/p95 o throughput produzione provato. Nessun nuovo E2E UI, sorgenti applicativi non collegati al matcher; evidenze precedenti storiche. Defaultoff e gate M0 aperto.

## M2A recupero operatore · 18 dicembre 2026

502/502 Node pertinenti (490+12recovery), smokeM0, browser OFF/ON e due E2E app ON/OFF PASS. Preview SQL LIMIT3 per rifiutare oltre2hot, metadata senza payload e reader rilasciato; massimo2azioni target visibili, zero rawscan/richiesteDNS nuove, nessun polling. Gate M0/worker e ratepreview1s/mutazione3s, stessa queue/heap/deadline. CAS ricontrollata prima della perdita nella transazione; buffer RAM sano rifiutato. SQLite BUSY e watchdog dopo audit verificano outcomeunknown e retry solo dopo refresh esplicito, non autoripresa. Nessun nuovo benchmark CPU/RSS/p95/QPS o runtime193scope con fonte/M0 concorrenti, nessuna misura ARM/Pi/SD/DNS/soak/powerloss. Report precedenti storici ai loro hash. Defaultoff e gate M0 aperto.

## M2A runtime opt-in e APIstatus · 18 dicembre 2026

490/490 Node nella suite ampia, poi20/20 mirati già conteggiati dopo cache/owner guard; smokeM0, script browser Alert Center OFF/ON e due configurazioni E2E app ON/OFF PASS (ON ripetuto sul sorgente finale). Collector reale73poll/0raw/learning senza richieste extra, WAL reale/priorità M0, race admission e status, shutdown e cache-epoch verificati. Stato istanza legge <=2hot e un PK<=4KiB, senza reader mantenuto/rawscan; cache<=1s invalidata da operazioni worker, nessun polling UI. Gate buffer cap250eventi/256KiB e un quarto profilo, stessi cap Core/Alert e tick esistente. Nessun nuovo benchmark CPU/RSS/p95/QPS o runtime193scope con fonte/M0 concorrenti; report precedente storico ai suoi hash. Nessuna misura ARM/Pi/SD/DNS/soak/powerloss. Defaultoff invariato, hardware e gate M0 aperti.

## M2A carico combinato capture/controller · 18 dicembre 2026

scripts/bench-security-controller.mjs PASS su Windows x64/Node24.24.0: 60000 eventi su due finestre, 128 IP/64 segmenti, baseline offline validate sintetiche (36 campioni/tre weekday/mean1), fonte/metadata sintetici; componenti capture/quality/controller/worker/provider/SQLite reali. 386 valutazioni, 193 watch e 193 anomalous, 193 alert/ricevute durevoli e baseline invariate. 108 tick paced25ms con clock sintetico+1s, scheduling7990,18ms/max tick77,12ms, ingest2173,85ms/flush30,06ms, CPU5172ms, RSS massimo campionato121098240byte, totale10328,22ms. Checkpoint142181/142185byte, Core1785856byte, Alert516096byte; loop724campioni/maxdelay30,45ms include harness/GC, non DNS. Report locale con19hash selezionati, nessun confronto controllato o claim hardware.

Tre tick resource-gated senza job verificati; nessuna fonte continua concorrente o pressione fisica M0/SQLite. Due nuovi hardkill postcommit verificano ledger integro/startupunknown/futurozero osservato, non power loss. 480 Node unici complessivi, ultimo comando11/11 (nove packaging ripetuti). Baseline non apprese dal collector; nessuna misura ARM/Pi/SD/DNS/soak o p95. Default runtime inactive.

## M2A recupero esplicito di gap · 18 dicembre 2026

478 test Node unici: 447 nella suite ampia e 88 finali con 57 sovrapposti; smoke M0 e browser Alert Center OFF/ON PASS. Dodici nuove prove gap includono tre watchdog reali dopo i commit loss/audit/consume, rollback, SQLite BUSY, quote e dati corrotti; una nuova prova controller verifica ripresa e learning futuro. Recupero di un target via lookup PK e transazioni brevi separate, nessun rawscan o richiesta DNS, cap invariati. Ricevute/audit nei budget esistenti, deduplica non permanente. Nessun nuovo benchmark CPU/RSS/p95/QPS o combinato 193 scope, nessuna misura ARM/Pi/SD/DNS/soak o power loss. I report scheduler storici non misurano il nuovo recupero o il controller completo. Runtime applicativo ancora inactive.

## M2A controller tick · 18 dicembre 2026

435/435Node main+30M0specifici=465unici, smokeM0 e1E2Elegacy PASS. Controller una esecuzione, cadenza minima1s, metadata2hot, <=2mutazioni dopo read, nessun nuovo timer o rawscan; scheduler conserva16scope/50mscooperativi.13nuove prove incluse73pollCollector reali/0raw/1zeroattestato/73request e timeout dopo beginzero senza baseline. Dirtycheckpointminuto, pendingirreparabile non riflushato inloop, incomplete richiede recovery. Nessun benchmarkController+capture193scope/maturealert/pressure,p95/CPU/RSS/QPS,ARM/Pi/DNSreale/soak. Default appinactive; E2Eoff non dimostra l'attivazione Securityruntime né autoripresa dopo crash.

## M2A quality incrementale · 18 dicembre 2026

422/422Node main +42/42quality/M0 (12quality già nel main,452unici), smokeM0 PASS.3bucket RAM,64intervalli/finestra coalescenti,100metadata×100gap cap/batch; overflowrefusal unknown e no prefixhealthy.61poll fixtureCollector reale,0rawinsert/0Securityworker prima close, prima finestraunknown/secondaattestata, zeroextraquery e no rawscan. Pending/queue/inflight obbliga degraded e metadataweak/gap non certifica zero. Nessun benchmarkCPU/RSS/p95 combinato o ARM/Pi/DNSreale/soak; cap e provefunzionali non sostituiscono misure hardware. Nessun nuovo browserE2E; front/default non modificati. Report scheduler storici non misurano quality tracker.

## M2A adapter Security Capture · 18 dicembre 2026

410/410Node suite+30/30Node M0specifici (440unici), smokeM0 e1E2Elegacy passati. Callback soloRAMcopy, max2000pending,queue+inflight256/1MiB e batch32; workerstart differito. Nuove fixtureCollector/poller IP/misto OFF/ON mantengono2querylogrequest,2/4GeoIPlookup,0CNAMEresolve e stessi frames/Homepage/rawrollup: evidenza funzionale locale, non soak/QPS/ARM/DNSreal. Nessun nuovo benchmark193scope/capturecombinata/p95/CPU/RSS/hardware. Report fullscheduler precedente ora storico agli hash worker/service precedenti; non attribuirgli misure dell'adapter. Perdita segnalata e persistita o captureIncomplete, mai qualità completa dedotta da acceptedcount/zero.

## M2A scheduler completo193scope/duebucket · 18 dicembre 2026

Nuovo bench-security-scheduler.mjs:Node24.24.0 Windowsx64,worker/Core/AlertStore/provider reali,2bucket×30000facts,128IP/64segmenti,193learning scope ciascuno;25ms fra<=96job. Due PASS: baseline79job/50processed0/scheduling7221.1392ms/max78.1782ms/CPU6531ms/RSS105697280byte; finale91job/45processed0/scheduling6522.6785ms/max76.3387ms/CPU5110ms/RSS112443392byte. Finale startup81.6116/ingest2388.9886/flush25.1441/total9059.1313ms.2consumati/386delivery+evaluationspreclose/193retainedpostprune/0alert. ~10%elapsed/~22%CPU in meno nel singolo confronto, ma piùjob/RSSsample: non generalizzare. Cache privata1bucket e pending16 riducono decode/replay; processed0 può includere valutazioni committate, non garantita assenza starvation o deadline50ms. Reader sempre rilasciato.395Node passati.

Report security-scheduler-baseline.json e security-scheduler.json hanno15hashselezionati,finali ricontrollati. Conservati initial-diagnostic (assertion errata postcloseprune) e pending-only-diagnostic (96job esauriti,1bucketconsumato), entrambi NON PASS. No report sovrascritto per mascherare errori. Nessun collector/UI/HTTP/DNS,193anomaly delivery,pressione/backlogcombinata,p95/statistica,runtimeARM/Pi/SDcard/soak/powerloss misurati; RSScampionato interoprocesso,non OSpeak. Non utilizzare i numeri del microbenchmark batch precedente come misura del percorsoattuale.

## M2A pannello AlertCenter · 18 dicembre 2026

391/391Node(387base+4uivalidators), script browser OFF/ON con100alert sintetici e unE2Eapp legacy passati. Manual reads solo a richiesta, statusGET su apertura, nessun polling; DOM sostituito per pagina <=16card/32audit, singola richiesta, generazioni/abort, rate locali1s/3s/500ms più guard server.5temi/390px/1280px e screenshot locali verificati; nessun overflow. Queste prove non misurano fullscheduler193scope/duebucket/controller+provider o CPU/RSS/p95/ARM/DNS/soak. ON usa fixture isolata: non prova la raccolta Security Core nel processo applicativo.

## M2A letture e API AlertCenter · 18 dicembre 2026

387/387Node passati (372base+9pages+6API). List65metadati,max64decode/16record8KiB; sparse100eventi provati in64+36 senza scansione completa per richiesta. Audit32record1KiB,PKid e recent/status rangeSEARCH senza SCAN/TEMP B-TREE, nessun reader mantenuto. Indice su <=1024alert astartup dopo verifica cap; noM0scan. Rate list/read1s,audit3s,azioni500ms; body8KiB,noinflate, stessa queueworker. UnE2Eapp DefaultAlertOFF passato con auth/TOTP/restart/Resources/Homepage/mappa/globo/temi/mobile e nessun DBsecurity creato. Nessun p95/CPU/RSS/benchmarkcontroller+provider193scope o UI AlertON/ARM/Pi/DNS/soak nuovo: cap e queryplan non provano latenza hardware.

## M2A worker AlertCenter opt-in · 18 dicembre 2026

372/372Node (362base+10worker) passati. Worker reale, soglia50ms cooperativa/16scope, stessa coda oneactive/onequeued e heap32+8MiB. Qualità per finestra esatta, pressione companion reale nell'inventario, SQLiteBUSY/cross-store epoch e timeout/cancel dopo commit verificati; restart con nuovo owner produce perdita esplicita, non replay illimitato. Nessun benchmark integrato/p95/CPU/RSS del nuovo ramo, browserE2Eapp, ARM/SDcard/DNS/soak; non trasferire i microbenchmark precedenti al controller+provider. FULL dei singoli store resta prova distinta dal worker nuovo. Nessun carico extra AdGuard: ramo non collegato al collector, solo fixture locali.

## M2A quota e provider persistenti isolati · 18 dicembre 2026

362/362Node passati. Inventory AlertStore include db/wal/shm/journal:32stat al campione fresco e zero a999ms,64cumulative a1000ms; no directoryscan attiva/creazione DB, cache1s invariata. WAL reale ferma M0 prima del fetch e recupera senza cancellare righe. Provider aggiunge lookup PK<=4KiB per risultato, senza snapshot di lettura aperto o lettura raw/checkpoint; EXPLAIN ricevute/prune AlertStore usa SEARCH senza SCAN/TEMP B-TREE. Due hardkill AlertStore verificano rollback precommit e replay postcommit senza duplicazioni, non crash totale worker/powerloss. Nessun nuovo benchmark del controller/provider completo o browserE2E/ARM/DNS/soak; non trasferire i numeri batch storici a questo percorso. Cap DB32+16MiB e rispettivi journal potenziali32+16MiB contano insieme al resto del volume; quota globale può rifiutare prima del cap locale.

## M2A AlertStore isolato · 18 dicembre 2026

349Node passati(341base+8storealert). SQLiteBUSY/FULL reali,rollbacktriggeraudit ecap,ownerfence/reopen/dedup/epoch/prune verificati;nessun benchmark/hardkill AlertStore/E2Eapp/Pi/DNS/soak. DB16MiB+journalpotenziale16MiB,globale non ancora inventariato. Prune32/tabella,lookupPK;worstcase/cardinality/backlog eplanindexed da misurare prima runtime.

## M2A lifecycle puro · 18 dicembre 2026

341Node completi passati(332base+9lifecycle),poi9lifecycle dopo selezione finale campi evidence. Segnale4KiB/record8KiB sono cap strutturali,non budget del centro alert completo. Nessun nuovo benchmark/storelifecycle/processrestart/E2Eapp/ARM/DNS/soak;reducer puro non collegato. Persistence/eventreceipts/audit e quote da misurare prima runtime.

## M2A scheduler isolato · 18 dicembre 2026

332Node passati(324base+8scheduler). Closed+lateness,16scope/chiamata,qualità/lifecycle/delivery gating,cancel/epoch/timebudget/replay verificati. Non benchmark del controller completo o garanzia50ms/Pi;preparazione può esaurire budget e richiede defer senza tightloop. Provider devono essere sincroni bounded/locali. Il confronto2,24vs1,23s sotto riguarda la solaRPC batch,non questo percorso aggiuntivo. Runtime scollegato.

## M2A valutazione batch · 18 dicembre 2026

324Node passati. bench-security-core-worker.mjs seriale e --batch,stesso codice/input30000query/193scope in due processi locali Windowsx64/Node24.24.0. Serial:evaluate2244,452ms/CPU2970ms/RSSmax104742912byte. Batch16:evaluate1231,301ms/CPU1858ms/RSS96026624byte;~45% elapsed inferiore nel singolo confronto. Ingest786,277vs790,853ms. MaxRPC15,740ms seriale per1scope vs57,850ms batch fino16scope;la soglia50ms è cooperativa,non deadline rigida. Reportsecurity-core-worker e security-core-worker-batch con10hashselezionati,nessun pacing/p95/randomizzazione/ARM/SDcard/DNS/soak o carico combinato. Dati del precedente run restano storici.

## M2A worker/store · 18 dicembre 2026

321Node passati. node scripts/bench-security-core-worker.mjs;report security-core-worker.json,10hash selezionati. Unico run Windowsx64/Node24.24.0,30000query/193scope learning,nessun pacing. Startup56,491ms,ingest913,106ms,flush12,292ms,evaluate2384,713ms/maxsingola16,189ms,checkpoint142181byte,DB1146880byte,CPU2875ms,RSSmaxcampionato98160640byte,total3400,288ms.1138RPC/0errori/workerclosed. Non QPS/ARM/DNS/soak/coldcache;RSS interoprocesso incluso worker. Dominante ricostruzione checkpoint per scope:batch bounded/cachevalidata/cancellazione da implementare e confrontare prima runtime. Nessun claim miglioramento o deadlineSQL.

## M2A accumulatore isolato · 17 dicembre 2026

316/316Node passati(310base+6accumulatore). Pending/dedup/seed/loss-failure/2bucket/flushcadence/snapshotfailure eRPC ingest reali verificati. Nessun nuovo benchmark CPU/RSS/SQLite/QPS/DNS/ARM/soak oE2Eapp. Massimo2buffer e32eventi/RPC sono cap strutturali,non misura latenza/RSS o deadlineSQL. Expiry/rollover/cap2/pressure eACKmanager richiedono prove dedicate prima di runtime.

## M2A quota globale · 17 dicembre 2026

310/310Node passati;quattro nuove prove inventorySecurityCore/WALreale/workerstartup/closepressure. Campione attivo28stat noti (prima24),cache1s;prova instrumentata28/0/28 ai tempi0/999/1000ms,nessuna directoryscan o creazione DB. Copie separate<=512voci/minuto invariate. UnE2Elegacy con proiezioni off/feedmisto e inventario API passato. Nessun nuovo tempoCPU/RSS/QPS/IO/DNS/ARM/SDcard/soak;numero chiamate non è misuraNAS/Pi. Detector non attivato.

## M2A worker/service isolati · 17 dicembre 2026

306/306Node passati(299base+7worker). Unactive+unqueued,packet2MiB,heapV8old32/young8MiB,watchdogdefault2s verificati tramite trasporto riusato e fault sul worker reale. Non sono limiti RSS,deadlineSQLite rigida o misuraPi. Persist/restart,queuepressure,lostcommittedACK eactivecancel/pending recovery coperti;nessun nuovo benchmarkCPU/RSS/QPS/IO/collector/DNS/ARM/soak oE2Eapp. Quota globale e manager ancora pending,modulo scollegato.

## M2A store isolato · 17 dicembre 2026

299/299 Node passati,17prove store nuove. BUSY/FULL SQLite reali,processi figli arrestati dopo pending/commit,baseline matura/restart/gap,rollback e SEARCH indicizzati verificati. Nessun benchmark store/worker o nuovo E2E;durata test non è latenza operativa. Evaluate ricostruisce checkpoint per scope:batch/caching bounded e193scope/2bucket/frammentazione da misurare prima di runtime. DB32MiB+journalpotenziale32MiB non ancora quota globale,modulo scollegato. Report aggregation sotto riferito ai suoi hash storici,non al nuovo store/helper exports.

## M2A aggregazione isolata · 17 dicembre 2026

282/282 Node passati. node scripts/bench-security-aggregation.mjs;report benchmark-results/security-aggregation.json,otto hash selezionati ricontrollati. Node24.24.0 Windowsx64,processo warm unico,128IP/64segmenti/193scope;etichette rate generano conteggi di cinque minuti senza pacing. Non QPS sostenuto o confronto normalizzato.

| Fixture | Eventi | Record ms | Max batch32 ms | Checkpoint byte | Restore ms | CPU ms | RSS max campionato byte |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Eco | 3000 | 43,098 | 3,633 | 142202 | 6,910 | 95 | 61136896 |
| Balanced | 7500 | 70,263 | 1,314 | 142457 | 4,055 | 78 | 69058560 |
| Performance | 30000 | 294,087 | 3,268 | 142718 | 3,165 | 468 | 84107264 |

HLL256 stima2779/7146/28643 domini su3000/7500/30000 noti;errore standard teorico6,5%,non garanzia per campione. Primo bitmap1024 saturava a7500 e dava solo lowerbound1024;scartato prima di runtime per HLL,non rerun per ridurre tempi. Checkpoint passa da~92a~143KiB,CPU non migliora artificialmente. RSS intero processo/GC non controllata;nessun worker/SQLite/collector/HTTP/DNS/ARM/SDcard/soak o p95. Worst-case receipt fragmentation,cardinalità globale,due bucket e carico combinato restano da misurare prima del runtime.

## M2A contratto puro volume · 17 dicembre 2026

269/269 Node passati:254regressioni+14volume+1packager. Stato singolo<=4KiB/28date e algoritmi senza rawscan/I/O/rete/timer verificati nel contratto puro;non e un bound del detector completo o della cardinalita globale. Nessun nuovo benchmark CPU/RSS/SQLite/HTTP/E2Esecurity,nessuna misuraARM/SDcard/DNS/soak. Il modulo non e costruito dal runtime;storage incrementale,worker,scheduler e protocollo SEC-A/B restano da realizzare e misurare. I risultati precedenti restano ai rispettivi hash.

## NET-03 marker esclusioni non-IP · 17 dicembre 2026

254Node finali passati;subset pipeline21/21 successivo esteso con parity mixedoff/on conserva requests/lookup/DNS,raw/Homepage/legacyWS:2/2/0 IPsolo e2/4/0 IP+non-IP. Marker callback64byte,stessa queue256/1MiB e32/RPC;test coalescing misura una sola noteSourceExclusion/ora anche da seed,non una per evento.3scenari Edge con worker/API/SQLite reali passati. E2E on con proiezioni/feedIPsolo passato prima del campo additivo markerScope;on indipendente feedmisto eoff feedmisto passati sulla versione finale. ErroriBUSY/unknownACK/overflow/expiry rifiutanoora,non carico DNS extra. Nessun nuovo benchmark CPU/RSS/QPS/IO o garanziaARM/SDcard/DNS/soak/carico combinato. Misure dei checkpoint precedenti restano fotografie degli hash riportati.

## NET-05 API/editor · 17 dicembre 2026

246/246 Node passati,3scenari browser dedicati e3E2E app reali con feed/MMDB sintetici (on con proiezioni,on indipendente,off). Manual declaration UI/restart,auth/off/no-extra-history-read,409/lostACK/pressure/settingscap/fallbackcorrupt/alias preservation verificati. Ultimo WeakMap di riselezione coperto dal browser dedicato dopo E2E. Cinque temi/mobile/desktop e screenshot chiaro/scuro ispezionati. Nessun nuovo benchmark o claim costo totale/latencyDNS/Pi/ARM/soak;IO settings sincrono/manuale con cap256KiB,guardstorage e nessuna chiamata extra DNS. Dettagli e limiti in IMPLEMENTATION_STATUS.

## NET-05 modello isolato · evidenza precedente del 17 dicembre 2026

240/240 Node finali passati:230regressioni+9modello+1packager. Modello non costruito dal runtime,nessun nuovo benchmark/browser o prova off/on integrata;cap256entry/64KiB verificati,non misura latenza DNS o costo su Raspberry. Tre scenari browser NET04 restano riferiti al checkpoint precedente. Benchmark nomi sotto invariato e5hash ancora coerenti.

## Nomi vuoti e ambigui · 17 dicembre 2026

230/230 Node e3scenari browser dedicati passati; nessun nuovo full-app E2E. Dettagli e limiti in IMPLEMENTATION_STATUS. Il report client-names.json ora misura anche512rimozioni: Node24.24.0 Windowsx64,512nomi/256override/settings252.406byte;5campioni warm128osservazioni,observe0,363–1,358ms/flush3,934–5,622ms. Due pagine negative256+256:observe1,696ms/flush2,766ms,nomi finali0/settings189.139byte. CPU32ms,total32,018ms,RSSmaxcampionato66.793.472byte. Cinque hash input nel report. Singolo run sintetico aggiornato al codice, non confronto statisticamente normalizzato, p95,coldcache,ARM/SDcard,HTTP/collector/DNS oRES. Defaultoff,cap/cadence e limite IO sincrono restano.

## Import nomi passivo · evidenza precedente del 17 dicembre 2026

222Node passati (202base+7names+13upstream/health). Tre E2E app reali:nomi on con history/geography/segmenti on;nomi off con historyon/geographysegmentsoff;nomi on ma historyoff (nessun adapter). Persistenza nomi/querylog + aliasmanuale prioritario + riavvio,TOTP/sessione/Homepage/quota/map/temi verificati;nessuna chiamata extra rispetto alla raccolta. Loopback off/on confronta DTO esattamente e2richieste,counter4 con altri2faultobserver sync/async,non e benchmark pipeline/M0/DNS.

node scripts/bench-client-names.mjs,report benchmark-results/client-names.json con hash attuali:Node24.24.0 Windowsx64,512nomi/256override,file settings252.406byte,5campioni warm locali da128osservazioni+flush. Observe0,214–0,319ms,flush3,967–4,885ms,CPU16ms,total26,635ms,RSSmaxcampionato67.035.136byte. I campioni precedenti prima degli ultimi aggiustamenti includevano max13,142ms mentre E2E era attivo;non confronto statistico/cherry-picked p95. Report finale e singolo run aggiornato agli hash finali,non costo sostenuto HTTP/collector/MMDB,latencyDNS,coldcache,ARM/SDcard/soak oRES. Synchronous write sullo storeconfig esistente non ha hard-deadline IO;defaultoff,cap256KiB/cadence60s e hardwaregate aperto.

## Metadata manuali HTTP/editor · 17 dicembre 2026

202test Node passati:197regressioni+5API metadata. Auth/off/body2KiB/Origin/revision409/restart/clear/save-failure e overlay immutabile scoped verificati. Browser dedicato off/on con35IP,paginazione,alias/icona literal/textContent,conflitto esterno,reload che scarta edits,clear,commit riuscito seguito da exception prima risposta503 e recupero senza auto-retry,nessun ulteriore read storico. Editor aperto nei5PRESETS veri,mobile390/desktop1280,no overflow;due screenshot sintetici ispezionati fuori checkout. Tre E2E app reale passati (client on con altre proiezioni,on indipendente geografia/segmenti off,client off):alias/icona salvati via editor e conservati attraverso TOTP/config/sessione/riavvio,API anon401/off404,regressioni Homepage/map/globe/temi/quota. Nessun nuovo benchmark o costo hardware/DNS/ARM/RES;import nomi passivo sempre disabilitato,flush cache isolato.

## Metadata client isolati · 17 dicembre 2026

15prove nuove su modello e store settings reale:saves/restart,errore reale rename atlas.json contro directory temporanea,rollback alias/auth e retry pending,scope istanza/revisioni,TTL e clock rollback,queue128,cap256override/512nomi/64KiB perrecord,bytecap raggiunto prima entries con Unicode,merge latest e nessuna eviction manuale. observePassive RAM-only e coalescing nome uguale1ora verificati tramite contatore write. Nessun hook runtime/HTTP/UI/normalizzazione o raccolta aggiunti;non e un benchmark. Prima attivazione misurare flush dell'intero atlas.json e pressione/backup,frequenza/lifecycle,provenance e privacy;nessuna prova hardware o di import AdGuard reale.

## HTTP e pannello Client Explorer · 17 dicembre 2026

182test Node (176regressioni+6HTTP auth/body/origin/rate/defer/abort) passati;fixture browser off/on con worker/SQLite reali,nessun fetch automatico,paginazione/selezione esplicite,provider dedup,coverage/unknown,HTML letterale,malformed response e stale abort. Cinque PRESETS reali applicati via variabili CSS,mobile390px e desktop1280px,checkbox<=20px e nessun overflow orizzontale. Screenshot diagnostici midnight/daylight ispezionati fuori checkout;nessuna misura contrasto automatica o hardware dichiarata. Tre E2E app reale passati:client on insieme network+segment;client on con geography/segments off;client off. Verificati pannello/API directory/profilo attraverso cookie reale,flag off404/nofile,quota/persistenza/restart e regressioni login/TOTP/sessione/temi/Homepage. Le sole ultime rifiniture testo/provider riusato/stile pulsanti sono state verificate dal browser dedicato dopo E2E,senza ripetere l'intera suite app. Directory rate5s e profilo60s per processo;reader e watchdog come checkpoint precedente. Nessun nuovo benchmark/costo totale/DNS/ARM/RES,nessun gate M0 chiuso.

## Letture client nel worker · 17 dicembre 2026

176test Node passati,inclusi19 nuovi directory/profilo. Weighted1milione senza espansione,48ore virtuali SQLite per trend,warm-up/gap/assenza/unknown,ASN senza GeoIP,congiunzioni,registry prima topK,current pending,paginazione/corruzione,129ASN/cap,cancellazione/deadline cooperativa,owner handover e RPC reale con close verificati. Payload SQL realmente oltre2MiB rifiutato prima decode con reader rilasciato;test cumulativo tra periodi usa anche un contatore byte sintetico per verificare maxBytes residuo (non throughput o fixture grande valida). Directory max64+lookahead,registry max2.048 con indice last_ms;profile2.048pattern/8.192associazioni/128righe/256KiB/50ms e watchdog2s. Nessun nuovo benchmark o E2E browser;precedenti report e tre E2E restano evidenze dei rispettivi checkpoint. Misure full-load,simultanee,ARM/DNS e protocollo RES pending. API e UI profilo non ancora presenti.

## Aggancio client M0 · 17 dicembre 2026

157 test Node passati, inclusi20 pipeline con commit raw/enrichment reali SQLite. Comparazione Collector/Poller off/on:2richieste upstream,2lookup GeoIP,0risoluzioni aggiuntive,raw/rollup/Homepage e frame WebSocket legacy identici; una classificazione/query solo con cattura on. Questo e un invariante su fixture piccola, non una misura DNS/throughput. Cap250 ordinario senza loss,burst300 con refusal esplicito,rollback,prune,pressure,expiry,ACK persi,ticket dopo ID reuse,worker read stall e SIGKILL postcommit verificati. Tre E2E real app Edge con MMDB/AdGuard sintetici:client on insieme network+segment history;client on con geography/segments off;client off. Verificati flush periodico senza letture profilo,quota5sidecar,riavvio,auth/TOTP/sessione/temi/Homepage. Su Windows child.kill non prova shutdown graceful Unix; close coordinato e worker exit coperti dalle fixture Node. Nessun nuovo benchmark del costo totale delle proiezioni simultanee; vecchi report restano storici. ARM/DNS e protocollo RES pending.

## Aggiornamento policy client · 17 dicembre 2026

TTL inattivita registry30giorni e metadata freshness aggiunti dopo i due report client sotto. Quei numeri/hash restano evidenze degli snapshot precedenti, non benchmark del codice corrente: non rigenerati per una modifica senza aggancio runtime. Nuova pulizia indicizzata<=16 righe per registry per tick/write; EXPLAIN, cap per chiamata, backlog, rollback con trigger reale, scadenza logica in pressure e rientro dopo expiry verificati con fixture SQLite. Indice additivo first_seen_last inizializzato anche su ATCL1 esistente; nessun costo DNS, ARM o protocollo RES misurato qui. Feature resta non collegata all'applicazione.

## Worker client isolato · 17 dicembre 2026

node scripts/bench-client-history-worker.mjs; report benchmark-results/client-history-worker.json. Node24.24.0 Windows x64,1.024 eventi programmatici reali x8IP x2destinazioni correlate,32 ingest RPC. Startup63,578ms,ingest62,307ms,flush9,222ms,read client1,406ms,restart/retry69,564ms.128 query/8recent per client selezionato,1.966byte risposta,DB61.440byte,RSS massimo campionato83.746.816byte,CPU343ms,total235,069ms. Riavvio deduplica il ticket persistito; finalStats closed/workerAlive=false. Una misura locale, non carico sostenuto/QPS,cold cache,M0/postcommit/HTTP/DNS/GeoIP/ARM o protocollo RES. Nessun altro benchmark precedente rigenerato. La fixture a64destinazioni per pattern verifica separatamente il rifiuto byte prima del cap512 pattern.

## Store client isolato · 17 dicembre 2026

node scripts/bench-client-history.mjs; report benchmark-results/client-history-store.json con hash attuali. Node24.24.0 Windows x64,48 snapshot x8 IP x1.000 pesi virtuali/client/ora e8 fatti recenti/client/ora,2destinazioni. I384.000 non sono query realmente ingerite o QPS. Payload normalizzati per client/ora, una sola copia fisica; nessun worker/capture/HTTP/DNS/GeoIP/ARM/produzione. Write460,417ms. Recovery intera24h17,140ms/335.256byteSQL e48h30,065ms/669.596byte; profilo singolo24h2,489ms/41.856byteSQL e48h2,639ms/83.585byte. EXPLAIN usa PK ore e indice client+ora. DB856.064byte,RSS massimo campionato73.637.888byte,CPU407ms,total539,638ms.

Singolo campione, non confronto statistico o carico continuativo/cold cache/cap massimo/RES. Include ricostruzione globale e controlli recent/receipt; client read non scarica gli altri IP. Synchronous fixture only: isolamento worker, watchdog, quota globale registrata, postcommit e profilo runtime non sono ancora presenti.122 test pertinenti passati; hardware/DNS e uso simultaneo delle proiezioni restano aperti, M0 non certificato.

## Reducer segmenti storico · 17 dicembre 2026

Comando node scripts/bench-segment-history-ranking.mjs; report benchmark-results/segment-history-ranking.json con hash attuali controllati. Node24.24.0 Windows x64,168 snapshot orari reali SQLite x8 pattern pesati25.000,4 segmenti,2 destinazioni correlate. I33,6milioni sono pesi virtuali, non ingest/QPS di query. Fixture legacy intenzionalmente priva di tracked receipts: contatore untrackedHours visibile. Scritture1.587,526ms,startup71,062ms; richiesta24h pronta24,491ms,4,8milioni pesati/4righe/6.320byte,confronto pronto. Richiesta7d rifiutata con segment-history-time-budget in50,919ms: non e un risultato riuscito o vuoto. Budget50ms non aumentato per far passare il campione. RSS101.150.720byte,CPU1.048ms,total1.763,216ms,worker realmente chiuso; DB nel report.

Un singolo campione, niente mediana/p95 o cold cache verificata,concorrenza HTTP/UI,DNS/ARM/RES,cardinalita massima o produzione. Fixture piccole verificano7d pronto; benchmark dimostra il rifiuto esplicito su questo insieme piu grande. Test dimostrano result-byte cap e budget SQL cumulativo prima del fetch precedente. L'ammissione consente un buffer ordinario entro250eventi/256KiB e25% cap senza backlog enrichment; E2E esercita il feed attivo, ma non chiude il protocollo prestazionale. Report capture/store dei checkpoint precedenti rimangono riferiti ai propri hash, non al sorgente corrente dopo le nuove letture/metadata.

## Cattura segmenti postcommit · 17 dicembre 2026

Comandi `node scripts/bench-segment-capture.mjs off` e `on`; report `benchmark-results/segment-capture-off.json` e `segment-capture-on.json` con hash sorgenti. Fixture locale:1.024 righe M0 effettive,2 lookup programmatici/query,8 pattern,1 CIDR compilato,batch<=250 e drain worker tra batch; prepare/poller headless e commit reali SQLite. Non HTTP collector o rete/DNS/GeoIP esterni, non carico simultaneo UI, configurazione massima, QPS sostenuti, cold cache, ARM o budget RES. Off/on sono processi e campioni distinti; confrontare il costo locale non prova una regressione o un miglioramento statistico. I report di worker/store del14dicembre restano evidenze dei relativi snapshot, non benchmark dell'aggancio corrente.

Controlli invarianti:1.024 raw,2.048 lookup,Homepage1.024,8 pattern nello storico acceso,nessuna perdita,worker realmente chiuso. I numeri aggiornati sono nei due report; nessuna soglia DNS o gate hardware viene chiusa dal benchmark. Restano cache quota1s/20stat fissi,DB storico32MiB,2buffer,cap pattern/byte e lettura2MiB. Il campione a8pattern non misura saturazione cardinalità o frammentazione massima, per le quali le fixture provano il rifiuto esplicito dell'ora.

## Segment history worker · 14 dicembre 2026

Report segment-history-worker.json e comando node scripts/bench-segment-history-worker.mjs: Node24.24.0 Windows x64,1.024 eventi programmatici x2 destinazioni,8 pattern,32 ingest RPC. Startup63,393ms,ingest50,595ms,flush7,311ms,read1,289ms;6.868byte,DB24.576byte,RSS processo massimo82.644.992byte,CPU125ms,durata138,681ms. Ricevute1-1024 in un intervallo; non misura frammentazione massima, M0/postcommit/HTTP/DNS/ARM/cold cache/durata lunga o RES end-to-end. finalStats prova exit reale. Store v2 rimisurato separatamente:168 ore x8 pattern virtuali,write1.334,090ms,read24h8,456ms/165.691byte e7d27,862ms/1.159.003byte;DB1.396.736byte,RSS72.417.280byte,CPU735ms,durata1.388,002ms. V1 conservato come segment-history-v1.json.126 test pertinenti e E2E quota passati con limiti nel checkpoint. Cache quota1s invariata, ora20 stat fissi per includere il DB opzionale anche spento; nessun sample per pattern o scan raw.


## Segment history isolated store · 14 dicembre 2026

Report benchmark-results/segment-history.json; node scripts/bench-segment-history.mjs. Node24.24.0 Windows x64,168 snapshot virtuali×8 pattern pesati, non traffico reale o test QPS. Write1.310,841ms; read24h192 pattern6,032ms/165.115byte e7d1.344 pattern32,042ms/1.154.971byte. DB1.396.736byte, RSS massimo campionato73.224.192byte,CPU953ms,durata1.367,545ms. EXPLAIN range INTEGER PRIMARY KEY, niente raw. Singolo sample, non cap massimo, cold cache, collector/DNS/worker/HTTP/browser/ARM o budget RES.60 test Node pertinenti passati; lock/FULL e reale crash di processo verificati su fixture, non power-loss NAS. Classe sincrona ancora scollegata dal runtime: worker/watchdog/quota inventory richiesti prima di abilitarla. Gate M0 aperto.


## Segment Dashboard · 14 dicembre 2026

Report benchmark-results/segment-dashboard.json; node scripts/bench-segment-dashboard.mjs. Node24.24.0 Windows x64,1.000 query×3 risposte,64 ID×2 revisioni,128 righe,1.000 domini.5 warmup e10 campioni:3,518-5,383ms,112.119byte risultato,100 blocked e1.800 country/provider hits ciascuno dopo dedup. RSS processo massimo campionato80.035.840byte,CPU125ms,durata86,9886ms. Reducer puro, non DOM/paint/HTTP/socket/collector/DNS/SQLite/GPU/ARM/cold cache/durata lunga o budget RES complessivi. Deadline50ms cooperativa e cap result256KiB, associazioni8.192,128 righe; risposta rifiutata interamente. 111 test Node pertinenti e fixture Edge nelle tre combinazioni segments/live passati, E2E con limiti dichiarati nel checkpoint. Gate M0 aperto.


## Segmenti: preparazione/pubblicazione · 13 dicembre 2026

Report benchmark-results/network-segment-live.json; node scripts/bench-network-segment-live.mjs. Node24.24.0 Windows x64,64 segmenti/256 CIDR,GeoIP stub, frame serializzati;200 warmup,5 campioni×500 query per modo. Off2,864-9,200ms, on9,323-12,544ms. Per modo2.500 query,7.500 lookup e frame; classify0/2.500. Byte3.575.100/4.962.600 (+185/frame), inclusi nel budget consumer. RSS massimo campionato70.897.664byte,CPU109ms,durata98,4345ms. Ordine off poi on e scheduling locale non isolato. Overhead sintetico, non QPS garantiti, cold cache, SQL/collector, HTTP/socket, browser/GPU, DNS reale o ARM. Budget RES complessivi e gate M0 ancora pending.


## NET-01: matching CIDR puro · 13 dicembre 2026

Report benchmark-results/network-segments.json, comando node scripts/bench-network-segments.mjs. Node24.24.0 Windows x64,64 segmenti/256 CIDR,config10.072byte; compile7,6343ms. Cinque campioni da10.000 classificazioni dopo1.000 warmup per caso: IPv4 match8,728-18,989ms/no-match10,054-19,242ms; IPv6 match31,771-37,313ms/no-match32,396-35,816ms. RSS processo massimo campionato61.304.832byte, CPU595ms, durata507,7414ms. Non prova cold cache, DNS/collector, HTTP, SQLite, browser, ARM, carico massimo reale o durata lunga. Moduli ancora non collegati al runtime; costo da rimisurare nella pipeline integrata. 31 test Node (21 segmenti+10 resources) passati. Nessun gate hardware/RES chiuso.


## Country ranking osservato · 13 dicembre 2026

Report benchmark-results/network-countries.json, comando node scripts/bench-network-countries.mjs. Singolo campione Node24.24.0 Windows x64, real worker/SQLite,128 pattern per168 ore virtuali. Lettura24h+precedente48h:6.144 riferimenti,17,755ms,1.615byte. Lettura7d:21.504 riferimenti,41,737ms,1.150byte; precedente fuori retention esplicitamente N/D. Due paesi, unknown12,5%. RSS processo massimo campionato94.564.352byte, CPU2.875ms, durata6.453,647ms e DB5.398.528byte. Non e misura del cap massimo, HTTP/auth, M0 ingestion/DNS, browser, ARM, cold cache o durata lunga. Non chiude budget RES/gate M0. 81 test Node e fixture Edge off/on con read esplicito, auth, worker/SQLite/Inspector e regressioni pertinenti passati; dettagli nel checkpoint.


## Volume e LOD browser · 13 dicembre 2026

Report traffic-visuals.json (iniziali conservati) e comando check-traffic-visuals-ui.mjs con ATLAS_BENCH_TRAFFIC=true. Windows x64, Node 24.24.0, Edge 159.0.4402.55. Campione strumentato costruzione feature+enqueue setData, 1.000 archi, 12 frame/mode: 48.000→25.000 vertici, mediana 0,2/0,2 ms e p95 0,4/0,5 ms. Non prova speedup CPU o FPS/GPU completi; opzioni restano off. LOD riusati (massimo 2 per arco), senza ricostruzione LOD a ogni frame; slice parziali e feature del renderer continuano a essere allocate. Volume 1.000 query × 3 risposte, due celle/2.000 hit, 10 campioni: mediana 0,4 ms/p95 1,0 ms. Nessuna misura DNS, M0 completo, RSS/heap, Pi/ARM, cold cache o durata lunga. Test Node e fixture Edge off/on, reduced motion, restore/stile/globo/mobile/reload e due E2E completi passati. Dettagli nel checkpoint corrente; gate M0 aperto.

## Ammissione archi satura · 13 dicembre 2026

Report benchmark-results/visual-arc-budget.json con hash app/test. Eseguire check-visual-arc-budget.mjs con ATLAS_BENCH_VISUAL=true e dipendenze/Edge locali. Campione singolo Windows x64, Node 24.24.0, MapLibre reale: buffer 1.000 archi e 50.000 chiamate sincrone renderQuery(count=false), 11,5 ms, zero letture dei t0 degli archi durante i rifiuti, 50.000 omissioni visuali, totale query 25 invariato. La fixture usa un offset costante del clock per provare scadenze; differenze temporali restano misurate sullo stesso clock. Non include parsing WS, rendering frame/GPU, rete DNS/backend, confronto baseline o hardware ARM. Non convertire il valore in QPS/FPS o speedup. Lo sweep e aggiornato a scadenza e ai cambi configurazione, evitando lavoro per-arc a ogni omissione. Otto combinazioni colore/flag/live verificano separatamente comportamento, limite server/browser, expiry e contatori/log/export invariati.

## Fallback WebGL iniziale · 13 dicembre 2026

Fixture Edge reale con getContext WebGL indisponibile: tre combinazioni di flag passate, zero canvas residui e richieste basemap, log/contatori/filtri/export/analytics usabili, Settings/tema/mobile verificati. Il codice non avvia il frame loop cartografico o watchdog basemap quando la mappa non inizializza; UI/data refresh restano attivi. Non è un benchmark CPU/RSS o un confronto AdGuard; nessuna misura ARM. 30/30 Node pertinenti, regressioni WebGL globe/heatmap/live filters e due E2E completi passati. Perdita contesto a runtime e rendering/adattamento completo ancora aperti. Matrice M1 riconciliata in M1-COVERAGE. Gate M0 aperto.

## Heatmap storica bounded · 13 dicembre 2026

Weighted reducer senza espansione degli hit, 2.048 pattern/512 celle, reader e reducer cooperativi 50 ms ciascuno, output 256 KiB, stesso worker/coda e cooldown globale ranking+heatmap. Nessun raw scan o polling. 85/85 Node pertinenti passati e fixture Edge con auth/worker/SQLite/MapLibre reali: off, on senza live filters, on con live filters, ripristino stile, globo, mobile, scope indipendente dal log live, pressione/rifiuti e no extra probe. 512/513 celle provate nel reducer con clock controllato, non benchmark WebGL del massimo layer. Nessuna nuova misura di prestazioni full app, MMDB, Pi/ARM o durata lunga; i report network precedenti restano fotografie degli hash riportati. Due E2E completi off/on nuovamente passati. Gate M0 aperto.

## Cattura e analytics concorrenti · 13 dicembre 2026

Report benchmark-results/network-analytics.json con hash baseline/ottimizzato e scenario references. Runner bench-network-analytics.mjs stream 65: 65,03 s reali, 25 q/s in batch da 25, 1.625 query M0 e network conservate, zero dropped/uncertain. Due richieste tramite registrar API, senza HTTP/auth nel benchmark, distanziate 61 s, lanciate insieme a batch M0: entrambe 200 con 128 hit del seed storico. p95 raw 10,98 ms, enrichment 2,39 ms, worker drain 4,71 ms; read 10,97/15,54 ms; RSS campionato 79,5 MiB; CPU 485 ms. Nessun lookup/AdGuard/DNS reale, non Atlas completo con MMDB/rendering. Campione singolo senza confronto off paced, non misura di overhead o latenza DNS.

Range virtuale shared: 168h × 128 pattern, 21.504 riferimenti/hit, ranking corretto, read round-trip 43,85 ms. Max-hour 2.048 pattern entra dopo la riduzione dei campioni metadata pre-SQL; read 43,54 ms, write round-trip 122,03 ms inclusi avvio/encoding/marker/fsync. 2.176 pattern rifiutati prima dei predicati, 129 ASN rifiutati interamente. Nessun aumento dei cap. Campioni di file attivi ai confini prevalidazione e ogni 32 operazioni SQL, tempo sempre controllato per pattern. Metadata e fsync restano cooperativi, non hard bound.

Scenario references: 64.128 riferimenti persistiti in 167 ore virtuali; l'ultima ora per arrivare a 65.536 rifiutata time-budget, poi read rifiutato pending-write. RSS campionato 101,5 MiB; DB 16,37 MB decimali. Non dichiarare massimo dei riferimenti verificato o performance massima sostenibile. Nessun retry per rendere verde il campione. Baseline e report precedenti sono fotografie degli hash indicati, non garanzie Pi. Restano durata lunga, cold cache, tutti i cap simultanei, profili Eco/Balanced/Performance, processo completo e hardware ARM/NAS/DNS.

74/74 test Node pertinenti passati: fault rank/ingest, M0 non bloccato da analytics, recovery con gap e nessun replay, perdita ACK distinta da dropped, cap, snapshot SQLite e crescita simulata con rollback. Dettagli nel checkpoint corrente; gate M0 aperto.

## Ranking storico network · 13 dicembre 2026

Percorso on-demand senza espansione degli hit in query: 2.048 pattern massimi e 128 righe per classifica; aggregazione dopo il rilascio del reader, controllo cooperativo 50 ms, output 256 KiB. Cooldown globale 60 s, nessuna lettura UI automatica o polling. Fixture da un miliardo di hit e 2.048 pattern accettate; overflow numerico/2.049 pattern/cap righe rifiutano interamente. 70/70 test Node e fixture Edge off/on con worker/SQLite/auth reali; regressioni live/rollup UI e due E2E app passati. Nessun benchmark del nuovo endpoint sostenuto/massima cardinalità: da misurare insieme alla cattura concorrente; i report precedenti sono campioni degli hash registrati. Nessuna prova Pi, Docker, ARM o latenza DNS reale.

## Capture M0 più worker · 13 dicembre 2026

Comandi node scripts/bench-network-capture.mjs off, on e on burst. Report network-capture.json con hash in benchmark-results. Processi separati, tempo virtuale di 60 s/25 q/s, M0 SQLite e worker reale con enrichment sintetico già pronto. Off e on conservano 1.500 raw e Homepage invariata; on registra 1.500 osservazioni network senza loss. p95 raw 9,43→12,20 ms, p95 enrichment 1,62→2,52 ms, RSS campionato totale processo 59,5→83,7 MiB e CPU 141→296 ms. Il benchmark importa i moduli helper anche in off, ma non apre sidecar/thread. Non è un confronto controllato su Pi, una misura di latenza DNS o un carico sustained.

Burst senza concedere il turno al worker conserva tutti i 1.500 raw, limita capture a 256 eventi e dichiara 1.244 dropped/gapped. I limiti main sono 2.000 ammissioni, 256 eventi/1 MiB, pacchetti da 32; il worker conserva due buffer recenti. Il cap originale di 64 eventi è stato aumentato per non perdere un normale batch M0 da 250; unit finale ne verifica l'assorbimento senza loss. Due E2E off/on verificano processo reale, flush periodico e restart. 72/72 test pertinenti passati. Restano cardinalità massima, app con MMDB e tutte le feature, durata reale, NAS/ARM e DNS hardware. Gate M0 aperto.

## Worker network · campione locale · 13 dicembre 2026

Comando node scripts/bench-network-history-service.mjs e report network-history-service.json con hash in benchmark-results. Un processo Node 24.24.0 Windows x64 più un worker reale, 24 snapshot virtuali con 128 pattern, una destinazione e pesi per 30.720 query rappresentate. Avvio 47,53 ms. Invio sincrono mediana 0,34 ms e p95 0,65 ms; completamento scrittura mediana 21,68 ms e p95 35,90 ms. Lettura filtrata 10,40 ms, 240 query verificate. Il campione precedente sincrono ha durata e corpus diversi, quindi non è un confronto controllato di prestazioni.

Timer nominale 5 ms con 52 campioni, p95 osservato 18,10 ms e massimo 28,44 ms durante il benchmark, inclusi generatore, GC e scheduling. Nessuna baseline idle, latenza DNS o garanzia di tick a 5 ms. RSS totale del processo con worker circa 51,1→87,2 MiB; non include Atlas completo, MMDB o altri worker e non è il picco istantaneo assoluto. Stress da 2.048 pattern inviato in 3,89 ms, rifiutato per budget dopo 60,35 ms; recovery esplicita mantiene i vecchi 240 hit con coverage gapped.

31/31 test pertinenti, incluso un COMMIT reale prima della perdita ACK e retry senza duplicazione, timeout/fault, close/join e nessun thread con flag off. La coda contiene una sola attesa e 2 MiB al massimo; heap old/young 32/8 MiB non significa RSS massimo 40 MiB. Restano memoria a cardinalità massima, app/worker insieme, sustained, cold cache, NAS/ARM e DNS reale. Prima dell'attivazione servono adapter post-commit e prova della parità di richieste/lookup. Gate M0 aperto.

## Persistenza network · campione locale · 13 dicembre 2026

Comando node scripts/bench-network-history.mjs. Report network-history-store.json in benchmark-results con hash dei sorgenti. SQLite su file temporaneo, Windows x64 e Node 24.24.0; tempo virtuale di 168 ore e snapshot pesati, non un collector sustained. Nessun processo E2E vivo durante il campione finale. 128 pattern condivisi, 168 snapshot e 215.040 query rappresentate, tutti i conteggi verificati. Scrittura mediana 40,25 ms, p95 47,57 ms, max 50,77 ms. Reader 24h 10,23 ms e 7d 30,61 ms su 3.072 e 21.504 riferimenti.

DB 5.513.216 B, picco attivo campionato 6.424.928 B, RSS processo circa 81,8 MiB. Questi byte non sono I/O fisico o picco istantaneo assoluto. Stress da 2.048 pattern rifiutato per budget temporale in 59,40 ms incluso rollback, senza modificare lo snapshot precedente. Budget 50 ms cooperativo, non hard timeout per fsync, commit o singola chiamata SQLite. Reader rilasciato su cancellazione/errore e writer concorrente rifiutato subito con busy_timeout=0, provati in unit. Worker e processo applicativo insieme, cache fredda, Pi/NAS, pressione sustained e DNS reale restano pending. Non collegare il writer sincrono all'hook M0 prima del worker bounded e delle relative prove.

Il nome network-history.sqlite è già incluso nella quota attiva, ora sedici stat per campione fresco su quattro DB noti; cache e inventario copie restano invariati. 69/69 test Node pertinenti passati e un E2E dell'app esistente con nuovo DB assente. Questo non valida ancora un servizio network attivo o i requisiti completi GEO-10/GEO-11.

## Quota opzionale · campionamento bounded · 13 dicembre 2026

La misura attiva esegue dodici stat di percorsi noti invece di quattro, senza leggere payload o aprire SQLite. Il test strumentato verifica dodici chiamate al primo campione, zero aggiuntive entro 999 ms e altre dodici a 1.000 ms. L'inventario copie è separato e mantiene limite 512 voci/minuto. Nessuna misura di tempo o garanzia sul NAS/Pi è derivata dal conteggio delle chiamate. Cache e invalidazioni esistenti preservate.

Comando node --test scripts/check-storage.mjs scripts/check-resources.mjs scripts/check-country-first-seen.mjs scripts/check-continents.mjs, 45/45 passati. La fixture WAL opzionale reale sospende il collector prima del fetch anche quando il ledger da solo resta sotto 80%, poi verifica ripresa dopo checkpoint senza perdita dei dati del sidecar e con gap dichiarato. Due E2E Edge off/on con entrambi i database opzionali passati. Restano filesystem NAS, ARM, scritture transitorie, carico prolungato e latenza DNS reale; gate M0 aperto.

## M1 · fattibilità dei pattern storici · 13 dicembre 2026

Report locale docs/benchmark-results/geo-cohorts-prototype.json, 20 prove con hash del prototipo e benchmark. Esecuzione node scripts/bench-geography-cohorts.mjs balanced mixed network. Argomenti opzionali profilo eco/balanced/performance, workload repeating/varied/week/mixed/networks, rappresentazione full/network. Processi separati e tempo virtuale, un'ora a 10/25/100 q/s. Nessuna raccolta reale, rete, SQLite, I/O di persistenza, UI o latenza DNS. Week è una prova di 21.504 query distribuite su 168 ore virtuali, non un carico sustained di sette giorni.

| Campione Balanced | Pattern | Byte delle chiavi | Query perse | Esito lettura |
| --- | ---: | ---: | ---: | --- |
| Full, 90.000 query ripetute | 128 | 115.218 | 0 | 90.000 query |
| Full, 90.000 domini unici | 8.192 | 7.388.074 | 81.808 | Intera finestra rifiutata |
| Network, 90.000 domini/IP variabili e 128 reti | 128 | 108.086 | 0 | 704 query per FR e AS64500 |
| Network, 90.000 reti nuove | 8.192 | 6.959.870 | 81.808 | Intera finestra rifiutata |

Il campione network mixed ha richiesto 892 ms CPU per ingest virtuale, 1,79 ms per selezione e circa 63,2 MiB di RSS campionato del processo. Byte delle chiavi non comprendono oggetti JS, riferimenti, output, DB o journal. RSS accelerato include generatore e GC e non dimostra memoria steady-state o Pi. CPU dopo il cap è inferiore perché i dati vengono rifiutati. Non usare questa prova per chiudere RES, gate M0 o storage/crash. Modalità full esclusa dall'integrazione generale per cardinalità e privacy; network resta un candidato non collegato. Prima del runtime servono quota sidecar, persistenza, rollback/pressure, concurrency e benchmark a budget dei batch.

## GEO-12 · lettura bounded dei rollup · 13 dicembre 2026

Comando riproducibile node --test scripts/check-geographic-history.mjs. Fixture SQLite in memoria, indici primari minute-first, nessuna tabella raw. Windows x64, Node 24.24.0 e SQLite 3.54.1. In un campione eseguito insieme alle regressioni Country Trends/batching, 50.000 righe paese e 10.080 righe query accettate e validate in 42,33 ms, 50.001 righe paese rifiutate in 12,22 ms. EXPLAIN mostra SEARCH per i due range, senza full scan. N+1, 128 KiB output e cache per minuto limitano il lavoro e rifiutano risposte parziali.

Questi campioni non sono mediana/p95 o timeout SQLite. Il cap non preempie una singola operazione sincrona e non dimostra costo massimo sul Pi, disco freddo, RSS o isolamento prestazionale DNS. Deferral con pressione/backlog e assenza di polling riducono le occasioni di lettura. Il test Edge verifica una lettura fresca durante writer WAL non committato con rollback, senza misurare concorrenza sostenuta o crescita WAL. Hardware e protocollo RES restano aperti.

## GEO-06 · aggiornamenti DOM della sidebar live · 13 dicembre 2026

Ottimizzato public/app.js per conservare i nodi di log, top list e legenda client quando i dati mostrati non cambiano. Le firme includono identità delle query visibili e provenance per il log, tab e valori della classifica, client/count/last per la legenda. La modalità colore entra nella firma del log. Clear/reset invalida la firma del log. Contatori, selezione, diagnostica ed export continuano a usare lo snapshot corrente. I nuovi dati, filtri e cambi modalità invalidano correttamente le righe. Nessuna modifica al percorso DNS, al ledger, ai limiti del buffer o ai flag.

Aggiunta modalità ATLAS_BENCH_RENDERING=true a scripts/check-live-filters-ui.mjs. Riusa la pagina, il modulo applicativo e MapLibre reali con rete esterna intercettata e WebSocket sintetici. Inserisce 1.000 gruppi completi con tre destinazioni, riscalda una volta, poi esegue 100 cicli consecutivi di snapshot e aggiornamento della sidebar. MutationObserver osserva soltanto childList/subtree di log, top e legenda. Non misura tutte le mutazioni del documento, layout/paint, GPU, FPS sotto traffico sostenuto o latenza DNS.

| Misura locale Edge/Windows x64 | Prima | Dopo |
| --- | ---: | ---: |
| Query trattenute | 1.000 | 1.000 |
| Righe log / top | 40 / 8 | 40 / 8 |
| Mediana ciclo | 0,70 ms | 0,50 ms |
| p95 ciclo | 1,50 ms | 1,00 ms |
| Mutazioni osservate in 100 cicli invariati | 5.900 | 0 |
| Nodi aggiunti / rimossi | 5.600 / 5.600 | 0 / 0 |
| Primo nodo log/top preservato | no | sì |

Un primo campione ottimizzato aveva p95 1,10 ms. I numeri non dimostrano un miglioramento prestazionale universale. Il beneficio verificato è l'eliminazione delle sostituzioni di nodi invariati nei contenitori osservati. Il test richiede ora zero mutazioni in quel caso, preservazione dei nodi e corretto aggiornamento di log e legenda dopo una nuova query. La verifica del contatore è indipendente dai separatori numerici della lingua del browser. Un primo confronto del test presumeva '1,000' mentre il browser mostrava '1000', ed è stato corretto senza cambiare la formattazione applicativa.

Verifiche nuove: 36/36 test Node pertinenti su ricomposizione, export, filtri, lettore e Country Trends. Edge live filters off/on con benchmark e controlli funzionali passati. DNS Outcome off/on passato. Il reviewer ha nuovamente autorizzato i test locali. Tutta la suite check-source-package.mjs è passata 4/4, compresa la verifica traversal/hard link precedentemente non eseguita per limite d'uso. Dry-run packager passato. Nessuna immagine o archivio di release generato.

GEO-06 resta parziale per misure di rendering completo e carico prolungato. La prova della sidebar non chiude il protocollo RES né il gate M0. Prossimo incremento del goal: GEO-02 heatmap della geografia osservata con opt-in e budget visivo, mantenendo query/hit e coverage distinti e gli stessi filtri live. Seguire poi i restanti requisiti M1 e le milestone successive. Goal attivo. Nessuna build Docker, hardware, produzione, deploy o release.

## GEO-05 · benchmark del componente live · 13 dicembre 2026

Aggiunto scripts/bench-live-geography.mjs, riproducibile con `node scripts/bench-live-geography.mjs` oppure con un solo argomento eco, balanced o performance. Solo fixture locali, tempo virtuale di 60 s, tre indirizzi FR/FR/JP per query e snapshot filtrato FR ogni secondo virtuale. Sono esercitati accettazione, completamento, scadenze, espulsioni e valutazione delle congiunzioni reali di LiveGeographyQueries. Nessuna rete, SQLite, collector, DOM o MapLibre. Un riscaldamento separato non è previsto. Ogni profilo condivide il processo quando lanciato senza argomenti, quindi RSS può includere allocazioni dei precedenti.

| Profilo sintetico | Query in ingresso | Query trattenute | Espulse | JSON trattenuto | Mediana snapshot | p95 snapshot | CPU processo | RSS osservata |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Eco, 10 q/s | 600 | 600 | 0 | 782.196 B | 0,310 ms | 0,942 ms | 61 ms | 56.565.760 B |
| Balanced, 25 q/s | 1.500 | 1.000 | 500 | 1.322.760 B | 0,397 ms | 0,870 ms | 235 ms | 86.294.528 B |
| Performance, 100 q/s | 6.000 | 1.000 | 5.000 | 1.334.760 B | 0,522 ms | 1,205 ms | 344 ms | 132.952.064 B |

Windows x64, Node 24.24.0, 60 snapshot per profilo, nessun pending a fine esecuzione. Durata di calcolo totale rispettivamente 53,20 / 111,44 / 335,71 ms. I 60 s sono virtuali e non consentono una dichiarazione di CPU steady o throughput reale. Un picco di rate riduce l'intervallo effettivamente rappresentato dal buffer bounded, anche se il selettore richiede 30/60 s. Tale effetto rimane dichiarato come partial con evicted. Non compensare il cap aumentando implicitamente memoria o trasformando le query in un campione non dichiarato. Il benchmark verifica che ogni ingresso completi una query e ogni match FR contenga due destinazioni.

Nello stesso turno 29/29 test Node pertinenti su export, ricomposizione, filtri e lettore sono passati. I tre controlli packager che non richiedono hard link sono stati eseguiti con `node --test --test-name-pattern 'allowlist|deterministic|default CLI' scripts/check-source-package.mjs`, 3/3 passati. Il test separato traversal/hard link non è stato eseguito dopo il fallimento del reviewer per limite d'uso. Dry-run packager passato con 124 file, nessun archivio creato. Non confondere l'esito selettivo con l'intera suite packager.

Prossimo lavoro del goal: misurare e ridurre aggiornamenti DOM e rendering nel browser a buffer pieno, poi proseguire GEO-02 e i requisiti geografici restanti. Restano aperti gli scope storici, le metriche confrontabili e NET-01 per segmenti. Il blocco del reviewer riguarda una verifica aggiuntiva, non prova un rischio dell'azione e non annulla le prove precedenti. Nessuna modifica alle impostazioni di approvazione o aggiramento. Goal attivo, gate M0 aperto, nessuna build/release.


## Baseline locale

Windows x64 virtualizzato, Node 24.22.3, modello CPU/RAM/storage non rilevati. Fixture deterministica di 10.000 query HTTPS senza risposta IP, resolver e GeoIP in memoria, socket simulato oltre soglia. Un processo per prova, elaborazione nel medesimo event loop. RSS campionata a fine prova, CPU cumulata. Script `node scripts/bench-m0.mjs` dalla radice di ciascuno snapshot. Il microbenchmark non usa DNS di rete, Docker o un browser.

| Variante | Durata | CPU user | RSS finale | Risoluzioni invocate | Messaggi accodati |
| --- | ---: | ---: | ---: | ---: | ---: |
| Snapshot prima delle modifiche | 42 ms | 31 ms | 55,0 MiB | 10.000 | 10.000 |
| Tranche M0 | 22 ms | 15 ms | 53,8 MiB | 0 | 0 |

Campioni singoli, con lavoro diverso per effetto dei due limiti. Nessuna inferenza sulla velocità del DNS AdGuard, il throughput operativo o il consumo su ARM. SQLite in memoria aperto su Windows; I/O, crescita DB e lag di rete non misurati.

## Riproduzione in laboratorio

1. Usa Raspberry Pi 4/5 ARM64 con SSD e un host AMD64 separato. Registra modello, RAM, OS, storage, versione AdGuard, Node e commit. Verifica immagini con `docker buildx build --platform linux/arm64,linux/amd64 --output type=oci,dest=atlas.oci .`. Un build emulato verifica il pacchetto, mentre il benchmark ARM richiede hardware.
2. In una rete di laboratorio con AdGuard dedicato, prepara una fixture fissa con risposte controllate, NXDOMAIN, cache miss/hit, query bloccate e risposte multi-IP. Esegui `dnsperf -s "$LAB_ADGUARD_IP" -d fixture.txt -l 3600 -Q 10` con Atlas spento, snapshot baseline e patch, a parità di fixture. Ripeti con 25 e 100 q/s dove pertinenti. Usa 600 s e 50/100/250 q/s per i burst. Non usare il resolver DNS di produzione.
3. Ripeti cold/warm cache, browser chiuso/aperto e restart. Acquisisci p50/p95/p99 e timeout su un campione per richiesta, CPU per core e RSS con `docker stats` e campionamento di processo, I/O dal cgroup quando disponibile, lag e gap dal collector. Prima della release maggiore aggiungi soak 24 h, pressione disco e verifiche replay/feed quando disponibili. Stato attuale di questi test: pending.

| Profilo | RSS steady / cap | CPU steady | Lag live p95 | DNS p95 |
| --- | --- | ---: | ---: | --- |
| Eco | ≤180 / 256 MiB | ≤10% | ≤10 s | Δ ≤ max(1 ms, 10%) |
| Balanced | ≤300 / 512 MiB | ≤15% | ≤5 s | idem |
| Performance | ≤600 / 1.024 MiB | ≤30% | ≤5 s | idem |

I valori sono obiettivi del PDF. Registrare anche DB/WAL, I/O, crescita del backlog, recupero, OOM e perdite; nessuna perdita o timeout DNS aggiuntivo attribuibile ad Atlas. A budget superato, ridurre il carico o tenere il modulo disattivato.



## Scrittura SQLite locale

Comando node scripts/bench-collector.mjs, stesso Windows x64 e Node 24.22.3. Una prova con 10.000 eventi raw e 20 transazioni FULL da 500 righe ha impiegato 338 ms, CPU user 47 ms/system 156 ms, RSS finale 60.489.728 byte. File al momento del campione: DB 6.283.264 byte, WAL 6.719.752 e SHM 32.768. Totali verificati 10.000 eventi e 10.000 pending. Il filesystem sottostante è virtualizzato. Queste misure comprendono fingerprint e checkpoint, escludono traffico AdGuard, GeoIP, rollup e browser. La crescita e le scritture sono da ripetere su SSD/microSD ARM e durante soak, pruning e checkpoint WAL. Campione singolo, target RES ancora pending.

## Rollup incrementali

Stessa fixture Windows x64 di 10.000 eventi raw, 20 transazioni FULL con aggiornamento dei contatori queries. node scripts/bench-collector.mjs ha misurato 385 ms, CPU user 141 ms e system 110 ms, RSS finale 60.887.040 byte. DB 6.307.840 byte, WAL 6.732.112 byte, SHM 32.768 byte. I paesi non sono arricchiti nella fixture, pertanto il benchmark non misura il costo GeoIP/country. Campione singolo, senza conclusioni sui budget ARM. Migrazione su storico grande, backup, consumo disco e latenza AdGuard ancora pending.

## Profili e retention

node scripts/bench-collector.mjs, stesso Windows x64 virtualizzato, fixture 10.000 raw e 20 transazioni FULL con indice retention. Campione 360 ms, CPU user/system 94/94 ms, RSS finale 60.571.648 byte. DB 6.504.448, WAL 6.810.392, SHM 32.768 byte. Questo runner usa lo store isolato e non misura il monitor filesystem, GeoIP, pruning o browser. Campioni non normalizzati e singoli; budget RES ancora pending.

Ripetere il benchmark includendo sampler e manutenzione con quota quasi piena, pending saturi, pruning attivo e riavvio. Registrare spazio fisico prima/dopo pruning, wal_checkpoint e backup; verificare che l’eventuale riuso di pagine non venga descritto come riduzione dei byte su disco.

## Verifica end-to-end e dipendenze

Chromium 159 di Playwright 1.65.1, Windows x64 e renderer software SwiftShader. App Node/Express e SQLite reali con fixture AdGuard su loopback, traffico di una nuova query per poll. Il test verifica comportamento e assenza di errori JavaScript. Asset cartografici esterni sostituiti da uno stile sintetico; dataset MMDB di test. Primo passaggio con screenshot riuscito e immagini controllate, un passaggio esteso con PNG in timeout, passaggio esteso senza PNG circa 9 s e riuscito. Le immagini opzionali possono costare molto sotto renderer software. Dati non utilizzabili come benchmark DNS o RES.

Baseline Vitest finalmente eseguita prima delle modifiche GeoIP con 66 test passati; dopo l’aggiunta degli otto test provider, 74 passati. Core SQLite/risorse 24 passati. Installazione pulita production-only 126 pacchetti e nessun addon .node nel tree Windows. RSS su dataset City/ASN di produzione, memoria dei buffer su ARM e latenza p95 rimangono pending.

## Pipeline sintetica M0.6

Sorgente runtime SHA256 90fd53779d061b64c4dd21c70386a7b5639470f8556f334b5f70b97509172835. L’impronta copre server/public/login, manifest, lockfile e runner. I tre report JSON sono salvati in benchmark-results. Node 24.22.3, Windows x64 virtualizzato, MMDB City sintetico, un IP caldo, server HTTP AdGuard simulato nel driver e un consumer WebSocket. CPU riportata dal solo processo Atlas; il driver e il browser sono esclusi. Durata generazione 60 s più drain; RSS campionata, CPU media con drain incluso. Nessuna misura di DNS reale.

| Profilo | Carico | Generati/raw/rollup | Pending finale | CPU media 1 core | RSS campionata | Live lag p95 |
| --- | --- | --- | --- | --- | --- | --- |
| Eco | 10 q/s | 600 / 600 / 600 | 0 | 0,56% | 73,6 MiB | 9,768 s |
| Balanced | 25 q/s | 1.500 / 1.500 / 1.500 | 0 | 0,73% | 74,8 MiB | 4,858 s |
| Performance | 100 q/s | 6.000 / 6.000 / 6.000 | 0 | 1,57% | 87,4 MiB | 1,964 s |

Zero lookup GeoIP remoti nei tre report, buffer finali vuoti. Lo storage finale DB+WAL+SHM è rispettivamente 2.467.696, 5.267.056 e 9.844.136 byte. I valori non verificano i target Raspberry Pi, il costo di un database GeoIP di produzione, il cold cache multi-IP, il browser o la latenza DNS. La prima prova Balanced aveva p95 5,024 s; sostituito il solo controllo periodico di flush con la deadline prima della matrice finale.

Comandi riproducibili dalla radice del progetto su Node 24

    node scripts/bench-pipeline.mjs eco 3600 10
    node scripts/bench-pipeline.mjs balanced 3600 25
    node scripts/bench-pipeline.mjs performance 3600 100

Per i burst usare rispettivamente 600 s e 50/100/250 q/s. Il runner resta sintetico e non genera query verso AdGuard di produzione. I confronti con AdGuard solo e le latenze p50/p95/p99 richiedono il protocollo di laboratorio DNS precedente. Prima di una release maggiore, completare soak e pressione storage.

Nelle prove storiche sopra il numero di messaggi è inferiore a 10.000, quindi il p95 usa tutti i campioni di quel run. I campi legacy `liveLagP95Ms` e `lagSamplesRetained` descrivono sempre gli ultimi 10.000 frame ricevuti, anche nei report nuovi. Per un run più lungo preferire `liveLagFullWindow`, descritto in fondo a questo documento.


## Migrazione v2 → v3 M0.7

Runner node scripts/bench-normalization.mjs 10000 con fixture sintetica, SQLite reale e Node 24.22.3 su Windows x64 virtualizzato. Tutte le righe sono allowlist erroneamente bloccate, già arricchite con un solo paese caldo. Backup verificato e constructor della migrazione 254 ms, CPU user/system 110/94 ms. RSS finale 64.143.360 byte include il driver di preparazione e non misura il picco. Il campione finale prima della chiusura riporta DB 8.462.336, WAL 6.147.072, SHM 32.768 e backup 6.746.112 byte, rispetto a DB iniziale 6.938.624 byte. Validati eventi, conteggio query, blocked zero e 10.000 hit paese.

Il backup e la transazione hanno un costo fisico temporaneo significativo rispetto al solo file iniziale. La lettura è a blocchi di 250 righe ma la transazione comprende l'intero aggiornamento per rollback atomico. Prima del gate servono volumi più grandi, spazio quasi pieno, interruzione del processo e misure su microSD/SSD e ARM. Report in benchmark-results/m0.7-normalization-10000.json. Le prove pipeline M0.6 sopra rimangono evidenze di quella versione con quel preciso hash.

## Recupero storage M0.8

Comando dalla radice con Node 24, `node scripts/bench-storage.mjs`. Il campione Windows x64 usa 4.000 query sintetiche scadute e 2.000 byte di padding per evento. Il tempo della retention avanza artificialmente. DB + WAL + SHM + journal sono passati da 17.162.240 a 110.592 byte in 65 turni, con 4.000 query nei rollup. Il turno più lento ha impiegato 34,92 ms sul budget cooperativo di 25 ms. Il report è in benchmark-results/m0.8-storage.json. Gli 11 casi mirati sono ripetibili con `node scripts/check-storage.mjs`. Latenza DNS, I/O del supporto fisico, soak e picchi reali su Raspberry Pi 5 restano pending.

## RES-13: ritardo live su tutta la finestra

`scripts/bench-pipeline.mjs` riporta `liveLagFullWindow` per tutti i frame DNS ricevuti dal consumer WebSocket, incluso il drain. Non è latenza di risoluzione DNS; controllare anche `generated`, `received` e gli eventuali frame mancanti. I percentili usano nearest rank a precisione 1 ms fino a 60.000 ms. I valori superiori contano nel denominatore: se il rango cade oltre il limite, il percentile esatto è nullo e il limite inferiore è 60.001 ms. Timestamp invalidi o futuri sono esclusi dai ranghi e contati separatamente. L'istogramma più il buffer legacy occupano 320.004 byte di storage fisso nel driver sintetico, non nell'RSS di Atlas; i campi legacy mantengono finestra e formula precedenti.

Verifiche locali, Windows x64/Node 24.22.3: `node --test scripts/check-pipeline-lag.mjs` (4 casi, inclusi campioni iniziali alti oltre il rollover, memoria fissa, finestra vuota, overflow e clock skew). Prova `node scripts/bench-pipeline.mjs balanced 4 25` con fixture AdGuard HTTP e WS in loopback, MMDB sintetico e dipendenze esistenti in sola lettura. Sorgente runtime/runner SHA-256 `3ad5b071a57c2d4d04a02cbe0c5bbc16e9881f1c9e09d9bee6dca9d060b62acf`: 100 generati, persistiti, aggregati e ricevuti, con p50/p95/p99 live rispettivamente 3.922/4.820/4.962 ms. Zero overflow, errori di clock o lookup geografici remoti. Misura singola di controllo del report, non campione ARM, test DNS di rete né prova di conformità al budget.

Anche l'E2E M0.8 completo è passato su Edge headless, con sorgenti Desktop verificati e fixture loopback: login/TOTP/recupero e riavvio, profili/retention, flat/globe, tema/mobile, Homepage, MMDB e migrazione v2→v3 con WebSocket live. Restano separati i test equivalenti sul container target, il protocollo RES lungo e la misura DNS sul Raspberry reale.

## RES-13: confronto offline DNS con e senza Atlas

`node scripts/compare-res-dns.mjs --baseline BASELINE.json --with-atlas ATLAS.json` legge soltanto due report distinti; non lancia query, non raccoglie metriche e non modifica il file di input. Registra p95 della **latenza di risposta DNS** nearest-rank in millisecondi, non il lag WebSocket o altro percentile. Usa lo stesso rig e corpus, versione e configurazione del resolver, versione dello strumento, protocollo, cache, browser, profilo, frequenza, durata e numero di query inviate.

Esempio esclusivamente sintetico di `BASELINE.json`:

```json
{
  "schema": "atlas-res-dns-v1",
  "role": "baseline",
  "metric": "dns-response-latency-nearest-rank-ms",
  "atlasSourceSha256": null,
  "context": {
    "source": "synthetic-fixture",
    "execution": "fixture",
    "os": "win32",
    "arch": "x64",
    "device": "other",
    "rigSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "fixtureSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "resolverVersion": "0.0.0-fixture",
    "tool": "fixture",
    "toolVersion": "1.0",
    "transport": "udp",
    "cache": "warm",
    "browser": "closed",
    "profile": "balanced",
    "targetQps": 25,
    "durationSeconds": 4
  },
  "measurement": {
    "sent": 100,
    "timedOut": 0,
    "otherLost": 0,
    "latencySamples": 100,
    "p95Ms": 2
  }
}
```

Per `ATLAS.json` usa lo stesso contesto con `role: "with-atlas"`, SHA-256 del sorgente Atlas eseguito e le misure del secondo run. Nel caso sintetico un p95 di 3 ms, a parità di perdite, è al limite consentito; 3,000001 ms lo supera. `latencySamples + timedOut + otherLost` deve uguagliare `sent`: timeout e altre perdite non si sovrappongono. Senza campioni di latenza usa `p95Ms: null`; senza alcuna misura usa `measurement: null`. I report `bench-pipeline` con `realDnsLatency: null` non contengono una misura DNS.

- **0 / pass**: p95 aumenta al massimo di `max(1 ms, 10% del p95 baseline)` e non aumentano timeout o perdite totali.
- **1 / fail**: almeno un controllo misurato fallisce; una latenza non misurabile non nasconde perdite misurate.
- **2 / input non valido**: JSON, schema, ruoli, metriche o contatori invalidi, oppure stesso file indicato due volte.
- **3 / not-measured**: mancano misure utilizzabili o i contesti non sono comparabili. Il simulatore HTTP/WebSocket non può dare un esito DNS.

Una coppia è candidata come evidenza ARM soltanto se **dichiarata** come laboratorio DNS isolato, `dnsperf`, Linux ARM64 nativo su Raspberry Pi 4/5, almeno 3.600 s e carico steady minimo del profilo. Il comparatore non autentica queste dichiarazioni, non chiude il protocollo RES e non certifica M0: `m0ReleaseGate` resta sempre `not-measured`. Le fixture Windows, i run brevi e quelli emulati non fanno evidenza ARM. Test: `node --test scripts/check-res-dns.mjs` (fixture locali, inclusi soglie al nanosecondo, perdite, compatibilità, esiti CLI).
