
/**
 * Costco Pokémon product discovery.
 *
 * Uses Costco's public sitemap to discover product URLs.
 * Does not bypass bot protection or assume stock availability.
 */

const axios = require('axios');
const cheerio = require('cheerio');
const config = require('../config');

const SITEMAP_URL = 'https://www.costco.com/sitemap_lw_index.xml';
const BASE_URL = 'https://www.costco.com';
const DELAY_MS = 2000;

const POKEMON_PATTERN =
  /pokemon|pok[eé]mon|trading.card|booster.pack|elite.trainer/i;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function getPage(url) {
  const response = await axios.get(url, {
    headers: config.requestHeaders,
    timeout: 20000,
    maxRedirects: 5,
  });

  if (typeof response.data !== 'string') {
    throw new Error('Unexpected non-text response.');
  }

  if (/captcha|access denied|kasada|robot check/i.test(response.data)) {
    throw new Error('Costco returned a bot-protection page.');
  }

  return response.data;
}

async function discoverProductUrls() {
  console.log('[Costco] Checking public product sitemap.');

  const xml = await getPage(SITEMAP_URL);
  const $ = cheerio.load(xml, { xmlMode: true });

  const urls = new Set();

  $('loc').each((_, element) => {
    const url = $(element).text().trim();

    if (
      url.startsWith(BASE_URL + '/') &&
      /\.html(?:\?|$)/i.test(url)
    ) {
      urls.add(url);
    }
  });

  console.log(`[Costco] Sitemap returned ${urls.size} product URLs.`);
  return [...urls];
}

function extractProduct(html, url) {
  const $ = cheerio.load(html);
  let product = null;

  $('script[type="application/ld+json"]').each((_, element) => {
    try {
      const data = JSON.parse($(element).html());
      const candidates = Array.isArray(data)
        ? data
        : data['@graph']
          ? data['@graph']
          : [data];

      for (const item of candidates) {
        const type = item['@type'];

        if (
          type === 'Product' ||
          (Array.isArray(type) && type.includes('Product'))
        ) {
          product = item;
          break;
        }
      }
    } catch {
      // Ignore malformed structured data.
    }
  });

  if (!product) return null;

  const offers = Array.isArray(product.offers)
    ? product.offers[0]
    : product.offers;

  const rawPrice = offers?.price ?? offers?.lowPrice;
  const parsedPrice = Number(rawPrice);

  const priceNumeric =
    Number.isFinite(parsedPrice) && parsedPrice > 0
      ? parsedPrice
      : null;

  const image = Array.isArray(product.image)
    ? product.image[0]
    : product.image || null;

  return {
    id: `costco-${product.sku || product.productID || url.split('/').pop()}`,
    retailer: 'costco',
    itemNumber: product.sku || product.productID || null,
    name: product.name || '',
    brand: product.brand?.name || product.brand || null,
    price: priceNumeric !== null
      ? `$${priceNumeric.toFixed(2)}`
      : 'N/A',
    priceNumeric,
    regularPrice: null,
    url,
    inStock: false,
    stockStatus: 'unknown',
    image,
  };
}

async function scrapeCostco() {
  const cfg = config.retailers.costco;

  if (!cfg?.enabled) {
    console.log('[Costco] Disabled.');
    return [];
  }

  const urls = await discoverProductUrls();

  const candidates = urls.filter(url =>
    POKEMON_PATTERN.test(decodeURIComponent(url))
  );

  console.log(
    `[Costco] Found ${candidates.length} Pokémon-related sitemap URLs.`
  );

  if (!candidates.length) {
    throw new Error(
      'No Pokémon-related products found in Costco sitemap.'
    );
  }

  const products = [];

  for (const url of candidates) {
    try {
      const html = await getPage(url);
      const product = extractProduct(html, url);

      if (product && POKEMON_PATTERN.test(product.name)) {
        products.push(product);
        console.log(`[Costco] Found: ${product.name}`);
      }
    } catch (error) {
      console.warn(`[Costco] Could not read product: ${error.message}`);
    }

    await sleep(DELAY_MS);
  }

  if (!products.length) {
    throw new Error(
      'No Pokémon product metadata could be extracted.'
    );
  }

  console.log(`[Costco] Extracted ${products.length} Pokémon product(s).`);

  return products;
}

module.exports = {
  scrapeCostco,
  extractProduct,
  discoverProductUrls,
};
