
/**
 * Costco automatic Pokémon TCG product discovery.
 *
 * Uses Costco's publicly listed product sitemap.
 * Does not access product pages, use undocumented APIs,
 * log in, or bypass bot protection.
 *
 * Sitemap discovery does NOT provide live stock or pricing.
 */

const axios = require('axios');
const cheerio = require('cheerio');
const config = require('../config');

const SITEMAP_INDEX =
  'https://www.costco.com/sitemap_lw_index.xml';

const BASE_URL = 'https://www.costco.com';
const DELAY_MS = 1500;

const POKEMON_PATTERN = /pokemon/i;

const TCG_PATTERN =
  /tcg|trading[-\s]card|card[-\s]game|booster|elite[-\s]trainer|trainer[-\s]box|collection|pokemon[-\s]cards/i;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getHeaders() {
  return {
    ...config.requestHeaders,
    Accept: 'application/xml,text/xml;q=0.9,*/*;q=0.8',
  };
}

async function fetchXml(url) {
  const response = await axios.get(url, {
    headers: getHeaders(),
    timeout: 20000,
    maxRedirects: 3,
    responseType: 'text',
  });

  if (
    response.status !== 200 ||
    typeof response.data !== 'string' ||
    !response.data.trim()
  ) {
    throw new Error(`Unexpected sitemap response: HTTP ${response.status}`);
  }

  if (/captcha|access denied|robot check/i.test(response.data)) {
    throw new Error('Costco blocked access to its sitemap.');
  }

  return response.data;
}

function extractLocations(xml) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const locations = [];

  $('loc').each((_, element) => {
    const value = $(element).text().trim();

    if (value) {
      locations.push(value);
    }
  });

  return locations;
}

function getProductDetails(url) {
  let parsed;

  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (
    parsed.hostname !== 'www.costco.com' &&
    parsed.hostname !== 'costco.com'
  ) {
    return null;
  }

  const path = parsed.pathname;
  const segments = path.split('/').filter(Boolean);

  if (!segments.length) return null;

  let slug = '';
  let itemNumber = null;

  // Older Costco product URL format:
  // product-name.product.123456.html
  const oldFormat = path.match(/([^/]+)\.product\.(\d+)\.html$/i);

  if (oldFormat) {
    slug = oldFormat[1];
    itemNumber = oldFormat[2];
  } else {
    // Newer Costco URL format:
    // /p/-/product-name/123456
    const lastSegment = segments[segments.length - 1];

    if (/^\d+$/.test(lastSegment)) {
      itemNumber = lastSegment;
      slug = segments[segments.length - 2] || '';
    }
  }

  if (!slug) return null;

  let name;

  try {
    name = decodeURIComponent(slug);
  } catch {
    name = slug;
  }

  name = name
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (
    !POKEMON_PATTERN.test(name) ||
    !TCG_PATTERN.test(name)
  ) {
    return null;
  }

  return {
    id: `costco-${itemNumber || slug.toLowerCase()}`,
    retailer: 'costco',
    itemNumber,
    name,
    brand: 'Pokemon',
    price: 'N/A',
    priceNumeric: null,
    regularPrice: null,
    url: url,
    inStock: false,
    stockStatus: 'unknown',
    image: null,
    discoverySource: 'costco-product-sitemap',
  };
}

async function scrapeCostco() {
  const cfg = config.retailers.costco;

  if (!cfg?.enabled) {
    console.log('[Costco] Disabled.');
    return [];
  }

  console.log('[Costco] Starting automatic product discovery.');
  console.log('[Costco] Reading Costco product sitemap index.');

  const indexXml = await fetchXml(SITEMAP_INDEX);
  const sitemapUrls = extractLocations(indexXml);

  // Only use product sitemap files, not category or image sitemaps.
  const productSitemaps = sitemapUrls.filter(url =>
    /sitemap_lw_p(?:_|\.xml)/i.test(url)
  );

  if (!productSitemaps.length) {
    throw new Error(
      'No product sitemaps were listed in Costco sitemap index.'
    );
  }

  console.log(
    `[Costco] Found ${productSitemaps.length} product sitemap(s).`
  );

  const productsById = new Map();

  for (let i = 0; i < productSitemaps.length; i++) {
    const sitemapUrl = productSitemaps[i];

    console.log(
      `[Costco] Reading product sitemap ${i + 1}/${productSitemaps.length}.`
    );

    const xml = await fetchXml(sitemapUrl);
    const productUrls = extractLocations(xml);

    for (const url of productUrls) {
      const product = getProductDetails(url);

      if (product) {
        productsById.set(product.id, product);
      }
    }

    if (i < productSitemaps.length - 1) {
      await sleep(DELAY_MS);
    }
  }

  const products = Array.from(productsById.values());

  if (!products.length) {
    throw new Error(
      'No Pokémon TCG products found in Costco product sitemaps. ' +
      'No product data was saved.'
    );
  }

  console.log(
    `[Costco] Discovered ${products.length} Pokémon TCG product(s).`
  );

  for (const product of products) {
    console.log(`[Costco] Found: ${product.name}`);
  }

  console.log(
    '[Costco] Availability and pricing remain unknown from sitemap data.'
  );

  return products;
}

module.exports = {
  scrapeCostco,
  getProductDetails,
  extractLocations,
};
