// Territory-to-region projection of CLDR 48, based on UN M49. See docs/TERRITORY-REGIONS.md.
// This statistical lookup does not classify sovereignty. No runtime I/O or dependency.
// The release data's exact Unicode license accompanies this copy below.

/*
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 2004-2025 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.
Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.
THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.
IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.
Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.

SPDX-License-Identifier: Unicode-3.0
*/

const territoriesByRegion = {
  '002': [
    'AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EA EG EH ER ET GA',
    'GH GM GN GQ GW IC IO KE KM LR LS LY MA MG ML MR MU MW MZ',
    'NA NE NG RE RW SC SD SH SL SN SO SS ST SZ TD TF TG TN TZ',
    'UG YT ZA ZM ZW',
  ].join(' '),
  '019': [
    'AG AI AR AW BB BL BM BO BQ BR BS BV BZ CA CL CO CR CU CW',
    'DM DO EC FK GD GF GL GP GS GT GY HN HT JM KN KY LC MF MQ',
    'MS MX NI PA PE PM PR PY SR SV SX TC TT US UY VC VE VG VI',
  ].join(' '),
  '142': [
    'AE AF AM AZ BD BH BN BT CN CY GE HK ID IL IN IQ IR JO JP',
    'KG KH KP KR KW KZ LA LB LK MM MN MO MV MY NP OM PH PK PS',
    'QA SA SG SY TH TJ TL TM TR TW UZ VN YE',
  ].join(' '),
  '150': [
    'AD AL AT AX BA BE BG BY CH CQ CZ DE DK EE ES FI FO FR GB',
    'GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT',
    'NL NO PL PT RO RS RU SE SI SJ SK SM UA VA XK',
  ].join(' '),
  '009': [
    'AC AS AU CC CK CP CX DG FJ FM GU HM KI MH MP NC NF NR NU',
    'NZ PF PG PN PW SB TA TK TO TV UM VU WF WS',
  ].join(' '),
  '010': [
    'AQ',
  ].join(' '),
};

const regionByTerritory = new Map(
  Object.entries(territoriesByRegion).flatMap(([region, list]) => list.split(' ').map(code => [code, region]))
);

/**
 * Resolve a documented CLDR two-letter territory code or return null if unmapped.
 * @returns {'002'|'019'|'142'|'150'|'009'|'010'|null}
 */
export function regionForTerritory(code) {
  if (typeof code !== 'string' || code.length !== 2 || !/^[A-Za-z]{2}$/.test(code)) return null;
  return regionByTerritory.get(code.toUpperCase()) ?? null;
}
