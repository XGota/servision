import type { TableState } from "@servision/domain";
import type { Role, TaskPriority, TaskType } from "@servision/api-client";
import { LANG } from "../config.ts";

export type Lang = "sq" | "en";

export interface Strings {
  tabs: {
    inbox: string;
    floor: string;
    /** The owner's way into the Inbox. */
    tasks: string;
    today: string;
    alerts: string;
    menu: string;
    staff: string;
    settings: string;
  };
  signIn: {
    title: string;
    modeOwner: string;
    modeStaff: string;
    email: string;
    password: string;
    venueCode: string;
    pin: string;
    pinHint: string;
    deleteDigit: string;
    submit: string;
    submitting: string;
    /** The first-launch check of a stored session. */
    restoring: string;
    sessionEnded: string;
    invalidOwner: string;
    invalidStaff: string;
    /** `minutes` is the lockout wait rounded up to whole minutes (at least 1). */
    locked: (minutes: number) => string;
    rateLimited: (seconds: number | undefined) => string;
    busy: string;
    network: string;
    server: string;
    badRequest: string;
    /** Shown on the demo build only (`EXPO_PUBLIC_DEMO=1`). */
    demoNote: string;
  };
  restore: { title: string; hint: string; retry: string };
  account: {
    title: string;
    signOut: string;
    changeVenue: string;
    cancel: string;
    signedInAs: (name: string, venue: string) => string;
    role: Record<Role, string>;
  };
  venuePicker: { title: string; hint: string };
  noVenue: { title: string; hint: string };
  placeholder: { forbiddenTitle: string; forbiddenHint: string };
  inbox: {
    title: string;
    accept: string;
    done: string;
    mine: string;
    openTasks: string;
    /** Chip text: "Escalated 2"; the bare word when the level is unknown (0). */
    escalated: (level: number) => string;
    emptyTitle: string;
    emptyHint: string;
    errorTitle: string;
    errorHint: string;
    retry: string;
    refreshFailed: string;
    takenByColleague: string;
    notOpen: string;
    taskGone: string;
    acceptFailed: string;
    noConnection: string;
    notAccepted: string;
    doneFailed: string;
  };
  connection: { offline: string };
  floor: {
    title: string;
    tables: (n: number) => string;
    emptyTitle: string;
    errorTitle: string;
    errorHint: string;
    retry: string;
    loading: string;
    seats: (n: number) => string;
  };
  taskType: Record<TaskType, string>;
  priority: Record<TaskPriority, string>;
  tableState: Record<TableState, string>;
  age: { now: string; minutes: (n: number) => string; hours: (n: number) => string };
}

const sq: Strings = {
  tabs: {
    inbox: "Kutia",
    floor: "Salla",
    tasks: "Detyrat",
    today: "Sot",
    alerts: "Alarmet",
    menu: "Menuja",
    staff: "Stafi",
    settings: "Cilësimet",
  },
  signIn: {
    title: "Hyr në Servision",
    modeOwner: "Pronar",
    modeStaff: "Staf",
    email: "Email",
    password: "Fjalëkalimi",
    venueCode: "Kodi i vendit",
    pin: "PIN",
    pinHint: "PIN-i ka 4 deri në 6 shifra",
    deleteDigit: "Fshi shifrën",
    submit: "Hyr",
    submitting: "Po hyhet",
    restoring: "Po kontrollohet sesioni",
    sessionEnded: "Sesioni përfundoi. Hyr përsëri.",
    invalidOwner: "Email-i ose fjalëkalimi nuk është i saktë.",
    invalidStaff: "Kodi i vendit ose PIN-i nuk është i saktë.",
    locked: (minutes) =>
      `Shumë përpjekje të gabuara. Provo përsëri pas ${minutes} ${minutes === 1 ? "minute" : "minutash"}.`,
    rateLimited: (seconds) =>
      seconds === undefined
        ? "Shumë kërkesa. Prit pak dhe provo përsëri."
        : `Shumë kërkesa. Provo përsëri pas ${seconds} sekondash.`,
    busy: "Serveri është i zënë. Provo përsëri pas pak.",
    network: "S'ka lidhje me serverin. Kontrollo rrjetin dhe provo përsëri.",
    server: "Diçka shkoi keq. Provo përsëri.",
    badRequest: "Plotëso të gjitha fushat.",
    demoNote: "Kjo është një demo pa server. Çdo kod dhe PIN, ose çdo email dhe fjalëkalim, funksionon.",
  },
  restore: {
    title: "S'ka lidhje me serverin",
    hint: "Sesioni yt është ruajtur. Kontrollo rrjetin dhe provo përsëri.",
    retry: "Provo përsëri",
  },
  account: {
    title: "Llogaria",
    signOut: "Dil",
    changeVenue: "Ndrysho vendin",
    cancel: "Anulo",
    signedInAs: (name, venue) => `${name} · ${venue}`,
    role: { owner: "Pronar", manager: "Menaxher", waiter: "Kamarier" },
  },
  venuePicker: { title: "Zgjidh vendin", hint: "Ke qasje në disa vende. Cilin do të hapësh?" },
  noVenue: {
    title: "Asnjë vend i lidhur",
    hint: "Kjo llogari nuk ka qasje në asnjë vend. Kontakto pronarin.",
  },
  placeholder: {
    forbiddenTitle: "Nuk ke qasje",
    forbiddenHint: "Ky ekran është vetëm për pronarin dhe menaxherin.",
  },
  inbox: {
    title: "Kutia",
    accept: "Prano",
    done: "Kryer",
    mine: "Të miat",
    openTasks: "Të reja",
    escalated: (level) => (level > 0 ? `Përshkallëzuar ${level}` : "Përshkallëzuar"),
    emptyTitle: "Asgjë për t'u bërë",
    emptyHint: "Detyrat e reja shfaqen këtu. Tërhiq poshtë për të rifreskuar.",
    errorTitle: "S'ka lidhje me serverin",
    errorHint: "Kontrollo rrjetin dhe provo përsëri.",
    retry: "Provo përsëri",
    refreshFailed: "Rifreskimi dështoi. Po shfaqen të dhënat e fundit.",
    takenByColleague: "E mori një koleg",
    notOpen: "Detyra nuk është më e hapur",
    taskGone: "Detyra nuk ekziston më",
    acceptFailed: "Nuk u pranua. Provo përsëri.",
    noConnection: "S'ka lidhje. Provo përsëri.",
    notAccepted: "Detyra nuk është më e pranuar nga ti",
    doneFailed: "Nuk u shënua si kryer. Provo përsëri.",
  },
  connection: { offline: "Pa lidhje" },
  floor: {
    title: "Salla",
    tables: (n) => (n === 1 ? "1 tavolinë" : `${n} tavolina`),
    emptyTitle: "Nuk ka tavolina",
    errorTitle: "S'ka lidhje me serverin",
    errorHint: "Kontrollo rrjetin dhe provo përsëri.",
    retry: "Provo përsëri",
    loading: "Po ngarkohet",
    seats: (n) => `${n} vende`,
  },
  taskType: {
    call: "Thërret kamarierin",
    bring_bill: "Kërkon llogarinë",
    confirm_order: "Konfirmo porosinë",
    greet: "Përshëndet",
    clear: "Pastro tavolinën",
  },
  priority: { high: "Urgjente", medium: "Mesatare", low: "E ulët" },
  tableState: {
    free: "E lirë",
    seated: "Të ulur",
    attended: "E vizituar",
    ordered: "Porositur",
    bill_requested: "Kërkon llogarinë",
    away: "Mungojnë",
    needs_clearing: "Për pastrim",
  },
  age: { now: "tani", minutes: (n) => `${n} min`, hours: (n) => `${n} orë` },
};

const en: Strings = {
  tabs: {
    inbox: "Inbox",
    floor: "Floor",
    tasks: "Tasks",
    today: "Today",
    alerts: "Alerts",
    menu: "Menu",
    staff: "Staff",
    settings: "Settings",
  },
  signIn: {
    title: "Sign in to Servision",
    modeOwner: "Owner",
    modeStaff: "Staff",
    email: "Email",
    password: "Password",
    venueCode: "Venue code",
    pin: "PIN",
    pinHint: "The PIN has 4 to 6 digits",
    deleteDigit: "Delete digit",
    submit: "Sign in",
    submitting: "Signing in",
    restoring: "Checking your session",
    sessionEnded: "Your session ended. Sign in again.",
    invalidOwner: "The email or password is not right.",
    invalidStaff: "The venue code or PIN is not right.",
    locked: (minutes) =>
      `Too many wrong attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
    rateLimited: (seconds) =>
      seconds === undefined
        ? "Too many requests. Wait a moment and try again."
        : `Too many requests. Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`,
    busy: "The server is busy. Try again shortly.",
    network: "Can't reach the server. Check the network and try again.",
    server: "Something went wrong. Try again.",
    badRequest: "Fill in all the fields.",
    demoNote: "This is a demo with no server. Any venue code and PIN, or any email and password, works.",
  },
  restore: {
    title: "Can't reach the server",
    hint: "Your session is saved. Check the network and try again.",
    retry: "Try again",
  },
  account: {
    title: "Account",
    signOut: "Sign out",
    changeVenue: "Change venue",
    cancel: "Cancel",
    signedInAs: (name, venue) => `${name} · ${venue}`,
    role: { owner: "Owner", manager: "Manager", waiter: "Waiter" },
  },
  venuePicker: { title: "Choose a venue", hint: "You have access to several venues. Which one do you want to open?" },
  noVenue: {
    title: "No venue linked",
    hint: "This account has no access to any venue. Contact the owner.",
  },
  placeholder: {
    forbiddenTitle: "No access",
    forbiddenHint: "This screen is for the owner and managers only.",
  },
  inbox: {
    title: "Inbox",
    accept: "Accept",
    done: "Done",
    mine: "Mine",
    openTasks: "New",
    escalated: (level) => (level > 0 ? `Escalated ${level}` : "Escalated"),
    emptyTitle: "Nothing to do",
    emptyHint: "New tasks show up here. Pull down to refresh.",
    errorTitle: "Can't reach the server",
    errorHint: "Check the network and try again.",
    retry: "Try again",
    refreshFailed: "Refresh failed. Showing the last data.",
    takenByColleague: "Already taken by a colleague",
    notOpen: "This task is no longer open",
    taskGone: "This task no longer exists",
    acceptFailed: "Could not accept. Try again.",
    noConnection: "No connection. Try again.",
    notAccepted: "You no longer hold this task",
    doneFailed: "Could not mark it done. Try again.",
  },
  connection: { offline: "Offline" },
  floor: {
    title: "Floor",
    tables: (n) => (n === 1 ? "1 table" : `${n} tables`),
    emptyTitle: "No tables",
    errorTitle: "Can't reach the server",
    errorHint: "Check the network and try again.",
    retry: "Try again",
    loading: "Loading",
    seats: (n) => `${n} seats`,
  },
  taskType: {
    call: "Calling the waiter",
    bring_bill: "Wants the bill",
    confirm_order: "Confirm the order",
    greet: "Greet",
    clear: "Clear the table",
  },
  priority: { high: "Urgent", medium: "Medium", low: "Low" },
  tableState: {
    free: "Free",
    seated: "Seated",
    attended: "Attended",
    ordered: "Ordered",
    bill_requested: "Bill requested",
    away: "Away",
    needs_clearing: "Needs clearing",
  },
  age: { now: "now", minutes: (n) => `${n} min`, hours: (n) => `${n} h` },
};

export const STRINGS: Record<Lang, Strings> = { sq, en };

/** The active strings (see LANG in config.ts). */
export const t: Strings = STRINGS[LANG];

/** "2 min" style age of an ISO timestamp relative to `now` (ms). */
export function formatAge(iso: string, now: number, s: Strings = t): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return s.age.now;
  if (minutes < 60) return s.age.minutes(minutes);
  return s.age.hours(Math.floor(minutes / 60));
}
