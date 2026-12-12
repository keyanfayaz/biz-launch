const STOP_SUFFIXES = new Set([
  "llc",
  "inc",
  "co",
  "corp",
  "corporation",
  "company",
  "ltd",
  "pllc",
  "pc",
  "lp",
  "llp",
  "the",
]);

/** Lowercase, strip accents and punctuation, drop legal suffixes and a leading "the". */
export function normalizeName(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const words = base.split(" ").filter(Boolean);
  while (words.length > 1 && STOP_SUFFIXES.has(words[words.length - 1])) words.pop();
  if (words.length > 1 && words[0] === "the") words.shift();
  return words.join(" ");
}

/** "https://www.Example.com/about" → "example.com". Returns null for social/aggregator hosts. */
export function domainOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (!host.includes(".")) return null;
    if (AGGREGATOR_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return null;
    return host;
  } catch {
    return null;
  }
}

const AGGREGATOR_HOSTS = [
  "facebook.com",
  "instagram.com",
  "twitter.com",
  "x.com",
  "linkedin.com",
  "yelp.com",
  "google.com",
  "goo.gl",
  "tripadvisor.com",
  "tiktok.com",
  "linktr.ee",
  "squareup.com",
  "square.site",
  "toasttab.com",
  "doordash.com",
  "ubereats.com",
  "grubhub.com",
  "opentable.com",
  "wixsite.com",
];

/** Normalizes a phone number to E.164, assuming US (+1) for 10-digit numbers. */
export function normalizePhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^0-9+]/g, "");
  const plain = digits.replace(/\+/g, "");
  if (digits.startsWith("+")) return plain.length >= 8 ? `+${plain}` : null;
  if (plain.length === 10) return `+1${plain}`;
  if (plain.length === 11 && plain.startsWith("1")) return `+${plain}`;
  return plain.length >= 8 ? `+${plain}` : null;
}

/** Jaro-Winkler similarity in [0, 1]. */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aMatch = new Array<boolean>(a.length).fill(false);
  const bMatch = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const lo = Math.max(0, i - range);
    const hi = Math.min(i + range + 1, b.length);
    for (let j = lo; j < hi; j++) {
      if (bMatch[j] || a[i] !== b[j]) continue;
      aMatch[i] = bMatch[j] = true;
      matches++;
      break;
    }
  }
  if (!matches) return 0;
  let t = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!aMatch[i]) continue;
    while (!bMatch[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - t / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < 4 && prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/** Drops a branch suffix: "Medici Roasting - South Lamar" → "Medici Roasting". */
export function stripBranch(name: string): string {
  const s = name.replace(/\s*\([^)]*\)\s*$/, "").split(/\s+[-–—|@]\s+/)[0];
  return s.trim() || name;
}

/** Words that say what a business is rather than which one it is. */
const GENERIC = new Set(
  (
    "and the of at on in by for a an co cafe caffe coffee roasting roasters roastery espresso tea bar pub grill kitchen " +
    "restaurant eatery bistro diner pizza pizzeria taqueria bakery shop store market studio salon spa gym fitness " +
    "clinic dental dentistry law firm office group services service center centre house company llc inc " +
    "north south east west downtown austin texas tx atx street st avenue ave road rd boulevard blvd " +
    "solutions associates management consulting realty realtor real estate insurance tax wellness health " +
    "medical medicine care auto automotive repair construction design art arts studios grocery wings " +
    "nursing massage capital city american national first best outdoor living modern home homes garden " +
    "landscape landscaping building builders electric plumbing roofing pet pets dog vet veterinary animal hospital " +
    "family kids yoga pilates barre dance music records books vintage thrift boutique beauty nails nail hair " +
    "barber barbershop brewing brewery winery taproom cantina tacos taco bbq burger burgers sushi ramen thai " +
    "mexican italian chinese indian vegan juice smoothie donut donuts bagel bagels ice cream food foods mart"
  ).split(" "),
);

/** The words in a name that identify the business ("medici" in "Caffe Medici"). */
export function distinctiveTokens(name: string): string[] {
  return normalizeName(stripBranch(name))
    .split(" ")
    .filter((w) => w.length >= 3 && !GENERIC.has(w) && !/^\d+$/.test(w));
}

/** How many distinct business names in an area use each word. */
export function tokenFrequency(names: Iterable<string>): Map<string, number> {
  const df = new Map<string, number>();
  const seen = new Set<string>();
  for (const n of names) {
    const key = normalizeName(stripBranch(n));
    if (seen.has(key)) continue;
    seen.add(key);
    for (const w of new Set(distinctiveTokens(n))) df.set(w, (df.get(w) ?? 0) + 1);
  }
  return df;
}

/**
 * True when both names share a word that almost no other business in the area uses (df ≤ 2), e.g.
 * "medici" in "Caffe Medici" and "Medici Roasting". Common words ("wings", "associates") never count.
 */
export function sharesRareToken(a: string, b: string, df: Map<string, number>): boolean {
  const A = new Set(distinctiveTokens(a).filter((w) => w.length >= 4));
  return distinctiveTokens(b).some((w) => A.has(w) && (df.get(w) ?? 0) <= 2);
}

/** What may follow the brand word in a domain label: carpenter+hotel, vinaigrette+online, medici+roasting. */
const DOMAIN_SUFFIXES = new Set(
  ("hotel coffee cafe bar atx austin tx online web site co inc llc usa shop store roasting roasters restaurant " +
    "kitchen salon studio studios group law dental clinic fitness gym").split(" "),
);

/** The other business's domain is a rare word of `name` (+ a common suffix): "Carpenter Coffee Bar" / carpenterhotel.com. */
export function rareTokenInDomain(name: string, domain: string | null | undefined, df: Map<string, number>): boolean {
  if (!domain) return false;
  const label = domain.split(".")[0].replace(/[^a-z0-9]/g, "");
  return distinctiveTokens(name).some((w) => {
    if (w.length < 5 || (df.get(w) ?? 0) > 2 || !label.startsWith(w)) return false;
    const rest = label.slice(w.length);
    return rest === "" || DOMAIN_SUFFIXES.has(rest);
  });
}

/**
 * Name similarity in [0, 1]. Jaro-Winkler alone over-rates names that merely share a long prefix
 * ("South Congress Hotel" / "South Congress Books"), so names must also share their identifying words.
 */
export function nameSimilarity(a: string, b: string): number {
  const na = normalizeName(stripBranch(a));
  const nb = normalizeName(stripBranch(b));
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const jw = jaroWinkler(na, nb);
  const ta = new Set(distinctiveTokens(a));
  const tb = new Set(distinctiveTokens(b));
  if (!ta.size || !tb.size) return jw * 0.9; // generic names ("Coffee Shop") must be near-identical
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter++;
  if (!inter) return Math.min(jw, 0.5);
  const tokenJaccard = inter / (ta.size + tb.size - inter);
  // "Aba" / "Aba Austin": names grow suffixes, not prefixes ("South Lamar" ≠ "StretchLab South Lamar").
  const contained = `${nb} `.startsWith(`${na} `) || `${na} `.startsWith(`${nb} `);
  return Math.max(0.5 * jw + 0.5 * tokenJaccard, contained ? 0.9 : 0);
}
