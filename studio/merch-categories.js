"use strict";

// Merchandise niches for research-to-merchandise workflows (16 groups).
// Generic themes only: no brands, teams, characters or celebrities.

const MERCH_CATEGORIES = {
  "Family & Relationships": ["Mom", "Grandma", "Dad", "Grandpa", "Sisters", "Aunts", "Newlyweds", "Couples", "Best friends", "New parents", "Mother-daughter", "Family reunion"],
  "Hobbies & Interests": ["Gardening", "Reading & book club", "Baking", "Coffee lovers", "Tea lovers", "Knitting & crafting", "Photography", "Puzzles & games", "Wine tasting", "Plant parents", "Journaling"],
  "Careers & Professions": ["Teachers", "Nurses", "Doctors", "Veterinarians", "Real estate agents", "Hairstylists", "Lawyers", "Accountants", "Engineers", "Firefighters", "Small business owners", "Social workers"],
  "Sports & Fitness": ["Tennis", "Pickleball", "Golf", "Running", "Yoga", "Pilates", "Swimming", "Cycling", "Hiking", "Soccer moms", "Cheer & dance"],
  "Arts & Entertainment": ["Music lovers", "Theater", "Dance", "Painting & art", "Film buffs", "Poetry", "Vinyl collectors", "Concert season"],
  "Outdoor & Adventure": ["Camping", "Lake life", "Beach life", "Mountains", "Fishing", "Sailing", "National parks", "Road trips", "Gardening outdoors"],
  "Automotive & Motorsports": ["Classic cars", "Road trip crew", "Trucks", "Motorcycles", "Racing fans", "Car show weekends"],
  "Pets & Animals": ["Dog moms", "Cat moms", "Horse lovers", "Rescue pets", "Bird watchers", "Farm animals", "Golden retrievers", "Doodles"],
  "Food & Drink": ["Brunch club", "Margaritas & tacos", "Pizza night", "Farmers market", "Charcuterie", "Cocktail hour", "Sweet treats", "Southern cooking"],
  "Humor & Personality": ["Introverts", "Sarcasm", "Overthinkers", "Night owls", "Morning people", "Main character energy", "Self-care", "Positive affirmations"],
  "Retro & Nostalgia": ["70s groovy", "80s neon", "90s throwback", "Vintage diner", "Retro summer camp", "Old-school varsity", "Y2K"],
  "Lifestyle & Culture": ["Preppy & coastal", "Old money", "Cottagecore", "Minimalist", "Boho", "Western & cowgirl", "Country club", "City girl", "Soft girl pastel"],
  "Milestones & Celebrations": ["Birthdays", "Weddings & bridal party", "Bachelorette", "Baby shower", "Graduation", "Retirement", "Anniversaries", "New home", "Engagements"],
  "Holidays & Seasons": ["Christmas", "Halloween", "Thanksgiving", "Valentine's Day", "Mother's Day", "Father's Day", "Fourth of July", "Easter", "St. Patrick's Day", "Back to school", "Summer", "Fall", "Winter", "Spring"],
  "Hometowns & Local Pride": ["Hometown pride", "State pride", "Lake towns", "Beach towns", "Small-town main street", "City skylines", "Area codes", "College towns (generic)"],
  "Personalized & Signature": ["Monograms", "Name designs", "Initials & crests", "Established dates", "Family names", "Custom coordinates", "Signature collections", "Pet names"]
};

function allSubcategories() {
  return Object.entries(MERCH_CATEGORIES).flatMap(([group, subs]) => subs.map((sub) => ({ group, name: sub })));
}

module.exports = { MERCH_CATEGORIES, allSubcategories };
