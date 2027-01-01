
/**
 * costcoAlerts.js
 *
 * Reads public Pokémon alert posts from PokeTCGAlerts on Teapaw.
 * Extracts Costco queue announcements and product links.
 *
 * IMPORTANT:
 * - Never requests Costco product pages.
 * - Never checks Costco stock or queue status.
 * - Only returns new, recent announcements with Costco links.
 * - Does not mark announcements as seen until Discord delivery succeeds.
 */

const axios = require('axios');
const cheerio = require('cheerio');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const FEED_URL = 'https://teapaw.org/PokeTCGAlerts?filter=posts';
const STATE_FILE = path.resolve('./data/costco-alerts.json');

const MAX_AGE_HOURS = 72;
const MAX_SEEN_IDS = 5000;

function loadState() {
  try {
    const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));

    return {
      seenIds: Array.isArray(state.seenIds) ? state.seenIds : [],
    };
  } catch {
    return { seenIds: [] };
  }
}

function markSeen(ids) {
  const state = loadState();
  const combined = new Set(state.seenIds);

  for (const id of ids) {
    combined.add(String(id));
  }

  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });

  fs.writeFileSync(
    STATE_FILE,
    JSON.stringify({
      seenIds: [...combined].slice(-MAX_SEEN_IDS),
      lastUpdated: new Date().toISOString(),
    }, null, 2)
  );
}

function normalizeCostcoUrl(rawUrl) {
  if (!rawUrl) return null;

  let cleaned = String(rawUrl)
    .trim()
    .replace(/[),.;!]+$/g, '')
    .replace(/…+$/g, '');

  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = `https://${cleaned.replace(/^\/\//, '')}`;
  }

  try {
    const parsed = new URL(cleaned);

    if (
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'http:'
    ) {
      return null;
    }

    if (
      parsed.hostname !== 'costco.com' &&
      !parsed.hostname.endsWith('.costco.com')
    ) {
      return null;
    }

    return parsed.href;
  } catch {
    return null;
  }
}

function extractUrls($, node, text) {
  const found = new Set();

  $(node).find('a[href]').each((_, anchor) => {
    const url = normalizeCostcoUrl($(anchor).attr('href'));

    if (url) found.add(url);
  });

  const matches = text.match(
    /(?:https?:\/\/)?(?:www\.)?costco\.com\/[^\s<>"']+/gi
  ) || [];

  for (const match of matches) {
    const url = normalizeCostcoUrl(match);
    if (url) found.add(url);
  }

  return [...found];
}

function extractPublishedAt($, node) {
  const time = $(node).find('time').first();

  const candidates = [
    time.attr('datetime'),
    time.attr('title'),
    time.text(),
    $(node).attr('data-time'),
    $(node).attr('data-timestamp'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    const relative = String(candidate).match(
      /^(\d+)\s*(m|min|h|hr|d|day)s?$/i
    );

    if (relative) {
      const amount = Number(relative[1]);
      const unit = relative[2].toLowerCase();

      const multiplier =
        unit.startsWith('m') ? 60 * 1000 :
        unit.startsWith('h') ? 60 * 60 * 1000 :
        24 * 60 * 60 * 1000;

      return new Date(Date.now() - amount * multiplier);
    }

    const parsed = new Date(candidate);

    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }

  return null;
}

function extractPostId($, node, text, urls) {
  const attributes = [
    'data-post-id',
    'data-tweet-id',
    'data-id',
  ];

  for (const attribute of attributes) {
    const value = $(node).attr(attribute);
    if (value) return String(value);
  }

  let foundId = null;

  $(node).find('a[href]').each((_, anchor) => {
    const href = $(anchor).attr('href') || '';
    const match = href.match(/(?:status|post|tweet)\/(\d+)/i);

    if (match) foundId = match[1];
  });

  if (foundId) return foundId;

  return crypto
    .createHash('sha256')
    .update(`${text}|${urls.join('|')}`)
    .digest('hex');
}

function extractProductName(text) {
  const match = text.match(
    /Product\s*:\s*(.+?)(?=\s+(?:Link|Price|Expected price|Item\s*(?:#|number))\s*[:\-]|$)/i
  );

  if (match) {
    return match[1].trim().replace(/[.!]+$/, '');
  }

  return 'Pokémon TCG Costco product';
}

function extractPrice(text) {
  const match = text.match(
    /(?:Expected\s+)?Price\s*:\s*\$?\s*([\d,]+(?:\.\d{2})?)/i
  );

  if (!match) return null;

  const amount = Number(match[1].replace(/,/g, ''));

  return Number.isFinite(amount)
    ? `$${amount.toFixed(2)}`
    : null;
}

function isRecent(date) {
  if (!date) return false;

  const age = Date.now() - date.getTime();

  return (
    age >= -5 * 60 * 1000 &&
    age <= MAX_AGE_HOURS * 60 * 60 * 1000
  );
}

function isCostcoQueueAnnouncement(text) {
  const hasCostco = /costco/i.test(text);

  const hasPokemon = /pokemon|pokémon|tcg|elite trainer|booster bundle|ultra.?premium|upc/i.test(text);

  const hasQueueLanguage =
    /queue|waiting room/i.test(text);

  return hasCostco && hasPokemon && hasQueueLanguage;
}

function collectPostNodes($) {
  let nodes = $(
    'article, [role="article"], [data-testid="tweet"]'
  ).toArray();

  if (nodes.length) return nodes;

  // Fallback: find Costco links and walk up to their post container.
  const candidates = [];

  $('a[href]').each((_, anchor) => {
    const href = $(anchor).attr('href') || '';

    if (!/costco\.com/i.test(href)) return;

    let current = anchor;

    for (let i = 0; i < 10 && current.parent; i++) {
      current = current.parent;

      const text = $(current).text()
        .replace(/\s+/g, ' ')
        .trim();

      if (
        text.length >= 80 &&
        text.length <= 6000 &&
        /costco/i.test(text) &&
        /pokemon|pokémon|tcg|elite trainer|booster bundle|ultra.?premium|upc/i.test(text)
      ) {
        candidates.push(current);
        break;
      }
    }
  });

  return [...new Set(candidates)];
}

function parsePosts(html) {
  const $ = cheerio.load(html);
  const nodes = collectPostNodes($);

  if (!nodes.length) {
    throw new Error(
      'Could not identify post containers on the public feed. Feed layout may have changed.'
    );
  }

  const results = [];

  for (const node of nodes) {
    const text = $(node).text()
      .replace(/\s+/g, ' ')
      .trim();

    if (!isCostcoQueueAnnouncement(text)) continue;

    const urls = extractUrls($, node, text);

    if (!urls.length) continue;

    const publishedAt = extractPublishedAt($, node);

    if (!isRecent(publishedAt)) continue;

    const id = extractPostId($, node, text, urls);
    const itemMatch = text.match(/Item\s*(?:#|number)\s*:?\s*(\d+)/i);

    results.push({
      id,
      retailer: 'costco',
      name: extractProductName(text),
      title: extractProductName(text),
      price: extractPrice(text),
      url: urls[0],
      itemNumber: itemMatch ? itemMatch[1] : null,
      description: `PokeTCGAlerts announcement:\n${text}`.slice(0, 4000),
      source: 'PokeTCGAlerts',
      publishedAt: publishedAt.toISOString(),
      changeType: 'new',
    });
  }

  return results;
}

async function fetchNewAlerts() {
  console.log('[Costco Feed] Checking public PokeTCGAlerts feed.');

  const response = await axios.get(FEED_URL, {
    timeout: 20000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; PokemonTCGRestockMonitor/1.0)',
      Accept: 'text/html,application/xhtml+xml',
    },
  });

  if (typeof response.data !== 'string') {
    throw new Error('Feed did not return HTML.');
  }

  const posts = parsePosts(response.data);
  const state = loadState();

  const newAlerts = posts.filter(
    post => !state.seenIds.includes(String(post.id))
  );

  console.log(
    `[Costco Feed] Found ${posts.length} recent Costco queue announcement(s); ${newAlerts.length} new.`
  );

  return newAlerts;
}

module.exports = {
  fetchNewAlerts,
  markSeen,
};
