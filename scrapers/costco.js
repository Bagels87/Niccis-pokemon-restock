
const axios = require('axios');
const cheerio = require('cheerio');
const config = require('../config');

const BASE_URL = 'https://www.costco.com';
const DELAY_MS = 2000;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function extractProduct(html, url) {
  const $ = cheerio.load(html);

  let product = null;

  // Costco product pages may expose Schema.org JSON-LD.
  $('script[type="application/ld+json"]').each((_, element) => {
    try {
      const data = JSON.parse($(element).html());

      const candidates = Array.isArray(data)
        ? data
        : data['@graph']
          ? data['@graph']
          : [data];

      for (const item of candidates) {
        if (item['@type'] === 'Product' ||
            (Array.isArray(item['@type']) && item['@type'].includes('Product'))) {
          product = item;
          break;
        }
      }
    } catch {
      // Ignore malformed JSON-LD.
    }
  });

  if (!product) return null;

  const offers = Array.isArray(product.offers)
    ? product.offers[0]
    : product.offers;

  const priceNumeric = Number(offers?.price);

  return {
    id: `costco-${product.sku || product.productID || url}`,
    retailer: 'costco',
    itemNumber: product.sku || null,
    name: product.name || '',
    brand: product.brand?.name || product.brand || null,
    price: Number.isFinite(priceNumeric) && priceNumeric > 0
      ? `$${priceNumeric.toFixed(2)}`
      : 'N/A',
    priceNumeric: Number.isFinite(priceNumeric) && priceNumeric > 0
      ? priceNumeric
      : null,
    url,
    inStock: false,
    stockStatus: 'unknown',
    image: Array.isArray(product.image)
      ? product.image[0]
      : product.image || null,
  };
}

async function scrapeCostco() {
  const cfg = config.retailers.costco;

  if (!cfg?.enabled) {
    console.log('[Costco] Disabled.');
    return [];
  }

  console.log('[Costco] Product-page test starting.');

  const urls = cfg.productUrls || [];

  if (!urls.length) {
    throw new Error(
      'No Costco product URLs configured. Add COSTCO_PRODUCT_URLS before testing.'
    );
  }

  const products = [];

  for (const url of urls) {
    if (!url.startsWith(BASE_URL + '/')) {
      console.warn(`[Costco] Skipping unrecognized URL: ${url}`);
      continue;
    }

    try {
      const response = await axios.get(url, {
        headers: config.requestHeaders,
        timeout: 20000,
        maxRedirects: 5,
      });

      if (response.status !== 200 || typeof response.data !== 'string') {
        throw new Error(`Unexpected response: HTTP ${response.status}`);
      }

      if (/captcha|access denied|kasada|robot check/i.test(response.data)) {
        throw new Error('Costco returned a bot-protection or access-denied page.');
      }

      const product = extractProduct(response.data, url);

      if (product) {
        products.push(product);
        console.log(`[Costco] Found: ${product.name} — ${product.price}`);
      } else {
        console.warn(`[Costco] No structured product data found: ${url}`);
      }
    } catch (error) {
      throw new Error(`Costco product request failed: ${error.message}`);
    }

    await sleep(DELAY_MS);
  }

  console.log(`[Costco] ${products.length} product(s) found.`);
  return products;
}

module.exports = {
  scrapeCostco,
  extractProduct,
};
