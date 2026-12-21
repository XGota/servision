import type { VatLetter } from "../../packages/api-client/src/index.ts";

/**
 * Generic names and a menu catalogue for the demo venues. No real business names; prices are plausible Kosovo
 * cafe and restaurant prices in cents (always whole 10-cent steps), gross.
 *
 * VAT letters: A exempt, C 0 %, D 8 %, E 18 %. ATK defines the letters but not
 * which goods get which, so the demo uses E for everything served and D for a few basic foods (bread, milk).
 */

export const VENUE_NAMES = [
  "Kafe Prishtina",
  "Restorant Te Ura",
  "Bar Gjilani",
  "Piceri Prizreni",
  "Kafe Te Liqeni",
  "Restorant Gjakova",
  "Bar Peja",
  "Kafe Dielli",
  "Restorant Te Parku",
  "Bar Ferizaj",
  "Kafe Rruga e Vjetër",
  "Piceri Te Qyteti",
  "Restorant Vera",
  "Bar Lulishtja",
  "Kafe Mali",
] as const;

export const FIRST_NAMES = [
  "Arta", "Blerim", "Drita", "Valon", "Besa", "Arben", "Lirie", "Agim", "Fatmir", "Ermira",
  "Teuta", "Flamur", "Lulzim", "Shpresa", "Vjosa", "Dardan", "Mirlinda", "Gentian", "Nora", "Albin",
  "Rina", "Leotrim", "Era", "Kushtrim", "Diellza", "Besnik", "Ilir", "Majlinda", "Genta", "Granit",
] as const;

export const LAST_NAMES = [
  "Krasniqi", "Berisha", "Gashi", "Morina", "Shala", "Hoxha", "Rama", "Kelmendi", "Bytyqi", "Hasani",
  "Kastrati", "Rexhepi", "Mustafa", "Zeqiri", "Dervishi", "Lleshi", "Bajrami", "Pllana", "Sadiku", "Murati",
] as const;

export const AREAS = ["Salla", "Terasa", "Bari"] as const;

export interface CatalogItem {
  nameSq: string;
  nameEn: string;
  minCents: number;
  maxCents: number;
  vat: VatLetter;
}

export interface CatalogCategory {
  nameSq: string;
  nameEn: string;
  items: readonly CatalogItem[];
}

const item = (nameSq: string, nameEn: string, minCents: number, maxCents: number, vat: VatLetter = "E"): CatalogItem => ({
  nameSq,
  nameEn,
  minCents,
  maxCents,
  vat,
});

/** In menu order. */
export const CATALOG: readonly CatalogCategory[] = [
  {
    nameSq: "Kafe",
    nameEn: "Coffee",
    items: [
      item("Espresso", "Espresso", 80, 120),
      item("Makiato", "Macchiato", 100, 150),
      item("Kapuçino", "Cappuccino", 120, 180),
      item("Kafe me qumësht", "Coffee with milk", 120, 180),
      item("Latte", "Latte", 150, 220),
      item("Kafe turke", "Turkish coffee", 80, 120),
      item("Kafe filtër", "Filter coffee", 100, 150),
      item("Çaj mali", "Mountain tea", 80, 130),
      item("Çokollatë e nxehtë", "Hot chocolate", 150, 250),
      item("Qumësht i ngrohtë", "Warm milk", 100, 150, "D"),
    ],
  },
  {
    nameSq: "Pije freskuese",
    nameEn: "Soft drinks",
    items: [
      item("Ujë 0,5 l", "Water 0.5 l", 50, 100),
      item("Ujë mineral", "Sparkling water", 80, 130),
      item("Kola", "Cola", 120, 200),
      item("Portokall i gazuar", "Orange soda", 120, 200),
      item("Limonadë", "Lemonade", 150, 250),
      item("Çaj i ftohtë", "Iced tea", 130, 200),
      item("Lëng molle", "Apple juice", 100, 180),
      item("Lëng portokalli i shtrydhur", "Fresh orange juice", 200, 350),
      item("Pije energjike", "Energy drink", 200, 300),
      item("Shake me luleshtrydhe", "Strawberry shake", 250, 350),
    ],
  },
  {
    nameSq: "Birra",
    nameEn: "Beer",
    items: [
      item("Birrë Peja", "Peja beer", 150, 250),
      item("Birrë e çelët 0,33 l", "Lager 0.33 l", 150, 250),
      item("Birrë 0,5 l", "Draft beer 0.5 l", 200, 300),
      item("Birrë e zezë", "Dark beer", 200, 300),
      item("Birrë e pafiltruar", "Unfiltered beer", 220, 320),
      item("Birrë pa alkool", "Non-alcoholic beer", 150, 230),
      item("Radler", "Radler", 200, 280),
      item("Birrë e importuar", "Imported beer", 250, 350),
    ],
  },
  {
    nameSq: "Ushqim",
    nameEn: "Food",
    items: [
      item("Qebapa (10 copë)", "Qebapa (10 pieces)", 350, 500),
      item("Pleskavicë", "Pljeskavica", 400, 600),
      item("Pizza Margarita", "Pizza Margherita", 400, 600),
      item("Pizza Kaproçoza", "Pizza Capricciosa", 500, 700),
      item("Sallatë greke", "Greek salad", 350, 500),
      item("Sallatë shope", "Shopska salad", 300, 450),
      item("Byrek me djathë", "Cheese pie", 150, 250),
      item("Flija (porcion)", "Flija (portion)", 500, 800),
      item("Petulla me djathë", "Fried dough with cheese", 250, 400),
      item("Omletë me djathë", "Cheese omelette", 300, 450),
      item("Tavë kosi", "Baked lamb with yoghurt", 600, 850),
      item("Supë pule", "Chicken soup", 250, 400),
      item("Patate të skuqura", "French fries", 200, 300),
      item("Sanduiç me proshutë", "Ham sandwich", 250, 400),
      item("Bukë", "Bread", 40, 100, "D"),
    ],
  },
  {
    nameSq: "Ëmbëlsira",
    nameEn: "Desserts",
    items: [
      item("Bakllava", "Baklava", 150, 250),
      item("Trileçe", "Tres leches", 200, 300),
      item("Tiramisu", "Tiramisu", 250, 350),
      item("Kadaif", "Kadaif", 150, 250),
      item("Sutlijash", "Rice pudding", 150, 230),
      item("Akullore (top)", "Ice cream (scoop)", 100, 180),
      item("Torta e ditës", "Cake of the day", 250, 350),
      item("Palaçinkë me çokollatë", "Chocolate crepe", 250, 400),
      item("Revani", "Revani", 150, 250),
      item("Hurma", "Hurma (syrup cake)", 150, 250),
    ],
  },
];
