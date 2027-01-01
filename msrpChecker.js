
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
 */

require('dotenv').config();

const axios = require('axios');
const fs = require('fs');
const path = require('path');

const DB_FILE = path.resolve('./data/msrp-database.json');

const CSV_URL =
  'https://huggingface.co/datasets/ZardixHQ/sealed-pokemon-tcg-catalog/resolve/main/products.csv';

const DB_MAX_AGE_HOURS = 24;
const MIN_SIMILARITY = 0.65;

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

  if (
    typeof response.data !== 'string' ||
    !response.data.includes('zardix_id')
  ) {
    throw new Error(
      'Downloaded catalog does not look like the expected CSV.'
    );
  }

  return parseCsv(response.data);
}

function buildDatabase(rows) {
  const products = [];

  for (const row of rows) {
    const name = row.name;
    const price = Number(row.msrp);

    if (row.language !== 'English') continue;
    if (row.msrp_currency !== 'USD') continue;
    if (!name || !Number.isFinite(price) || price <= 0) continue;
    if (price > 1000) continue;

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
// IMPROVED PRODUCT MATCHING
// --------------------------------------------------

// Words that don't help identify a specific product.
const NOISE_WORDS = new Set([
  'pokemon',
  'pokémon',
  'tcg',
  'trading',
  'card',
  'cards',
  'game',
  'the',
  'a',
  'an',
  'and',
  'or',
  'of',
  'in',
  'with',
  'for',
  'official',
  'english',
  'new',
  'sealed',
  'product',
]);

// Product-type words are evaluated separately from product names.
const TYPE_WORDS = new Set([
  'elite',
  'trainer',
  'box',
  'etb',
  'booster',
  'bundle',
  'display',
  'pack',
  'premium',
  'collection',
  'tin',
  'collector',
  'blister',
  'starter',
  'deck',
  'theme',
  'battle',
]);

function normalizeProductName(name) {
  if (!name) return '';

  return String(name)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/\betb\b/g, ' elite trainer box ')
    .replace(/\bsv\b/g, ' scarlet violet ')
    .replace(/\s+/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(name) {
  return new Set(
    normalizeProductName(name)
      .split(' ')
      .filter(word =>
        word.length > 1 &&
        !NOISE_WORDS.has(word)
      )
  );
}

function getProductType(name, catalogType = '') {
  const text = `${normalizeProductName(name)} ${normalizeProductName(catalogType)}`;

  if (
    /\belite trainer box\b/.test(text) ||
    /\betb\b/.test(text)
  ) {
    return 'elite-trainer-box';
  }

  if (/\bbooster bundle\b/.test(text)) {
    return 'booster-bundle';
  }

  if (
    /\bbooster display\b/.test(text) ||
    /\bbooster box\b/.test(text)
  ) {
    return 'booster-box';
  }

  if (/\bbooster pack\b/.test(text)) {
    return 'booster-pack';
  }

  if (/\bpremium collection\b/.test(text)) {
    return 'premium-collection';
  }

  if (/\bcollection box\b/.test(text)) {
    return 'collection-box';
  }

  if (/\bcollector tin\b/.test(text) || /\btin\b/.test(text)) {
    return 'tin';
  }

  if (/\bblister pack\b/.test(text) || /\bblister\b/.test(text)) {
    return 'blister';
  }

  if (
    /\bstarter deck\b/.test(text) ||
    /\bbattle deck\b/.test(text) ||
    /\btheme deck\b/.test(text)
  ) {
    return 'deck';
  }

  return null;
}

function getCoreTokens(name) {
  return new Set(
    [...tokenize(name)].filter(word => !TYPE_WORDS.has(word))
  );
}

function diceSimilarity(setA, setB) {
  if (!setA.size && !setB.size) return 0;

  let intersection = 0;

  for (const token of setA) {
    if (setB.has(token)) intersection++;
  }

  return (2 * intersection) / (setA.size + setB.size);
}

function calculateSimilarity(queryName, candidateName, candidateType = '') {
  const queryNorm = normalizeProductName(queryName);
  const candidateNorm = normalizeProductName(candidateName);

  if (!queryNorm || !candidateNorm) return 0;

  if (queryNorm === candidateNorm) return 1;

  const queryType = getProductType(queryName);
  const candidateProductType = getProductType(
    candidateName,
    candidateType
  );

  // Strongly discourage matching different product categories.
  if (
    queryType &&
    candidateProductType &&
    queryType !== candidateProductType
  ) {
    return 0;
  }

  const queryTokens = tokenize(queryName);
  const candidateTokens = tokenize(candidateName);

  const coreQuery = getCoreTokens(queryName);
  const coreCandidate = getCoreTokens(candidateName);

  const fullScore = diceSimilarity(
    queryTokens,
    candidateTokens
  );

  const coreScore = diceSimilarity(
    coreQuery,
    coreCandidate
  );

  // Reward a candidate that contains all the distinctive
  // words from the shorter product name.
  let containment = 0;

  if (coreQuery.size && coreCandidate.size) {
    const smaller =
      coreQuery.size <= coreCandidate.size
        ? coreQuery
        : coreCandidate;

    const larger =
      coreQuery.size <= coreCandidate.size
        ? coreCandidate
        : coreQuery;

    let matches = 0;

    for (const word of smaller) {
      if (larger.has(word)) matches++;
    }

    containment = matches / smaller.size;
  }

  let score =
    (coreScore * 0.55) +
    (fullScore * 0.25) +
    (containment * 0.20);

  // Matching product types increase confidence.
  if (
    queryType &&
    candidateProductType &&
    queryType === candidateProductType
  ) {
    score += 0.08;
  }

  // Distinctive product-name words should overlap.
  if (
    coreQuery.size > 0 &&
    coreCandidate.size > 0 &&
    coreScore < 0.25
  ) {
    return 0;
  }

  return Math.min(1, score);
}

// --------------------------------------------------
// MATCH SEARCH
// --------------------------------------------------

function rankMsrpMatches(productName, products, limit = 5) {
  return products
    .map(product => ({
      product,
      score: calculateSimilarity(
        productName,
        product.name,
        product.productType
      ),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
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

  const matches = rankMsrpMatches(
    productName,
    db.products,
    1
  );

  const best = matches[0];

  if (!best || best.score < threshold) {
    return null;
  }

  return {
    name: best.product.name,
    msrp: best.product.price,
    msrpFormatted: best.product.priceFormatted,
    url: best.product.url || null,
    similarity: Math.round(best.score * 1000) / 1000,
    exact: best.score >= 0.999,
    confidence: best.product.confidence || null,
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
        const db = loadDatabase();
        const result = findMsrp(lookupName);

        if (result) {
          console.log('\nMSRP match found:');
          console.log(`Name: ${result.name}`);
          console.log(`MSRP: ${result.msrpFormatted}`);
          console.log(`Confidence: ${result.confidence}`);
          console.log(`Match: ${(result.similarity * 100).toFixed(1)}%`);
          console.log(`URL: ${result.url || 'N/A'}`);
        } else {
          console.log(`\nNo accepted MSRP match for: ${lookupName}`);
          console.log('\nClosest catalog candidates:');

          const closest = rankMsrpMatches(
            lookupName,
            db.products || [],
            5
          );

          if (!closest.length) {
            console.log('No catalog products available.');
          }

          closest.forEach((item, index) => {
            console.log(
              `${index + 1}. ${(item.score * 100).toFixed(1)}% | ` +
              `${item.product.priceFormatted} | ${item.product.name}`
            );
          });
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
