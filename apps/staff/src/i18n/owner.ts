import type { StationStatus, VatLetter } from "@servision/api-client";
import { LANG } from "../config.ts";
import type { Lang } from "./strings.ts";

/** Strings of the owner and manager screens (Floor sheet, Today, Alerts, Menu, Staff, Settings). */
export interface OwnerStrings {
  common: {
    save: string;
    saving: string;
    cancel: string;
    delete: string;
    edit: string;
    close: string;
    retry: string;
    loading: string;
    refreshFailed: string;
    errorTitle: string;
    errorHint: string;
    saved: string;
    ownerOnly: string;
  };
  errors: {
    network: string;
    server: string;
    forbidden: string;
    notFound: string;
    invalid: string;
    pinInUse: string;
    pinInvalid: string;
    staffLimit: string;
    staffDisabled: string;
    cannotModifyOwner: string;
    sectionExists: string;
    invalidUser: string;
    invalidTables: string;
    priceInvalid: string;
    nameInvalid: string;
  };
  sheet: {
    seats: (n: number) => string;
    timeInState: string;
    tasks: string;
    noTasks: string;
    mine: string;
    override: string;
    overrideFailed: string;
    current: string;
  };
  today: {
    orders: string;
    items: string;
    revenue: string;
    guestCalls: string;
    billRequests: string;
    medianAccept: string;
    p90Accept: string;
    escalations: string;
    tablesTurned: string;
    noData: string;
    seconds: (s: number) => string;
    date: (date: string) => string;
  };
  alerts: {
    escalated: string;
    tables: string;
    stations: string;
    emptyTitle: string;
    emptyHint: string;
    minutes: (n: number) => string;
    openTable: (name: string) => string;
    stationSeen: (minutes: number) => string;
    neverSeen: string;
  };
  menu: {
    addCategory: string;
    addItem: string;
    editCategory: string;
    editItem: string;
    newCategory: string;
    newItem: string;
    nameSq: string;
    nameEn: string;
    price: string;
    pricePlaceholder: string;
    vat: string;
    vatNames: Record<VatLetter, string>;
    available: string;
    unavailable: string;
    moveUp: (name: string) => string;
    moveDown: (name: string) => string;
    toggleAvailable: (name: string) => string;
    deleteCategoryTitle: (name: string) => string;
    deleteCategoryBody: string;
    deleteItemTitle: (name: string) => string;
    deleteItemBody: string;
    emptyTitle: string;
    emptyHint: string;
    noItems: string;
    nameRequired: string;
    nameTooLong: string;
    priceInvalid: string;
    vatRequired: string;
  };
  staff: {
    members: string;
    sections: string;
    addMember: string;
    name: string;
    role: string;
    pin: string;
    pinHint: string;
    pinInvalid: string;
    nameRequired: string;
    disabled: string;
    noPin: string;
    resetPin: string;
    newPinFor: (name: string) => string;
    disable: string;
    disableTitle: (name: string) => string;
    disableBody: string;
    addSection: string;
    editSection: string;
    newSection: string;
    sectionName: string;
    sectionWaiter: string;
    noWaiter: string;
    sectionTables: string;
    tablesCount: (n: number) => string;
    unassigned: string;
    deleteSectionTitle: (name: string) => string;
    deleteSectionBody: string;
    sectionsEmpty: string;
    membersEmpty: string;
  };
  settings: {
    venue: string;
    venueName: string;
    languages: string;
    languageNames: Record<string, string>;
    defaultLanguage: string;
    languageRequired: string;
    escalation: string;
    escalationHint: string;
    minutesFor: (priority: string) => string;
    defaultIs: (minutes: string) => string;
    reset: string;
    thresholdInvalid: string;
    tableAlert: string;
    tableAlertInvalid: string;
    staffCode: string;
    rotateCode: string;
    rotateCodeTitle: string;
    rotateCodeBody: string;
    qr: string;
    qrHint: string;
    qrRotate: string;
    qrRotateTitle: (table: string) => string;
    qrRotateBody: string;
    station: string;
    pairingCreate: string;
    pairingHint: string;
    pairingExpiresIn: (clock: string) => string;
    pairingExpired: string;
    stationsEmpty: string;
    stationStatus: Record<StationStatus, string>;
    stationSeen: (age: string) => string;
    revoke: string;
    revokeTitle: (name: string) => string;
    revokeBody: string;
  };
  venueLost: (venue: string) => string;
  dismiss: string;
}

const sq: OwnerStrings = {
  common: {
    save: "Ruaj",
    saving: "Po ruhet",
    cancel: "Anulo",
    delete: "Fshi",
    edit: "Ndrysho",
    close: "Mbyll",
    retry: "Provo përsëri",
    loading: "Po ngarkohet",
    refreshFailed: "Rifreskimi dështoi. Po shfaqen të dhënat e fundit.",
    errorTitle: "S'ka lidhje me serverin",
    errorHint: "Kontrollo rrjetin dhe provo përsëri.",
    saved: "U ruajt",
    ownerOnly: "Vetëm pronari",
  },
  errors: {
    network: "S'ka lidhje me serverin. Provo përsëri.",
    server: "Diçka shkoi keq. Provo përsëri.",
    forbidden: "Nuk ke leje për këtë veprim.",
    notFound: "Nuk u gjet më. Rifresko dhe provo përsëri.",
    invalid: "Kontrollo fushat dhe provo përsëri.",
    pinInUse: "Ky PIN e përdor një anëtar tjetër. Zgjidh një PIN tjetër.",
    pinInvalid: "PIN-i duhet të ketë 4 deri në 6 shifra.",
    staffLimit: "Arrite kufirin e anëtarëve të stafit.",
    staffDisabled: "Ky anëtar është çaktivizuar.",
    cannotModifyOwner: "Pronari nuk ndryshohet këtu.",
    sectionExists: "Ekziston një zonë me këtë emër.",
    invalidUser: "Kamarieri nuk është më aktiv.",
    invalidTables: "Disa tavolina nuk ekzistojnë më.",
    priceInvalid: "Çmimi nuk është i vlefshëm.",
    nameInvalid: "Emri nuk është i vlefshëm (1 deri në 80 shkronja).",
  },
  sheet: {
    seats: (n) => `${n} vende`,
    timeInState: "Kohë në këtë gjendje",
    tasks: "Detyrat e hapura",
    noTasks: "Asnjë detyrë e hapur",
    mine: "E pranuar nga ti",
    override: "Ndrysho gjendjen",
    overrideFailed: "Gjendja nuk u ndryshua. Provo përsëri.",
    current: "Aktuale",
  },
  today: {
    orders: "Porosi",
    items: "Artikuj",
    revenue: "Të ardhura",
    guestCalls: "Thirrje kamarieri",
    billRequests: "Kërkesa për llogari",
    medianAccept: "Pranimi, mesatarisht",
    p90Accept: "Pranimi, 9 nga 10 brenda",
    escalations: "Përshkallëzime",
    tablesTurned: "Tavolina të kthyera",
    noData: "–",
    seconds: (s) => (s < 60 ? `${Math.round(s)} sek` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} sek`),
    date: (date) => `Sot, ${date}`,
  },
  alerts: {
    escalated: "Detyra të përshkallëzuara",
    tables: "Tavolina të ngecura",
    stations: "Stacione pa lidhje",
    emptyTitle: "Asnjë alarm",
    emptyHint: "Gjithçka është në rregull.",
    minutes: (n) => `${n} min`,
    openTable: (name) => `Hap ${name} në sallë`,
    stationSeen: (minutes) => `Pa lidhje prej ${minutes} min`,
    neverSeen: "Asnjëherë i lidhur",
  },
  menu: {
    addCategory: "Shto kategori",
    addItem: "Shto artikull",
    editCategory: "Ndrysho kategorinë",
    editItem: "Ndrysho artikullin",
    newCategory: "Kategori e re",
    newItem: "Artikull i ri",
    nameSq: "Emri (shqip)",
    nameEn: "Emri (anglisht, opsional)",
    price: "Çmimi në euro",
    pricePlaceholder: "p.sh. 1,50",
    vat: "TVSH",
    vatNames: { A: "E përjashtuar", C: "0 %", D: "8 %", E: "18 %" },
    available: "Në dispozicion",
    unavailable: "Jo në dispozicion",
    moveUp: (name) => `Lëviz lart: ${name}`,
    moveDown: (name) => `Lëviz poshtë: ${name}`,
    toggleAvailable: (name) => `Në dispozicion: ${name}`,
    deleteCategoryTitle: (name) => `Të fshihet kategoria "${name}"?`,
    deleteCategoryBody: "Kategoria dhe artikujt e saj fshihen nga menuja. Porositë e vjetra e ruajnë emrin dhe çmimin.",
    deleteItemTitle: (name) => `Të fshihet "${name}"?`,
    deleteItemBody: "Artikulli fshihet nga menuja dhe nuk rikthehet. Porositë e vjetra e ruajnë emrin dhe çmimin.",
    emptyTitle: "Menuja është bosh",
    emptyHint: "Shto një kategori, pastaj artikujt e saj.",
    noItems: "Asnjë artikull",
    nameRequired: "Shkruaj emrin.",
    nameTooLong: "Emri ka më së shumti 80 shkronja.",
    priceInvalid: "Shkruaj çmimin në euro, p.sh. 1,50 (deri në 4 shifra pas presjes).",
    vatRequired: "Zgjidh TVSH-në.",
  },
  staff: {
    members: "Anëtarët",
    sections: "Zonat",
    addMember: "Shto anëtar",
    name: "Emri",
    role: "Roli",
    pin: "PIN",
    pinHint: "4 deri në 6 shifra",
    pinInvalid: "PIN-i duhet të ketë 4 deri në 6 shifra.",
    nameRequired: "Shkruaj emrin.",
    disabled: "Çaktivizuar",
    noPin: "Pa PIN",
    resetPin: "Ndrysho PIN-in",
    newPinFor: (name) => `PIN i ri për ${name}`,
    disable: "Çaktivizo",
    disableTitle: (name) => `Të çaktivizohet ${name}?`,
    disableBody: "Anëtari del menjëherë nga sistemi dhe nuk mund të hyjë më me PIN.",
    addSection: "Shto zonë",
    editSection: "Ndrysho zonën",
    newSection: "Zonë e re",
    sectionName: "Emri i zonës",
    sectionWaiter: "Kamarieri",
    noWaiter: "Pa kamarier",
    sectionTables: "Tavolinat",
    tablesCount: (n) => (n === 1 ? "1 tavolinë" : `${n} tavolina`),
    unassigned: "Pa kamarier",
    deleteSectionTitle: (name) => `Të fshihet zona "${name}"?`,
    deleteSectionBody: "Tavolinat mbeten; vetëm grupimi fshihet.",
    sectionsEmpty: "Asnjë zonë. Shto një dhe cakto kamarierin e tavolinat.",
    membersEmpty: "Asnjë anëtar",
  },
  settings: {
    venue: "Vendi",
    venueName: "Emri i vendit",
    languages: "Gjuhët e faqes së mysafirit",
    languageNames: { sq: "Shqip", en: "English" },
    defaultLanguage: "kryesore",
    languageRequired: "Zgjidh të paktën një gjuhë.",
    escalation: "Përshkallëzimi",
    escalationHint: "Pas sa minutash një detyrë e papranuar përshkallëzohet, sipas rëndësisë.",
    minutesFor: (priority) => `${priority} (minuta)`,
    defaultIs: (minutes) => `Parazgjedhja: ${minutes} min`,
    reset: "Rivendos",
    thresholdInvalid: "Shkruaj minutat: nga 1 sekondë deri në 24 orë.",
    tableAlert: "Alarmi i tavolinës (minuta)",
    tableAlertInvalid: "Shkruaj një numër të plotë nga 1 deri në 240.",
    staffCode: "Kodi i stafit",
    rotateCode: "Ndrysho kodin",
    rotateCodeTitle: "Të ndryshohet kodi i stafit?",
    rotateCodeBody: "Kodi i vjetër nuk funksionon më për hyrje. Njoftoje stafin për kodin e ri.",
    qr: "Kodet QR",
    qrHint: "Një kod për çdo tavolinë. Nëse ndryshohet, QR-ja e printuar nuk funksionon më.",
    qrRotate: "Ndrysho",
    qrRotateTitle: (table) => `Të ndryshohet QR-ja e ${table}?`,
    qrRotateBody: "QR-ja e vjetër nuk hapet më. Printo dhe ngjit QR-në e re.",
    station: "Stacioni",
    pairingCreate: "Krijo kod çiftëzimi",
    pairingHint: "Shkruaje kodin në stacion. Vlen një herë.",
    pairingExpiresIn: (clock) => `Skadon pas ${clock}`,
    pairingExpired: "Kodi skadoi. Krijo një të ri.",
    stationsEmpty: "Asnjë stacion i çiftëzuar",
    stationStatus: { online: "Në linjë", stale: "Pa lidhje", revoked: "Revokuar" },
    stationSeen: (age) => `Parë: ${age}`,
    revoke: "Revoko",
    revokeTitle: (name) => `Të revokohet stacioni "${name}"?`,
    revokeBody: "Stacioni humb qasjen menjëherë dhe duhet çiftëzuar përsëri me kod të ri.",
  },
  venueLost: (venue) => `Nuk ke më qasje në ${venue}.`,
  dismiss: "Mbyll",
};

const en: OwnerStrings = {
  common: {
    save: "Save",
    saving: "Saving",
    cancel: "Cancel",
    delete: "Delete",
    edit: "Edit",
    close: "Close",
    retry: "Try again",
    loading: "Loading",
    refreshFailed: "Refresh failed. Showing the last data.",
    errorTitle: "Can't reach the server",
    errorHint: "Check the network and try again.",
    saved: "Saved",
    ownerOnly: "Owner only",
  },
  errors: {
    network: "Can't reach the server. Try again.",
    server: "Something went wrong. Try again.",
    forbidden: "You are not allowed to do this.",
    notFound: "Not found any more. Refresh and try again.",
    invalid: "Check the fields and try again.",
    pinInUse: "Another member already uses this PIN. Choose a different PIN.",
    pinInvalid: "The PIN must have 4 to 6 digits.",
    staffLimit: "The staff limit is reached.",
    staffDisabled: "This member is disabled.",
    cannotModifyOwner: "The owner can't be changed here.",
    sectionExists: "A section with this name already exists.",
    invalidUser: "That waiter is no longer active.",
    invalidTables: "Some tables no longer exist.",
    priceInvalid: "The price is not valid.",
    nameInvalid: "The name is not valid (1 to 80 characters).",
  },
  sheet: {
    seats: (n) => `${n} seats`,
    timeInState: "Time in this state",
    tasks: "Open tasks",
    noTasks: "No open tasks",
    mine: "Accepted by you",
    override: "Change state",
    overrideFailed: "The state was not changed. Try again.",
    current: "Current",
  },
  today: {
    orders: "Orders",
    items: "Items",
    revenue: "Revenue",
    guestCalls: "Waiter calls",
    billRequests: "Bill requests",
    medianAccept: "Time to accept, median",
    p90Accept: "Time to accept, 9 in 10 within",
    escalations: "Escalations",
    tablesTurned: "Tables turned",
    noData: "–",
    seconds: (s) => (s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`),
    date: (date) => `Today, ${date}`,
  },
  alerts: {
    escalated: "Escalated tasks",
    tables: "Stuck tables",
    stations: "Stale stations",
    emptyTitle: "No alerts",
    emptyHint: "Everything is in order.",
    minutes: (n) => `${n} min`,
    openTable: (name) => `Open ${name} on the floor`,
    stationSeen: (minutes) => `Not seen for ${minutes} min`,
    neverSeen: "Never seen",
  },
  menu: {
    addCategory: "Add category",
    addItem: "Add item",
    editCategory: "Edit category",
    editItem: "Edit item",
    newCategory: "New category",
    newItem: "New item",
    nameSq: "Name (Albanian)",
    nameEn: "Name (English, optional)",
    price: "Price in euros",
    pricePlaceholder: "e.g. 1,50",
    vat: "VAT",
    vatNames: { A: "Exempt", C: "0 %", D: "8 %", E: "18 %" },
    available: "Available",
    unavailable: "Unavailable",
    moveUp: (name) => `Move up: ${name}`,
    moveDown: (name) => `Move down: ${name}`,
    toggleAvailable: (name) => `Available: ${name}`,
    deleteCategoryTitle: (name) => `Delete the category "${name}"?`,
    deleteCategoryBody: "The category and its items leave the menu. Old orders keep their name and price.",
    deleteItemTitle: (name) => `Delete "${name}"?`,
    deleteItemBody: "The item leaves the menu and can't be restored. Old orders keep their name and price.",
    emptyTitle: "The menu is empty",
    emptyHint: "Add a category, then its items.",
    noItems: "No items",
    nameRequired: "Enter the name.",
    nameTooLong: "The name has at most 80 characters.",
    priceInvalid: "Enter the price in euros, e.g. 1,50 (up to 4 decimals).",
    vatRequired: "Choose the VAT.",
  },
  staff: {
    members: "Members",
    sections: "Sections",
    addMember: "Add member",
    name: "Name",
    role: "Role",
    pin: "PIN",
    pinHint: "4 to 6 digits",
    pinInvalid: "The PIN must have 4 to 6 digits.",
    nameRequired: "Enter the name.",
    disabled: "Disabled",
    noPin: "No PIN",
    resetPin: "Change PIN",
    newPinFor: (name) => `New PIN for ${name}`,
    disable: "Disable",
    disableTitle: (name) => `Disable ${name}?`,
    disableBody: "The member is signed out at once and can no longer sign in with a PIN.",
    addSection: "Add section",
    editSection: "Edit section",
    newSection: "New section",
    sectionName: "Section name",
    sectionWaiter: "Waiter",
    noWaiter: "No waiter",
    sectionTables: "Tables",
    tablesCount: (n) => (n === 1 ? "1 table" : `${n} tables`),
    unassigned: "No waiter",
    deleteSectionTitle: (name) => `Delete the section "${name}"?`,
    deleteSectionBody: "The tables stay; only the grouping is deleted.",
    sectionsEmpty: "No sections. Add one and assign a waiter and tables.",
    membersEmpty: "No members",
  },
  settings: {
    venue: "Venue",
    venueName: "Venue name",
    languages: "Guest page languages",
    languageNames: { sq: "Shqip", en: "English" },
    defaultLanguage: "default",
    languageRequired: "Choose at least one language.",
    escalation: "Escalation",
    escalationHint: "After how many minutes an unaccepted task escalates, by priority.",
    minutesFor: (priority) => `${priority} (minutes)`,
    defaultIs: (minutes) => `Default: ${minutes} min`,
    reset: "Reset",
    thresholdInvalid: "Enter minutes: from 1 second to 24 hours.",
    tableAlert: "Table alert (minutes)",
    tableAlertInvalid: "Enter a whole number from 1 to 240.",
    staffCode: "Staff code",
    rotateCode: "Change code",
    rotateCodeTitle: "Change the staff code?",
    rotateCodeBody: "The old code stops working for sign-in. Tell the staff the new code.",
    qr: "QR codes",
    qrHint: "One code per table. If changed, the printed QR stops working.",
    qrRotate: "Change",
    qrRotateTitle: (table) => `Change the QR of ${table}?`,
    qrRotateBody: "The old QR no longer opens. Print and stick the new one.",
    station: "Station",
    pairingCreate: "Create pairing code",
    pairingHint: "Type the code on the station. It works once.",
    pairingExpiresIn: (clock) => `Expires in ${clock}`,
    pairingExpired: "The code expired. Create a new one.",
    stationsEmpty: "No paired stations",
    stationStatus: { online: "Online", stale: "Not seen", revoked: "Revoked" },
    stationSeen: (age) => `Seen: ${age}`,
    revoke: "Revoke",
    revokeTitle: (name) => `Revoke the station "${name}"?`,
    revokeBody: "The station loses access at once and must be paired again with a new code.",
  },
  venueLost: (venue) => `You no longer have access to ${venue}.`,
  dismiss: "Dismiss",
};

export const OWNER_STRINGS: Record<Lang, OwnerStrings> = { sq, en };

/** The active owner-screen strings (see LANG in config.ts). */
export const o: OwnerStrings = OWNER_STRINGS[LANG];
