/**
 * Canonical categories are Overture's `basic_category` values. OSM tags are mapped onto them, and each
 * category maps to an approximate NAICS code (used for industry peers and revenue norms).
 */

/** Category roots that are not businesses. */
const EXCLUDED_ROOTS = new Set(["community_and_government", "cultural_and_historic", "geographic_entities"]);

/** Individual categories that are not businesses (or not useful as local competitors). */
const EXCLUDED_CATEGORIES = new Set([
  "college_university",
  "elementary_school",
  "middle_school",
  "high_school",
  "library",
  "campus_building",
  "place_of_learning",
  "educational_facility",
  "education_office",
  "research_institute",
  "park",
  "sport_field",
  "recreational_trail_or_path",
  "playground",
  "dog_park",
  "skate_park",
  "sport_court",
  "parking",
  "parking_garage",
  "parking_lot",
  "public_transit_facility_or_service",
  "train_station",
  "airport",
  "air_transport_facility_or_service",
  "ev_charging_station",
  "atm",
  "apartment",
  "condominium",
  "sculpture_statue",
  "street_art",
  "public_plaza",
  "public_fountain",
]);

export function isBusinessCategory(category: string | null | undefined, root?: string | null): boolean {
  if (!category) return false;
  if (root && EXCLUDED_ROOTS.has(root)) return false;
  return !EXCLUDED_CATEGORIES.has(category);
}

/** Approximate 2022 NAICS codes for common categories. */
const NAICS: Record<string, string> = {
  restaurant: "722511",
  casual_eatery: "722513",
  fast_food_restaurant: "722513",
  food_truck_stand: "722330",
  coffee_shop: "722515",
  cafe: "722515",
  smoothie_juice_bar: "722515",
  non_alcoholic_beverage_venue: "722515",
  bar: "722410",
  lounge: "722410",
  alcoholic_beverage_venue: "722410",
  brewery: "312120",
  winery: "312130",
  distillery: "312140",
  bakery: "311811",
  food_and_beverage_store: "445298",
  convenience_store: "445131",
  grocery_store: "445110",
  farmers_market: "445230",
  fashion_and_apparel_store: "458110",
  second_hand_store: "459510",
  hardware_home_and_garden_store: "444140",
  electronics_store: "449210",
  books_music_and_video_store: "459210",
  flowers_and_gifts_store: "459420",
  sporting_goods_store: "459110",
  specialty_store: "459999",
  pharmacy_and_drug_store: "456110",
  vehicle_parts_store: "441330",
  arts_crafts_and_hobby_store: "459120",
  personal_care_and_beauty_store: "456120",
  animal_and_pet_store: "459910",
  musical_instrument_and_pro_audio_store: "459140",
  toys_and_games_store: "459120",
  office_supply_store: "459410",
  discount_store: "455219",
  department_store: "455110",
  auto_dealer: "441110",
  vehicle_dealer: "441110",
  personal_or_beauty_service: "812112",
  wellness_service: "812199",
  animal_or_pet_service: "812910",
  laundry_service: "812320",
  gym: "713940",
  fitness_studio: "713940",
  sport_or_fitness_facility: "713940",
  sport_or_recreation_club: "713940",
  hotel: "721110",
  lodging: "721110",
  bed_and_breakfast: "721191",
  real_estate_service: "531210",
  financial_service: "523940",
  bank_or_credit_union: "522110",
  professional_service: "541990",
  attorney_or_law_firm: "541110",
  legal_service: "541199",
  design_service: "541430",
  media_service: "541810",
  technical_service: "541512",
  b2b_science_and_technology_service: "541715",
  printing_service: "323111",
  event_or_party_service: "561920",
  home_service: "238990",
  building_or_construction_service: "236118",
  rental_service: "532289",
  storage_facility: "531130",
  shipping_or_delivery_service: "492110",
  security_service: "561612",
  travel_service: "561510",
  automotive_service: "811111",
  vehicle_service: "811111",
  gas_station: "457110",
  health_care: "621999",
  behavioral_or_mental_health_clinic: "621330",
  specialized_health_care: "621399",
  complementary_and_alternative_medicine: "621399",
  dental_clinic: "621210",
  primary_care_or_general_clinic: "621111",
  physical_medicine_and_rehabilitation: "621340",
  vision_or_eye_care_clinic: "621320",
  pediatric_clinic: "621111",
  diagnostics_imaging_or_lab_service: "621512",
  art_gallery: "459920",
  music_venue: "711310",
  event_venue: "711310",
  performing_arts_venue: "711310",
  movie_theater: "512131",
  comedy_club: "711110",
  dance_club: "722410",
  specialty_school: "611699",
  tutoring_service: "611691",
  educational_service: "611710",
  preschool: "624410",
  manufacturer: "339999",
  supplier_or_distributor: "423990",
  marketing_agency: "541810",
  advertising_agency: "541810",
  internet_marketing_service: "541810",
  b2b_advertising_and_marketing_service: "541810",
  b2b_marketing_consultant: "541613",
  public_relations: "541820",
  stationery_store: "459410",
};

const ROOT_NAICS: Record<string, string> = {
  food_and_drink: "722511",
  shopping: "459999",
  health_care: "621999",
  lifestyle_services: "812990",
  services_and_business: "541990",
  sports_and_recreation: "713940",
  lodging: "721110",
  arts_and_entertainment: "711310",
  travel_and_transportation: "488999",
  education: "611699",
};

export function naicsFor(
  category: string | null | undefined,
  root?: string | null,
  /** The category's path from the map data, e.g. food_and_drink > casual_eatery > bakery. */
  hierarchy?: readonly string[] | null,
): string | null {
  // A more specific category further down the same path wins: a bakery filed under casual_eatery is a bakery.
  const at = category && hierarchy ? hierarchy.indexOf(category) : -1;
  if (hierarchy && at >= 0) {
    for (let i = hierarchy.length - 1; i > at; i--) if (NAICS[hierarchy[i]]) return NAICS[hierarchy[i]];
  }
  if (category && NAICS[category]) return NAICS[category];
  if (root && ROOT_NAICS[root]) return ROOT_NAICS[root];
  return null;
}

/** OSM tag → canonical category. Checked in order; the first match wins. */
const OSM_RULES: Array<[string, string, string]> = [
  ["amenity", "cafe", "coffee_shop"],
  ["amenity", "restaurant", "restaurant"],
  ["amenity", "fast_food", "fast_food_restaurant"],
  ["amenity", "food_court", "food_court"],
  ["amenity", "bar", "bar"],
  ["amenity", "pub", "bar"],
  ["amenity", "biergarten", "bar"],
  ["amenity", "ice_cream", "casual_eatery"],
  ["amenity", "nightclub", "dance_club"],
  ["amenity", "cinema", "movie_theater"],
  ["amenity", "theatre", "performing_arts_venue"],
  ["amenity", "dentist", "dental_clinic"],
  ["amenity", "doctors", "primary_care_or_general_clinic"],
  ["amenity", "clinic", "health_care"],
  ["amenity", "pharmacy", "pharmacy_and_drug_store"],
  ["amenity", "veterinary", "animal_or_pet_service"],
  ["amenity", "bank", "bank_or_credit_union"],
  ["amenity", "fuel", "gas_station"],
  ["amenity", "car_wash", "automotive_service"],
  ["amenity", "car_rental", "rental_service"],
  ["amenity", "childcare", "preschool"],
  ["amenity", "kindergarten", "preschool"],
  ["amenity", "language_school", "specialty_school"],
  ["amenity", "music_school", "specialty_school"],
  ["amenity", "driving_school", "specialty_school"],
  ["leisure", "fitness_centre", "gym"],
  ["leisure", "sports_centre", "sport_or_fitness_facility"],
  ["leisure", "dance", "fitness_studio"],
  ["tourism", "hotel", "hotel"],
  ["tourism", "motel", "hotel"],
  ["tourism", "guest_house", "bed_and_breakfast"],
  ["tourism", "hostel", "lodging"],
  ["tourism", "gallery", "art_gallery"],
  ["shop", "bakery", "bakery"],
  ["shop", "coffee", "food_and_beverage_store"],
  ["shop", "tea", "food_and_beverage_store"],
  ["shop", "alcohol", "food_and_beverage_store"],
  ["shop", "wine", "food_and_beverage_store"],
  ["shop", "deli", "food_and_beverage_store"],
  ["shop", "butcher", "food_and_beverage_store"],
  ["shop", "confectionery", "food_and_beverage_store"],
  ["shop", "supermarket", "grocery_store"],
  ["shop", "greengrocer", "grocery_store"],
  ["shop", "convenience", "convenience_store"],
  ["shop", "clothes", "fashion_and_apparel_store"],
  ["shop", "shoes", "fashion_and_apparel_store"],
  ["shop", "boutique", "fashion_and_apparel_store"],
  ["shop", "jewelry", "fashion_and_apparel_store"],
  ["shop", "second_hand", "second_hand_store"],
  ["shop", "charity", "second_hand_store"],
  ["shop", "hardware", "hardware_home_and_garden_store"],
  ["shop", "doityourself", "hardware_home_and_garden_store"],
  ["shop", "garden_centre", "hardware_home_and_garden_store"],
  ["shop", "furniture", "hardware_home_and_garden_store"],
  ["shop", "electronics", "electronics_store"],
  ["shop", "mobile_phone", "electronics_store"],
  ["shop", "computer", "electronics_store"],
  ["shop", "books", "books_music_and_video_store"],
  ["shop", "music", "books_music_and_video_store"],
  ["shop", "florist", "flowers_and_gifts_store"],
  ["shop", "gift", "flowers_and_gifts_store"],
  ["shop", "sports", "sporting_goods_store"],
  ["shop", "bicycle", "sporting_goods_store"],
  ["shop", "outdoor", "sporting_goods_store"],
  ["shop", "car", "auto_dealer"],
  ["shop", "car_repair", "automotive_service"],
  ["shop", "car_parts", "vehicle_parts_store"],
  ["shop", "tyres", "automotive_service"],
  ["shop", "art", "art_gallery"],
  ["shop", "craft", "arts_crafts_and_hobby_store"],
  ["shop", "cosmetics", "personal_care_and_beauty_store"],
  ["shop", "pet", "animal_and_pet_store"],
  ["shop", "pet_grooming", "animal_or_pet_service"],
  ["shop", "musical_instrument", "musical_instrument_and_pro_audio_store"],
  ["shop", "toys", "toys_and_games_store"],
  ["shop", "stationery", "office_supply_store"],
  ["shop", "department_store", "department_store"],
  ["shop", "variety_store", "discount_store"],
  ["shop", "hairdresser", "personal_or_beauty_service"],
  ["shop", "beauty", "personal_or_beauty_service"],
  ["shop", "massage", "wellness_service"],
  ["shop", "tattoo", "personal_or_beauty_service"],
  ["shop", "laundry", "laundry_service"],
  ["shop", "dry_cleaning", "laundry_service"],
  ["shop", "optician", "vision_or_eye_care_clinic"],
  ["shop", "travel_agency", "travel_service"],
  ["shop", "copyshop", "printing_service"],
  ["shop", "*", "specialty_store"],
  ["office", "lawyer", "attorney_or_law_firm"],
  ["office", "estate_agent", "real_estate_service"],
  ["office", "accountant", "financial_service"],
  ["office", "financial", "financial_service"],
  ["office", "financial_advisor", "financial_service"],
  ["office", "insurance", "financial_service"],
  ["office", "architect", "design_service"],
  ["office", "it", "technical_service"],
  ["office", "advertising_agency", "media_service"],
  ["office", "travel_agent", "travel_service"],
  ["office", "consulting", "professional_service"],
  ["office", "company", "corporate_or_business_office"],
  ["office", "*", "professional_service"],
  ["craft", "brewery", "brewery"],
  ["craft", "winery", "winery"],
  ["craft", "distillery", "distillery"],
  ["craft", "electrician", "home_service"],
  ["craft", "plumber", "home_service"],
  ["craft", "hvac", "home_service"],
  ["craft", "carpenter", "building_or_construction_service"],
  ["craft", "roofer", "building_or_construction_service"],
  ["craft", "painter", "home_service"],
  ["craft", "photographer", "media_service"],
  ["craft", "*", "home_service"],
  ["healthcare", "dentist", "dental_clinic"],
  ["healthcare", "physiotherapist", "physical_medicine_and_rehabilitation"],
  ["healthcare", "psychotherapist", "behavioral_or_mental_health_clinic"],
  ["healthcare", "alternative", "complementary_and_alternative_medicine"],
  ["healthcare", "*", "health_care"],
];

export function osmCategory(tags: Record<string, string>): string | null {
  for (const [key, value, category] of OSM_RULES) {
    const v = tags[key];
    if (!v) continue;
    if (value === "*" || v === value) return category;
  }
  return null;
}

/** OSM tags that become light-tier attribute/channel tags. */
export function osmAttributes(tags: Record<string, string>): Array<{ facet: "attribute" | "channel"; slug: string }> {
  const out: Array<{ facet: "attribute" | "channel"; slug: string }> = [];
  const yes = (k: string) => tags[k] === "yes" || tags[k] === "only";
  if (yes("outdoor_seating")) out.push({ facet: "attribute", slug: "outdoor_seating" });
  if (yes("wheelchair")) out.push({ facet: "attribute", slug: "wheelchair_accessible" });
  if (yes("internet_access") || tags.internet_access === "wlan") out.push({ facet: "attribute", slug: "wifi" });
  if (yes("diet:vegan")) out.push({ facet: "attribute", slug: "vegan_options" });
  if (yes("diet:vegetarian")) out.push({ facet: "attribute", slug: "vegetarian_options" });
  if (yes("dog")) out.push({ facet: "attribute", slug: "dog_friendly" });
  if (yes("delivery")) out.push({ facet: "channel", slug: "delivery" });
  if (yes("takeaway")) out.push({ facet: "channel", slug: "takeout" });
  if (yes("drive_through")) out.push({ facet: "channel", slug: "drive_through" });
  for (const c of (tags.cuisine ?? "").split(";").map((s) => s.trim()).filter(Boolean)) {
    out.push({ facet: "attribute", slug: `cuisine_${c.toLowerCase().replace(/[^a-z0-9]+/g, "_")}` });
  }
  return out;
}

export function humanize(slug: string): string {
  const s = slug.replace(/^cuisine_/, "").replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Well-known chains, for when sources don't carry a brand. Lowercased, normalized names. */
export const KNOWN_CHAINS = new Set([
  "starbucks",
  "mcdonalds",
  "subway",
  "dunkin",
  "chipotle",
  "taco bell",
  "chick fil a",
  "wendys",
  "burger king",
  "whataburger",
  "panera bread",
  "dominos",
  "pizza hut",
  "papa johns",
  "walgreens",
  "cvs pharmacy",
  "cvs",
  "7 eleven",
  "target",
  "walmart",
  "whole foods market",
  "trader joes",
  "h e b",
  "heb",
  "kroger",
  "costco",
  "home depot",
  "the home depot",
  "lowes",
  "best buy",
  "planet fitness",
  "orangetheory fitness",
  "anytime fitness",
  "great clips",
  "supercuts",
  "jiffy lube",
  "chase bank",
  "bank of america",
  "wells fargo",
  "verizon",
  "t mobile",
  "at t",
  "ups store",
  "the ups store",
  "fedex office",
  "jersey mikes subs",
  "jimmy johns",
  "sonic drive in",
  "shell",
  "exxon",
  "chevron",
  "valero",
]);
