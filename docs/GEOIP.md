# GeoIP locale e scelta del provider

GeoIP parte in modalità locale. La raccolta DNS e il log live funzionano anche senza database geografico. Per mostrare archi servono coordinate ottenute da un database City o da un provider remoto abilitato esplicitamente. Un database Country consente classifiche per paese e un database ASN consente metadati operatore, con coordinate non disponibili.

## Configurazione sul NAS

Procurati file MMDB di produzione con una licenza adatta al tuo uso. Atlas supporta i formati City/Country e ASN descritti dal [lettore MaxMind](https://github.com/runk/node-maxmind). Le piccole fixture incluse nei test sono sintetiche.

Aggiungi il mount di sola lettura alla lista volumes del servizio Atlas, mantenendo il volume dati esistente. Esempio da adattare al percorso reale del NAS:

```yaml
    volumes:
      - atlas-data:/data
      - /percorso/sul/nas/geoip:/geoip:ro
```

Imposta nel file .env:

```dotenv
ATLAS_GEOIP_MODE=local
GEOIP_CITY_DB=/geoip/GeoLite2-City.mmdb
GEOIP_ASN_DB=/geoip/GeoLite2-ASN.mmdb
```

Se usi un database Country, imposta GEOIP_COUNTRY_DB e lascia GEOIP_CITY_DB assente. I nomi dei file possono essere diversi. Ricrea il container con `docker compose up -d --build`.

In Settings → Resources controlla lo stato Geography/ASN. Un file mancante, corrotto, del tipo sbagliato o oltre il budget rimane unavailable. La data di build viene esposta nell’API autenticata; oltre 90 giorni lo stato UI segnala stale. Il database viene caricato all’avvio e il budget combinato dei buffer è 96 MiB. Per aggiornare manualmente il file, sostituiscilo fuori dal container e riavvia Atlas. L’updater automatico e atomico resta nella roadmap ECO-08.

## Servizio remoto su scelta esplicita

Per usare il comportamento remoto configura:

```dotenv
ATLAS_GEOIP_MODE=remote
GEOIP_API_URL=http://ip-api.com/json
```

L’endpoint deve restituire il formato JSON compatibile con ip-api, inclusi lat, lon, city e country. Il valore mostrato usa HTTP. Puoi configurare un servizio compatibile HTTPS. Atlas invia solo l’IP pubblico della risposta DNS. I domini richiesti e gli IP dei client non fanno parte del lookup. Un provider locale indisponibile mantiene il lookup locale e non attiva richieste remote.

`ATLAS_GEOIP_MODE=disabled` disabilita enrichment. I provider delle basemap rimangono configurati nei preset esistenti e possono richiedere risorse cartografiche esterne.

## Semantica dei risultati

Coordinate e classificazioni sono stime del database. Atlas conserva fonte, build, paese ISO e ASN quando disponibili. I record senza coordinate non ricevono un punto geografico inventato. I nomi del paese vengono ricavati dal campo country del database, con fallback al suo codice ISO. Registered country non viene usato come posizione osservata.

La policy conservativa esclude indirizzi privati, special-purpose e alcuni formati di traduzione IPv6. Gli indirizzi esclusi rimangono unknown. Le definizioni derivano dai [registri IPv4](https://www.iana.org/assignments/iana-ipv4-special-registry/) e [IPv6 IANA](https://www.iana.org/assignments/iana-ipv6-special-registry/). La policy non misura raggiungibilità o flow.

I dettagli DNS/IP nei log sono disattivati. `ATLAS_DEBUG_DNS=true` abilita temporaneamente diagnostica dettagliata. Cache positiva 24 ore, negativa 30 secondi, con limite di entry del profilo. Il payload persistito in analytics.sqlite conserva i risultati degli eventi arricchiti anche dopo la scadenza della cache.

