# Territory-to-region data

Atlas uses a pinned two-letter territory projection from **Unicode CLDR 48** (tag `release-48`, released October 29, 2025). The [CLDR release notes](https://cldr.unicode.org/downloads/cldr-48) identify the version. The [official supplemental XML](https://raw.githubusercontent.com/unicode-org/cldr/release-48/common/supplemental/supplementalData.xml) supplies `territoryContainment`, which is [based on UN M49](https://www.unicode.org/reports/tr35/49/tr35-info.html#Supplemental_Territory_Containment). The complete copyright and permission notice from the [pinned Unicode License v3](https://raw.githubusercontent.com/unicode-org/cldr/release-48/LICENSE) is included in the canonical `public/territory-regions.js` and compatibility entry point `server/territory-regions.js`, so distributing the module also keeps the notice.

## Reproducing the projection

1. Read the pinned XML's `territoryContainment` element. The exact lines beginning with its opening tag (including its inline comment) through its closing tag, including original indentation, with LF line ends and one final LF, have SHA-256 `b86ad5693653c3f226d3f6bcbc10f396cb68dc4f8b0ca91dc84b856caa5ab66e`. This is a digest of the element's text, **not** of the whole XML file.
2. Walk the children of world `001`, keeping their top-level numeric region for each descendant. Omit containment rows with `grouping="true"`, `status="grouping"`, or `status="deprecated"`. Follow internal groups such as `QO`; retain only unique two-letter territory leaves. This yields 257 leaves.
3. Reassign only `AQ` to `010` (Antarctica is an area with no parent region in the [UN M49 overview](https://unstats.un.org/unsd/methodology/m49/overview/), instead of CLDR's Outlying Oceania). Sort the final mappings by territory and write each as `CODE REGION\n` for the canonical digest `a107c434f1695aa32e7ecbc038ea35215bbb430cc4a29cab60b85546fae24b7e`.

| Code | Atlas label | Territories |
| --- | --- | ---: |
| 002 | Africa | 62 |
| 019 | Americas | 57 |
| 142 | Asia | 51 |
| 150 | Europe | 53 |
| 009 | Oceania | 33 |
| 010 | Antarctica | 1 |

CLDR is not an authoritative list of sovereign states or an exact copy of UN M49. The projection preserves the published CLDR statistical regions for two-letter territory keys, including some codes outside ISO 3166-1. For example, Greenland and French Guiana map to Americas, Hong Kong and Taiwan to Asia, and XK to Europe. The lookup is ASCII case-insensitive, does not guess aliases or normalize names, and returns `null` for missing, historical, grouping or unmapped keys. A caller must keep unknowns separate, not select a region based on language, coordinates or the sovereign state's region.

Run `node --test scripts/check-territory-regions.mjs` to check representative data, the full deterministic mapping and the embedded license. No build/runtime network access is needed for the lookup.
