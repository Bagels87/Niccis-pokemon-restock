
/**
 * Costco public queue watcher.
 *
 * Checks publicly accessible Costco product pages for
 * visible waiting-room indicators.
 *
 * Does not bypass CAPTCHA, queue tokens, or access controls.
 */

const axios = require('axios');
const cheerio = require('cheerio');
const config = require('../config');

const DELAY_MS = 2000;
const TIMEOUT_MS = 15000;

const QUEUE_PATTERNS = [
  {
    status: 'pre_queue',
    pattern: /you're early|you are early|waiting room/i,
  },
  {
    status: 'in_queue',
    pattern: /you are now in line|you are in line|estimated wait time/i,
  },
  {
    status: 'queue_ended',
    pattern: /event has ended|queue has ended|waiting room has ended/i,
  },
];

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function detectQueueStatus(html) {
  const $ = cheerio.load(html);
  const text = $('body').text().replace(/\s+/g, ' ').trim();

  for (const item of QUEUE_PATTERNS) {
    if (item.pattern.test(text)) {
      return item.status;
    }
  }

  return 'no_queue_detected';
}

async function checkProductUrl(url) {
  if (!url.startsWith('https://www.costco.com/')) {
    return {
      url,
      status: 'invalid_url',
    };
  }

  try {
    const response = await axios.get(url, {
      headers: config.requestHeaders,
      timeout: TIMEOUT_MS,
      maxRedirects: 5,
      validateStatus: status => status >= 200 && status < 400,
    });

    const html = typeof response.data === 'string'
      ? response.data
      : '';

    if (
      /captcha|access denied|kasada|robot check/i.test(html)
    ) {
      return {
        url,
        status: 'blocked',
      };
    }

    return {
      url,
      status: detectQueueStatus(html),
    };
  } catch (error) {
    console.warn(
      `[Costco Queue] Could not check ${url}: ${error.message}`
    );

    return {
      url,
      status: 'check_failed',
    };
  }
}

async function checkCostcoQueue(productUrls = []) {
  console.log('[Costco Queue] Starting public queue checks.');

  if (!productUrls.length) {
    console.log(
      '[Costco Queue] No product URLs available to check.'
    );

    return [];
  }

  const results = [];

  for (const url of productUrls) {
    const result = await checkProductUrl(url);
    results.push(result);

    console.log(
      `[Costco Queue] ${result.status}: ${url}`
    );

    await sleep(DELAY_MS);
  }

  console.log(
    `[Costco Queue] Finished checking ${results.length} URL(s).`
  );

  return results;
}

module.exports = {
  checkCostcoQueue,
  checkProductUrl,
  detectQueueStatus,
};
