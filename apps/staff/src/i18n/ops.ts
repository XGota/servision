import type { IncidentKind } from "@servision/api-client";
import { LANG } from "../config.ts";
import type { Lang } from "./strings.ts";

/** Strings of Servision Ops (the admin build): sign-in, Incidents, Venues, New venue and Stations. */
export interface OpsStrings {
  signIn: {
    title: string;
    hint: string;
    email: string;
    password: string;
    totp: string;
    totpHint: string;
    invalid: string;
    notAdmin: string;
  };
  tabs: { incidents: string; venues: string; newVenue: string; stations: string };
  account: { title: string; signedInAs: (name: string) => string };
  incidents: {
    title: string;
    open: (n: number) => string;
    emptyTitle: string;
    emptyHint: string;
    kinds: Record<IncidentKind, string>;
    escalated: (table: string, type: string, level: number) => string;
    stuck: (table: string, state: string, minutes: number) => string;
    offline: (name: string, minutes: number) => string;
  };
  venues: {
    title: string;
    search: string;
    emptyTitle: string;
    noMatch: string;
    code: (code: string) => string;
    noStations: string;
    stations: (online: number, stale: number, revoked: number) => string;
    openIncidents: (n: number) => string;
    active: (age: string) => string;
    noActivity: string;
  };
  detail: {
    lifecycle: string;
    timezone: string;
    tables: (n: number) => string;
    menuItems: (n: number) => string;
    members: string;
    disabled: string;
    stations: string;
    noStations: string;
    incidents: string;
    noIncidents: string;
    actions: string;
    pairingCreate: string;
    pairingHint: string;
    pairingExpiresIn: (clock: string) => string;
    pairingExpired: string;
  };
  csv: {
    title: string;
    hint: string;
    placeholder: string;
    dryRun: string;
    apply: string;
    working: string;
    empty: string;
    tooLong: string;
    rows: (n: number) => string;
    categoriesToCreate: (n: number) => string;
    itemsToCreate: (n: number) => string;
    skippedTitle: (n: number) => string;
    skippedRow: (line: number, category: string, name: string) => string;
    errorsTitle: (n: number) => string;
    errorRow: (line: number, column: string | null, message: string) => string;
    truncated: string;
    dryOk: string;
    withErrors: string;
    applied: (items: number, categories: number) => string;
    appliedNothing: string;
  };
  newVenue: {
    title: string;
    name: string;
    staffCode: string;
    staffCodeHint: string;
    ownerName: string;
    ownerEmail: string;
    tables: string;
    tablesHint: string;
    area: string;
    create: string;
    creating: string;
    nameRequired: string;
    ownerNameRequired: string;
    emailInvalid: string;
    staffCodeInvalid: string;
    tablesDuplicate: string;
    tablesTooMany: string;
    staffCodeTaken: string;
    userDisabled: string;
    created: (name: string) => string;
    passwordTitle: string;
    passwordWarning: string;
    copy: string;
    copyFailed: string;
    existingUser: (email: string) => string;
    ownerLine: (name: string, email: string) => string;
    codeLine: (code: string) => string;
    tablesLine: (n: number) => string;
    openVenue: string;
    another: string;
    recovered: (name: string) => string;
    recoveredNote: string;
    recoveredNoteExistingOwner: string;
    checkFailed: string;
  };
  stations: { title: string; emptyTitle: string; emptyHint: string; partial: string };
  errors: { tooLarge: string; encoding: string; menuChanged: string };
}

const sq: OpsStrings = {
  signIn: {
    title: "Servision Ops",
    hint: "Hyrje për administratorët",
    email: "Email",
    password: "Fjalëkalimi",
    totp: "Kodi (6 shifra)",
    totpHint: "Kodi nga aplikacioni i vërtetimit",
    invalid: "Email-i, fjalëkalimi ose kodi nuk është i saktë.",
    notAdmin: "Kjo llogari nuk ka sesion administratori.",
  },
  tabs: { incidents: "Incidentet", venues: "Vendet", newVenue: "Vend i ri", stations: "Stacionet" },
  account: { title: "Llogaria", signedInAs: (name) => `${name} · Administrator` },
  incidents: {
    title: "Incidentet",
    open: (n) => (n === 1 ? "1 e hapur" : `${n} të hapura`),
    emptyTitle: "Gjithçka në rregull",
    emptyHint: "Asnjë incident i hapur në asnjë vend. Tërhiq poshtë për të rifreskuar.",
    kinds: { task_escalated: "Detyra të ngritura", table_stuck: "Tavolina të ngecura", station_offline: "Stacione pa lidhje" },
    escalated: (table, type, level) => `${table} · ${type} · niveli ${level}`,
    stuck: (table, state, minutes) => `${table} · ${state} prej ${minutes} min`,
    offline: (name, minutes) => `${name} · pa lidhje prej ${minutes} min`,
  },
  venues: {
    title: "Vendet",
    search: "Kërko emrin, kodin ose pronarin",
    emptyTitle: "Asnjë vend",
    noMatch: "Asnjë vend nuk përputhet",
    code: (code) => `Kodi ${code}`,
    noStations: "Pa stacione të çiftëzuara",
    stations: (online, stale, revoked) => `${online} në linjë · ${stale} pa lidhje · ${revoked} të revokuara`,
    openIncidents: (n) => (n === 1 ? "1 incident" : `${n} incidente`),
    active: (age) => `Aktiv para ${age}`,
    noActivity: "Pa aktivitet ende",
  },
  detail: {
    lifecycle: "Faza",
    timezone: "Zona kohore",
    tables: (n) => (n === 1 ? "1 tavolinë" : `${n} tavolina`),
    menuItems: (n) => (n === 1 ? "1 artikull në menu" : `${n} artikuj në menu`),
    members: "Anëtarët",
    disabled: "Çaktivizuar",
    stations: "Stacionet",
    noStations: "Pa stacione të çiftëzuara",
    incidents: "Incidentet",
    noIncidents: "Asnjë incident i hapur",
    actions: "Veprimet",
    pairingCreate: "Krijo kod çiftëzimi",
    pairingHint: "Shkruaje kodin në stacion. Vlen një herë.",
    pairingExpiresIn: (clock) => `Skadon pas ${clock}`,
    pairingExpired: "Kodi skadoi. Krijo një të ri.",
  },
  csv: {
    title: "Importo menunë (CSV)",
    hint: "Ngjit tekstin CSV. Titulli ka category, name_sq, price, vat (opsionale: name_en, available).",
    placeholder: "category,name_sq,price,vat\nKafe,Espreso,0.80,E",
    dryRun: "Provë pa ruajtur",
    apply: "Apliko",
    working: "Po punohet",
    empty: "Ngjit tekstin CSV së pari.",
    tooLong: "Teksti kalon 256 KB.",
    rows: (n) => `Rreshta: ${n}`,
    categoriesToCreate: (n) => `Kategori të reja: ${n}`,
    itemsToCreate: (n) => `Artikuj të rinj: ${n}`,
    skippedTitle: (n) => `Të anashkaluara (ekzistojnë): ${n}`,
    skippedRow: (line, category, name) => `Rreshti ${line}: ${category} · ${name}`,
    errorsTitle: (n) => `Gabime: ${n}`,
    errorRow: (line, column, message) => `Rreshti ${line}${column ? `, kolona ${column}` : ""}: ${message}`,
    truncated: "Ka më shumë gabime se sa shfaqen (100 të parat).",
    dryOk: "Pa gabime. Shiko numrat dhe pastaj apliko.",
    withErrors: "Korrigjo gabimet dhe bëj provën përsëri.",
    applied: (items, categories) => `U importuan ${items} artikuj dhe ${categories} kategori të reja.`,
    appliedNothing: "Asgjë për të shtuar: gjithçka ekziston tashmë.",
  },
  newVenue: {
    title: "Vend i ri",
    name: "Emri i vendit",
    staffCode: "Kodi i stafit (opsional)",
    staffCodeHint: "4 deri në 12 shkronja ose shifra. Bosh: krijohet vetë.",
    ownerName: "Emri i pronarit",
    ownerEmail: "Email-i i pronarit",
    tables: "Tavolinat (opsionale, me presje)",
    tablesHint: "Për shembull T1, T2, T3",
    area: "Zona e tyre",
    create: "Krijo vendin",
    creating: "Po krijohet",
    nameRequired: "Shkruaj emrin e vendit.",
    ownerNameRequired: "Shkruaj emrin e pronarit.",
    emailInvalid: "Email-i nuk është i saktë.",
    staffCodeInvalid: "Kodi ka 4 deri në 12 shkronja ose shifra.",
    tablesDuplicate: "Dy tavolina kanë të njëjtin emër.",
    tablesTooMany: "Maksimumi 200 tavolina.",
    staffCodeTaken: "Ky kod stafi përdoret tashmë.",
    userDisabled: "Ky përdorues është çaktivizuar.",
    created: (name) => `U krijua ${name}`,
    passwordTitle: "Fjalëkalimi i përkohshëm",
    passwordWarning:
      "Shfaqet vetëm një herë. Nuk ruhet askund dhe nuk mund të merret më. Jepja pronarit tani, nga afër ose me kanal të sigurt.",
    copy: "Kopjo / ndaj",
    copyFailed: "Nuk u kopjua. Shkruaje nga ekrani.",
    existingUser: (email) => `${email} ka tashmë llogari: fjalëkalimi i vjetër mbetet dhe merr rolin e pronarit këtu.`,
    ownerLine: (name, email) => `Pronari: ${name} (${email})`,
    codeLine: (code) => `Kodi i stafit: ${code}`,
    tablesLine: (n) => (n === 1 ? "1 tavolinë" : `${n} tavolina`),
    openVenue: "Hap vendin",
    another: "Krijo një tjetër",
    recovered: (name) => `${name} u krijua tashmë`,
    recoveredNote:
      "Përgjigja humbi, por vendi ekziston. Fjalëkalimi i përkohshëm nuk mund të shfaqet më. Nëse ky është vendi i parë i pronarit, rivendose fjalëkalimin e tij përpara se t'ia jepni; nëse pronari ka tashmë një llogari, mos e rivendos, se do ta kyçësh nga vendet e tjera (ky ekran nuk e ofron ende rivendosjen).",
    recoveredNoteExistingOwner:
      "Përgjigja humbi, por vendi ekziston. Pronari ka tashmë një llogari (pronar i një vendi tjetër) dhe fjalëkalimi i tij nuk ndryshoi: mos e rivendos, se do ta kyçësh nga vendet e tjera.",
    checkFailed: "Lidhja u ndërpre dhe nuk u verifikua nëse vendi u krijua. Provo përsëri për ta kontrolluar.",
  },
  stations: {
    title: "Stacionet",
    emptyTitle: "Asnjë stacion i çiftëzuar",
    emptyHint: "Çiftëzo një nga detajet e vendit.",
    partial: "Disa vende nuk u ngarkuan. Lista mund të jetë e paplotë.",
  },
  errors: {
    tooLarge: "Teksti është shumë i madh (maksimumi 256 KB).",
    encoding: "Teksti nuk është UTF-8 i vlefshëm.",
    menuChanged: "Menuja ndryshoi gjatë importit. Provo përsëri.",
  },
};

const en: OpsStrings = {
  signIn: {
    title: "Servision Ops",
    hint: "Admin sign-in",
    email: "Email",
    password: "Password",
    totp: "Code (6 digits)",
    totpHint: "The code from the authenticator app",
    invalid: "Wrong e-mail, password or code.",
    notAdmin: "This account has no admin session.",
  },
  tabs: { incidents: "Incidents", venues: "Venues", newVenue: "New venue", stations: "Stations" },
  account: { title: "Account", signedInAs: (name) => `${name} · Admin` },
  incidents: {
    title: "Incidents",
    open: (n) => `${n} open`,
    emptyTitle: "All clear",
    emptyHint: "No open incidents in any venue. Pull down to refresh.",
    kinds: { task_escalated: "Escalated tasks", table_stuck: "Stuck tables", station_offline: "Stations offline" },
    escalated: (table, type, level) => `${table} · ${type} · level ${level}`,
    stuck: (table, state, minutes) => `${table} · ${state} for ${minutes} min`,
    offline: (name, minutes) => `${name} · not seen for ${minutes} min`,
  },
  venues: {
    title: "Venues",
    search: "Search name, code or owner",
    emptyTitle: "No venues",
    noMatch: "No venue matches",
    code: (code) => `Code ${code}`,
    noStations: "No paired stations",
    stations: (online, stale, revoked) => `${online} online · ${stale} not seen · ${revoked} revoked`,
    openIncidents: (n) => (n === 1 ? "1 incident" : `${n} incidents`),
    active: (age) => `Active ${age} ago`,
    noActivity: "No activity yet",
  },
  detail: {
    lifecycle: "Stage",
    timezone: "Time zone",
    tables: (n) => (n === 1 ? "1 table" : `${n} tables`),
    menuItems: (n) => (n === 1 ? "1 menu item" : `${n} menu items`),
    members: "Members",
    disabled: "Disabled",
    stations: "Stations",
    noStations: "No paired stations",
    incidents: "Incidents",
    noIncidents: "No open incidents",
    actions: "Actions",
    pairingCreate: "Create pairing code",
    pairingHint: "Type the code on the station. It works once.",
    pairingExpiresIn: (clock) => `Expires in ${clock}`,
    pairingExpired: "The code expired. Create a new one.",
  },
  csv: {
    title: "Import menu (CSV)",
    hint: "Paste the CSV text. The header has category, name_sq, price, vat (optional: name_en, available).",
    placeholder: "category,name_sq,price,vat\nKafe,Espreso,0.80,E",
    dryRun: "Dry run",
    apply: "Apply",
    working: "Working",
    empty: "Paste the CSV text first.",
    tooLong: "The text is over 256 KB.",
    rows: (n) => `Rows: ${n}`,
    categoriesToCreate: (n) => `New categories: ${n}`,
    itemsToCreate: (n) => `New items: ${n}`,
    skippedTitle: (n) => `Skipped (already there): ${n}`,
    skippedRow: (line, category, name) => `Line ${line}: ${category} · ${name}`,
    errorsTitle: (n) => `Errors: ${n}`,
    errorRow: (line, column, message) => `Line ${line}${column ? `, column ${column}` : ""}: ${message}`,
    truncated: "There are more errors than listed (the first 100 are shown).",
    dryOk: "No errors. Check the counts, then apply.",
    withErrors: "Fix the errors and run the dry run again.",
    applied: (items, categories) => `Imported ${items} items and ${categories} new categories.`,
    appliedNothing: "Nothing to add: everything is already there.",
  },
  newVenue: {
    title: "New venue",
    name: "Venue name",
    staffCode: "Staff code (optional)",
    staffCodeHint: "4 to 12 letters or digits. Empty: one is generated.",
    ownerName: "Owner name",
    ownerEmail: "Owner e-mail",
    tables: "Tables (optional, comma separated)",
    tablesHint: "For example T1, T2, T3",
    area: "Their area",
    create: "Create venue",
    creating: "Creating",
    nameRequired: "Enter the venue name.",
    ownerNameRequired: "Enter the owner's name.",
    emailInvalid: "The e-mail is not valid.",
    staffCodeInvalid: "The code is 4 to 12 letters or digits.",
    tablesDuplicate: "Two tables have the same name.",
    tablesTooMany: "At most 200 tables.",
    staffCodeTaken: "This staff code is already in use.",
    userDisabled: "This user is disabled.",
    created: (name) => `${name} created`,
    passwordTitle: "Temporary password",
    passwordWarning:
      "Shown once. It is not stored anywhere and cannot be fetched again. Give it to the owner now, in person or over a secure channel.",
    copy: "Copy / share",
    copyFailed: "Could not copy. Read it off the screen.",
    existingUser: (email) => `${email} already has an account: its password stays and it gets the owner role here.`,
    ownerLine: (name, email) => `Owner: ${name} (${email})`,
    codeLine: (code) => `Staff code: ${code}`,
    tablesLine: (n) => (n === 1 ? "1 table" : `${n} tables`),
    openVenue: "Open venue",
    another: "Create another",
    recovered: (name) => `${name} was already created`,
    recoveredNote:
      "The reply was lost, but the venue exists. The temporary password can no longer be shown. If this is the owner's first venue, reset their password before handing over access; if they already had an account, do not reset it, or you lock them out of their other venues (this app does not offer a reset yet).",
    recoveredNoteExistingOwner:
      "The reply was lost, but the venue exists. The owner already has an account (they own another venue) and their password did not change: do not reset it, or you lock them out of their other venues.",
    checkFailed: "The connection dropped and we could not confirm whether the venue was created. Try again to check.",
  },
  stations: {
    title: "Stations",
    emptyTitle: "No paired stations",
    emptyHint: "Pair one from a venue's detail.",
    partial: "Some venues did not load. The list may be incomplete.",
  },
  errors: {
    tooLarge: "The text is too large (at most 256 KB).",
    encoding: "The text is not valid UTF-8.",
    menuChanged: "The menu changed during the import. Try again.",
  },
};

export const OPS_STRINGS: Record<Lang, OpsStrings> = { sq, en };

/** The active Ops strings (see LANG in config.ts). */
export const ops: OpsStrings = OPS_STRINGS[LANG];
