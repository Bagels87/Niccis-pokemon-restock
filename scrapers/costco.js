
/**
 * Costco product-page scraper.
 *
 * Reads publicly available Schema.org product metadata.
 * Does not log in, bypass bot protection, or assume stock availability.
 */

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
    id: `costco-${product.sku || product.productID || 'item-' + url.split('/').pop()}`,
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

  const urls = cfg.productUrls || [];

  if (!urls.length) {
    throw new Error(
      'No Costco product URLs configured. Set COSTCO_PRODUCT_URLS.'
    );
  }

  console.log(`[Costco] Testing ${urls.length} product URL(s).`);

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
        throw new Error(
          'Costco returned a bot-protection or access-denied page.'
        );
      }

      const product = extractProduct(response.data, url);

      if (product) {
        products.push(product);
        console.log(
          `[Costco] Found: ${product.name} — ${product.price} — availability unknown`
        );
      } else {
        console.warn(
          `[Costco] No structured product data found: ${url}`
        );
      }
    } catch (error) {
      throw new Error(`Costco request failed: ${error.message}`);
    }

    await sleep(DELAY_MS);
  }

  if (products.length === 0) {
    throw new Error(
      'No Costco products could be extracted. No product data was saved.'
    );
  }

  console.log(`[Costco] ${products.length} product(s) extracted.`);
  return products;
}

module.exports = {
  scrapeCostco,
  extractProduct,
};
