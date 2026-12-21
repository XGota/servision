import { describe, expect, it } from "vitest";
import { CATALOG } from "./catalog.ts";
import { formatPriceComma, menuCsv, planDemo, planSections, staffCodeFor, venueNameAt, type VenuePlan } from "./plan.ts";

// ---- the backend's CSV rules (backend/README.md "Menu CSV import"), restated as a checker ----

function splitRecords(text: string, separator: string): string[][] {
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === separator) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f !== "")) records.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f !== "")) records.push(row);
  return records;
}

/** `;` when the header has a `;` and no `,` outside quotes, else `,`. */
function separatorOf(text: string): string {
  const header = text.replace(/^﻿/, "").split(/\r\n|\n|\r/)[0]!;
  let quoted = false;
  let semi = false;
  let comma = false;
  for (const ch of header) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === ";") semi = true;
    else if (!quoted && ch === ",") comma = true;
  }
  return semi && !comma ? ";" : ",";
}

function checkMenuCsv(csv: string): { errors: string[]; rows: Record<string, string>[]; separator: string } {
  const errors: string[] = [];
  const text = csv.replace(/^﻿/, "");
  const separator = separatorOf(text);
  const [head, ...body] = splitRecords(text, separator);
  const columns = (head ?? []).map((c) => c.trim().toLowerCase());
  const allowed = ["category", "name_sq", "name_en", "price", "vat", "available"];
  for (const required of ["category", "name_sq", "price", "vat"]) {
    if (!columns.includes(required)) errors.push(`missing column ${required}`);
  }
  for (const c of columns) if (!allowed.includes(c)) errors.push(`unknown column ${c}`);
  const seen = new Set<string>();
  const rows: Record<string, string>[] = [];
  body.forEach((record, i) => {
    const line = i + 2;
    if (record.length !== columns.length) {
      errors.push(`line ${line}: expected ${columns.length} columns but found ${record.length}`);
      return;
    }
    const row = Object.fromEntries(columns.map((c, j) => [c, record[j]!.trim()])) as Record<string, string>;
    rows.push(row);
    if (row.category!.length < 1 || row.category!.length > 80) errors.push(`line ${line}: category length`);
    if (row.name_sq!.length < 1 || row.name_sq!.length > 80) errors.push(`line ${line}: name_sq length`);
    if ((row.name_en ?? "").length > 80) errors.push(`line ${line}: name_en length`);
    if (!/^\d+([.,]\d{1,4})?$/.test(row.price!) || Number(row.price!.replace(",", ".")) > 10000) {
      errors.push(`line ${line}: price ${row.price}`);
    }
    if (!/^[ACDE]$/i.test(row.vat!)) errors.push(`line ${line}: vat ${row.vat}`);
    if (!/^(|true|false|1|0|po|jo)$/i.test(row.available ?? "")) errors.push(`line ${line}: available`);
    const key = `${row.category!.toLowerCase()}\u0000${row.name_sq!.toLowerCase()}`;
    if (seen.has(key)) errors.push(`line ${line}: duplicate`);
    seen.add(key);
  });
  return { errors, rows, separator };
}

const SEEDS = [1, 2, 3, 42, 99, 12345];

describe("planDemo", () => {
  it("is deterministic for a seed and different for another", () => {
    expect(planDemo({ venues: 3, seed: 42 })).toEqual(planDemo({ venues: 3, seed: 42 }));
    expect(planDemo({ venues: 3, seed: 42 })).not.toEqual(planDemo({ venues: 3, seed: 43 }));
  });

  it("a longer run starts with the same venues, so a re-run skips instead of renaming", () => {
    const two = planDemo({ venues: 2, seed: 7 });
    const four = planDemo({ venues: 4, seed: 7 });
    expect(four.slice(0, 2)).toEqual(two);
  });

  it.each(SEEDS)("seed %i: venue names, staff codes and owner e-mails are unique and well formed", (seed) => {
    const plans = planDemo({ venues: 12, seed });
    for (const field of [(p: VenuePlan) => p.name, (p: VenuePlan) => p.staffCode, (p: VenuePlan) => p.owner.email]) {
      expect(new Set(plans.map(field)).size).toBe(plans.length);
    }
    for (const p of plans) {
      expect(p.staffCode).toMatch(/^[A-Z0-9]{4,12}$/);
      expect(p.owner.email).toMatch(/^[a-z.]+\.[a-z0-9]+@demo\.servision\.test$/);
      expect(p.name.length).toBeLessThanOrEqual(80);
    }
  });

  it.each(SEEDS)("seed %i: tables, staff and sections follow the brief", (seed) => {
    for (const p of planDemo({ venues: 8, seed })) {
      expect(p.tables.length).toBeGreaterThanOrEqual(6);
      expect(p.tables.length).toBeLessThanOrEqual(14);
      expect(new Set(p.tables.map((t) => t.name.toLowerCase())).size).toBe(p.tables.length);
      for (const t of p.tables) {
        expect(["Salla", "Terasa", "Bari"]).toContain(t.area);
        expect(t.seats).toBeGreaterThanOrEqual(2);
        expect(t.seats).toBeLessThanOrEqual(8);
      }
      expect(p.tables.some((t) => t.area === "Salla")).toBe(true);

      const waiters = p.staff.filter((s) => s.role === "waiter");
      expect(waiters.length).toBeGreaterThanOrEqual(3);
      expect(waiters.length).toBeLessThanOrEqual(5);
      expect(p.staff.filter((s) => s.role === "manager")).toHaveLength(1);
      const pins = p.staff.map((s) => s.pin);
      expect(new Set(pins).size).toBe(pins.length);
      for (const pin of pins) expect(pin).toMatch(/^\d{4}$/);
      const names = [p.owner.displayName, ...p.staff.map((s) => s.displayName)];
      expect(new Set(names).size).toBe(names.length);

      // Every table is in exactly one section and every waiter has one.
      const covered = p.sections.flatMap((s) => s.tableNames);
      expect([...covered].sort()).toEqual(p.tables.map((t) => t.name).sort());
      expect(new Set(p.sections.map((s) => s.name)).size).toBe(p.sections.length);
      expect(p.sections.map((s) => s.waiter).sort()).toEqual(waiters.map((w) => w.displayName).sort());
      for (const s of p.sections) expect(s.tableNames.length).toBeGreaterThan(0);
    }
  });

  it.each(SEEDS)("seed %i: menus have 3 to 5 categories of 4 to 8 items, prices in range, a couple sold out", (seed) => {
    const catalogue = new Map(CATALOG.flatMap((c) => c.items.map((i) => [`${c.nameSq}|${i.nameSq}`, i] as const)));
    for (const p of planDemo({ venues: 8, seed })) {
      expect(p.menu.length).toBeGreaterThanOrEqual(3);
      expect(p.menu.length).toBeLessThanOrEqual(5);
      expect(p.menu[0]!.nameSq).toBe("Kafe");
      for (const c of p.menu) {
        expect(c.items.length).toBeGreaterThanOrEqual(4);
        expect(c.items.length).toBeLessThanOrEqual(8);
        for (const i of c.items) {
          const entry = catalogue.get(`${c.nameSq}|${i.nameSq}`)!;
          expect(i.priceE4 % 1000).toBe(0);
          expect(i.priceE4).toBeGreaterThanOrEqual(entry.minCents * 100);
          expect(i.priceE4).toBeLessThanOrEqual(entry.maxCents * 100);
          expect(i.vatLetter).toBe(entry.vat);
          expect(i.nameEn).not.toBe("");
        }
      }
      expect(p.menu.flatMap((c) => c.items).filter((i) => !i.available)).toHaveLength(2);
    }
  });

  it("uses the prices of the brief: makiato 1,00 to 1,50, espresso 0,80 to 1,20, Peja 1,50 to 2,50, qebapa 3,50 to 5,00", () => {
    const find = (nameSq: string) => CATALOG.flatMap((c) => c.items).find((i) => i.nameSq === nameSq)!;
    expect([find("Makiato").minCents, find("Makiato").maxCents]).toEqual([100, 150]);
    expect([find("Espresso").minCents, find("Espresso").maxCents]).toEqual([80, 120]);
    expect([find("Birrë Peja").minCents, find("Birrë Peja").maxCents]).toEqual([150, 250]);
    expect([find("Qebapa (10 copë)").minCents, find("Qebapa (10 copë)").maxCents]).toEqual([350, 500]);
  });

  it("uses only E, except D for a few basic foods", () => {
    const letters = new Set(CATALOG.flatMap((c) => c.items).map((i) => i.vat));
    expect([...letters].sort()).toEqual(["D", "E"]);
    expect(CATALOG.flatMap((c) => c.items).filter((i) => i.vat === "D").map((i) => i.nameSq)).toEqual(["Qumësht i ngrohtë", "Bukë"]);
  });
});

describe("menuCsv", () => {
  it.each(SEEDS)("seed %i: parses under the backend rules, ';' separator, comma decimals, unique names per category", (seed) => {
    for (const p of planDemo({ venues: 8, seed })) {
      const csv = menuCsv(p.menu);
      const { errors, rows, separator } = checkMenuCsv(csv);
      expect(errors).toEqual([]);
      expect(separator).toBe(";");
      expect(csv.split("\n")[0]).toBe("category;name_sq;name_en;price;vat;available");
      expect(rows).toHaveLength(p.menu.reduce((n, c) => n + c.items.length, 0));
      for (const row of rows) expect(row.price).toMatch(/^\d+,\d{2}$/);
      expect(rows.filter((r) => r.available === "jo")).toHaveLength(2);
      for (const category of new Set(rows.map((r) => r.category))) {
        const names = rows.filter((r) => r.category === category).map((r) => r.name_sq!.toLowerCase());
        expect(new Set(names).size).toBe(names.length);
      }
    }
  });

  it("round-trips every price to the e4 value the backend will store", () => {
    const p = planDemo({ venues: 1, seed: 42 })[0]!;
    const { rows } = checkMenuCsv(menuCsv(p.menu));
    const planned = p.menu.flatMap((c) => c.items);
    rows.forEach((row, i) => {
      const [euros, cents] = row.price!.split(",") as [string, string];
      expect(Number(euros) * 10000 + Number(cents) * 100).toBe(planned[i]!.priceE4);
      expect(row.name_sq).toBe(planned[i]!.nameSq);
    });
  });

  it("quotes what needs it and nothing else", () => {
    const csv = menuCsv([
      {
        nameSq: "Kafe",
        nameEn: "Coffee",
        items: [{ nameSq: 'A;B "x"', nameEn: "Ujë 0,5 l", priceE4: 15000, vatLetter: "E", available: true }],
      },
    ]);
    expect(csv).toBe('category;name_sq;name_en;price;vat;available\nKafe;"A;B ""x""";Ujë 0,5 l;1,50;E;\n');
    expect(checkMenuCsv(csv).errors).toEqual([]);
  });

  it("the checker itself notices a comma file with bare decimal commas", () => {
    const bad = "category,name_sq,price,vat\nKafe,Makiato,1,50,E\n";
    expect(checkMenuCsv(bad).errors[0]).toMatch(/expected 4 columns but found 5/);
  });
});

describe("helpers", () => {
  it("formatPriceComma", () => {
    expect(formatPriceComma(8000)).toBe("0,80");
    expect(formatPriceComma(15000)).toBe("1,50");
    expect(formatPriceComma(100000)).toBe("10,00");
    expect(formatPriceComma(40000)).toBe("4,00");
  });

  it("staffCodeFor reads like the venue and never repeats a taken code", () => {
    expect(staffCodeFor("Kafe Prishtina", new Set())).toBe("KAFPRI");
    expect(staffCodeFor("Restorant Te Ura", new Set())).toBe("RESURA");
    expect(staffCodeFor("Kafe Rruga e Vjetër", new Set())).toBe("KAFRRU");
    expect(staffCodeFor("Kafe Prishtina", new Set(["KAFPRI"]))).toBe("KAFPR2");
    expect(staffCodeFor("Kafe Prishtina", new Set(["KAFPRI", "KAFPR2"]))).toBe("KAFPR3");
  });

  it("venueNameAt numbers the names once the pool is used up", () => {
    const names = Array.from({ length: 20 }, (_, i) => venueNameAt(1, i));
    expect(new Set(names).size).toBe(20);
    expect(names[15]).toBe(`${names[0]} 2`);
  });

  it("planSections cuts the floor into consecutive runs, one per waiter", () => {
    const tables = ["S1", "S2", "S3", "T1", "T2"].map((name) => ({ name, area: name.startsWith("S") ? "Salla" : "Terasa", seats: 4 }));
    expect(planSections(tables, ["A", "B"])).toEqual([
      { name: "Salla", waiter: "A", tableNames: ["S1", "S2"] },
      { name: "Salla/Terasa", waiter: "B", tableNames: ["S3", "T1", "T2"] },
    ]);
  });
});
