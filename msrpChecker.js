
/**
 * msrpChecker.js
 *
 * Downloads the Zardix sealed Pokémon TCG catalog and builds
 * a local MSRP database.
 *
 * Source:
 * https://huggingface.co/datasets/ZardixHQ/sealed-pokemon-tcg-catalog
 *
 * License: CC BY 4.0
 * Attribution: Zardix (zardix.com)
 *
 * Public API:
 *   updateMsrpDatabase(force?)
 *   findMsrp(productName)
 *   loadDatabase()
 */

require('dotenv').config();

const axios = require('axios');
const fs = require('fs');
const path = require('path');

const DB_FILE = path.resolve('./data/msrp-database.json');

const CSV_URL =
  'https://huggingface.co/datasets/ZardixHQ/sealed-pokemon-tcg-catalog/resolve/main/products.csv';

const DB_MAX_AGE_HOURS = 24;
const MIN_SIMILARITY = 0.30;

// Product-type synonym groups used by fuzzy matching.
const PRODUCT_TYPE_GROUPS = [
  ['elite trainer box', 'etb'],
  ['booster pack', 'booster bundle', 'booster display', 'booster box'],
  ['tin', 'collector tin'],
  ['collection box', 'collection', 'box'],
  ['blister', 'blister pack'],
  ['bundle'],
  ['premium collection'],
  ['starter deck', 'battle deck', 'theme deck'],
];

// --------------------------------------------------
// CSV PARSER
// --------------------------------------------------

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let insideQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];

    if (insideQuotes) {
      if (char === '"' && next === '"') {
        field += '"';
        i++;
      } else if (char === '"') {
        insideQuotes = false;
      } else {
        field += char;
      }
    } else {
      if (char === '"') {
        insideQuotes = true;
      } else if (char === ',') {
        row.push(field);
        field = '';
      } else if (char === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (char !== '\r') {
        field += char;
      }
    }
  }

  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }

  if (!rows.length) return [];

  const headers = rows.shift().map(h => h.trim());

  return rows
    .filter(r => r.some(v => v.trim() !== ''))
    .map(r => {
      const obj = {};
      headers.forEach((header, i) => {
        obj[header] = (r[i] || '').trim();
      });
      return obj;
    });
}

// --------------------------------------------------
// DOWNLOAD AND BUILD DATABASE
// --------------------------------------------------

async function downloadCatalog() {
  console.log('[MSRP] Downloading Zardix Pokémon TCG catalog...');

  const response = await axios.get(CSV_URL, {
    timeout: 60000,
    responseType: 'text',
    headers: {
      Accept: 'text/csv,text/plain,*/*',
      'User-Agent': 'PokemonTCGRestockMonitor/1.0',
    },
  });

  if (typeof response.data !== 'string' ||
      !response.data.includes('zardix_id')) {
    throw new Error('Downloaded catalog does not look like the expected CSV.');
  }

  return parseCsv(response.data);
}

function buildDatabase(rows) {
  const products = [];

  for (const row of rows) {
    const name = row.name;
    const price = Number(row.msrp);

    // English products with a verified USD MSRP only.
    if (row.language !== 'English') continue;
    if (row.msrp_currency !== 'USD') continue;
    if (!name || !Number.isFinite(price) || price <= 0) continue;

    // Exclude implausible values and prevent malformed catalog data.
    if (price > 1000) continue;

    // Require a confidence classification.
    if (!['high', 'medium'].includes(row.spec_confidence)) continue;

    products.push({
      name,
      price,
      priceFormatted: formatPrice(price),
      url: row.url || null,
      set: row.set || null,
      productType: row.product_type || null,
      releaseDate: row.release_date || null,
      confidence: row.spec_confidence,
      source: 'Zardix (zardix.com)',
    });
  }

  return products;
}

function loadDatabase() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    return {
      products: [],
      lastUpdated: null,
      count: 0,
    };
  }
}

function saveDatabase(db) {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

  fs.writeFileSync(
    DB_FILE,
    JSON.stringify(db, null, 2)
  );
}

function isDatabaseStale(db) {
  if (!db.lastUpdated) return true;

  const age = Date.now() - new Date(db.lastUpdated).getTime();

  return age > DB_MAX_AGE_HOURS * 60 * 60 * 1000;
}

async function updateMsrpDatabase(force = false) {
  const existing = loadDatabase();

  if (
    !force &&
    !isDatabaseStale(existing) &&
    existing.products?.length > 0
  ) {
    console.log(
      `[MSRP] Database is fresh (${existing.count} products).`
    );

    return existing;
  }

  try {
    const rows = await downloadCatalog();
    const products = buildDatabase(rows);

    if (!products.length) {
      throw new Error('No usable English USD MSRP products found.');
    }

    const db = {
      products,
      lastUpdated: new Date().toISOString(),
      count: products.length,
      source: 'Zardix Sealed Pokémon TCG Catalog',
      sourceUrl: 'https://zardix.com',
      license: 'CC BY 4.0',
      attribution: 'Zardix (zardix.com)',
    };

    saveDatabase(db);

    console.log(`[MSRP] Database saved: ${products.length} products.`);
    console.log(`[MSRP] Source catalog rows: ${rows.length}`);

    return db;
  } catch (err) {
    console.error(`[MSRP] Refresh failed: ${err.message}`);

    if (existing.products?.length > 0) {
      console.warn('[MSRP] Keeping existing database.');
      return existing;
    }

    throw err;
  }
}

// --------------------------------------------------
// FUZZY MATCHING
// --------------------------------------------------

const NOISE_RE =
  /\b(pokemon|pokémon|tcg|trading card game|the|a|an|and|or|of|in|with|for|official|game|card|cards)\b/gi;

function normalizeProductName(name) {
  return name
    .toLowerCase()
    .replace(/['']/g, "'")
    .replace(/[^a-z0-9\s&'-]/g, ' ')
    .replace(NOISE_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(name) {
  return new Set(
    normalizeProductName(name)
      .split(' ')
      .filter(s => s.length > 1)
  );
}

function jaccardSimilarity(setA, setB) {
  if (!setA.size && !setB.size) return 1;

  let intersection = 0;

  for (const token of setA) {
    if (setB.has(token)) intersection++;
  }

  return intersection /
    (setA.size + setB.size - intersection);
}

function productTypeBonus(queryNorm, candidateNorm) {
  for (const group of PRODUCT_TYPE_GROUPS) {
    const qMatch = group.some(kw => queryNorm.includes(kw));
    const cMatch = group.some(kw => candidateNorm.includes(kw));

    if (qMatch && cMatch) return 0.2;
    if (qMatch !== cMatch) return -0.1;
  }

  return 0;
}

function calculateSimilarity(queryName, candidateName) {
  const qNorm = normalizeProductName(queryName);
  const cNorm = normalizeProductName(candidateName);

  if (qNorm === cNorm) return 1;

  const containment =
    qNorm.includes(cNorm) || cNorm.includes(qNorm)
      ? 0.15
      : 0;

  const jaccard = jaccardSimilarity(
    tokenize(queryName),
    tokenize(candidateName)
  );

  const bonus = productTypeBonus(qNorm, cNorm);

  return Math.max(
    0,
    Math.min(1, jaccard + bonus + containment)
  );
}

function findMsrp(productName, threshold = MIN_SIMILARITY) {
  if (!productName || typeof productName !== 'string') {
    return null;
  }

  const db = loadDatabase();

  if (!db.products?.length) {
    console.warn('[MSRP] Database is empty.');
    return null;
  }

  let bestScore = -Infinity;
  let bestProduct = null;

  for (const product of db.products) {
    const score = calculateSimilarity(
      productName,
      product.name
    );

    if (score > bestScore) {
      bestScore = score;
      bestProduct = product;
    }
  }

  if (bestScore < threshold || !bestProduct) {
    return null;
  }

  return {
    name: bestProduct.name,
    msrp: bestProduct.price,
    msrpFormatted: bestProduct.priceFormatted,
    url: bestProduct.url || null,
    similarity: Math.round(bestScore * 1000) / 1000,
    exact: bestScore === 1,
    confidence: bestProduct.confidence || null,
  };
}

// --------------------------------------------------
// UTILITIES
// --------------------------------------------------

function formatPrice(num) {
  return `$${Number(num).toFixed(2)}`;
}

// --------------------------------------------------
// COMMAND LINE
// --------------------------------------------------

if (require.main === module) {
  const args = process.argv.slice(2);
  const force = args.includes('--force');

  const lookupIdx = args.indexOf('--lookup');
  const lookupName =
    lookupIdx !== -1 ? args[lookupIdx + 1] : null;

  (async () => {
    try {
      if (lookupName) {
        const result = findMsrp(lookupName);

        if (result) {
          console.log('\nMSRP match found:');
          console.log(`Name: ${result.name}`);
          console.log(`MSRP: ${result.msrpFormatted}`);
          console.log(`Confidence: ${result.confidence}`);
          console.log(`Match: ${(result.similarity * 100).toFixed(1)}%`);
          console.log(`URL: ${result.url || 'N/A'}`);
        } else {
          console.log(`No MSRP match found for: ${lookupName}`);
        }

        return;
      }

      const db = await updateMsrpDatabase(force);

      console.log('\nMSRP DATABASE SUMMARY');
      console.log('---------------------');
      console.log(`Products: ${db.count}`);
      console.log(`Updated: ${db.lastUpdated}`);
      console.log(`Source: ${db.source}`);
      console.log(`File: ${DB_FILE}`);

      console.log('\nSample products:');

      db.products.slice(0, 10).forEach(p => {
        console.log(`  ${p.priceFormatted}  ${p.name}`);
      });

    } catch (err) {
      console.error('[MSRP] Fatal:', err.message);
      process.exit(1);
    }
  })();
}

module.exports = {
  findMsrp,
  updateMsrpDatabase,
  loadDatabase,
  normalizeProductName,
  calculateSimilarity,
};
