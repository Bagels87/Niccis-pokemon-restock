
/**
 * notifier.js — unified notification orchestrator.
 *
 * Routes products to configured notification channels.
 *
 * Discord runs when:
 *   'discord' is in NOTIFY_CHANNELS AND at least one Discord webhook is configured.
 *
 * Email runs when:
 *   'email' is in NOTIFY_CHANNELS AND EMAIL_ENABLED=true AND SMTP is configured.
 *
 * Public API:
 *   notify(products)
 *   notifyCritical(queueEvent)
 *   test(channels?)
 */

require('dotenv').config();

const config  = require('./config');
const discord = require('./notifiers/discord');
const email   = require('./notifiers/email');

// ── Channel registry ──────────────────────────────────────────────────────────

// Discord is ready if ANY webhook is configured.
// This supports individual retailer channels without a general webhook.
function hasDiscordWebhook() {
  const d = config.discord;

  return !!(
    d.webhookUrl ||
    d.communityWebhookUrl ||
    d.webhookTarget ||
    d.webhookWalmart ||
    d.webhookBestBuy ||
    d.webhookAmazon ||
    d.webhookGameStop ||
    d.webhookBarnesAndNoble ||
    d.webhookPokemonCenter
  );
}

const CHANNELS = {
  discord: {
    label: 'Discord',
    enabled: hasDiscordWebhook,
    send: (products) => discord.sendDiscordNotification(products),
  },

  email: {
    label: 'Email',
    enabled: () => config.email.enabled && !!config.email.smtp?.auth?.user,
    send: (products) => email.sendEmailNotification(products),
  },
};

// ── Routing ───────────────────────────────────────────────────────────────────

function activeChannels(overrideList) {
  const requested = overrideList ?? config.notify.channels;

  return requested.filter(key => {
    const ch = CHANNELS[key];

    if (!ch) {
      console.warn(`[Notifier] Unknown channel "${key}" — check NOTIFY_CHANNELS`);
      return false;
    }

    if (!ch.enabled()) {
      console.warn(`[Notifier] ${ch.label} is missing credentials or configuration.`);
      return false;
    }

    return true;
  });
}

// ── Main notification function ────────────────────────────────────────────────

async function notify(products, channels) {
  if (!products || !products.length) {
    console.log('[Notifier] No products to notify about.');
    return {};
  }

  const keys = activeChannels(channels);

  if (!keys.length) {
    console.warn('[Notifier] No configured notification channels available.');
    return {};
  }

  const newCount = products.filter(p => p.changeType !== 'restock').length;
  const restockCount = products.filter(p => p.changeType === 'restock').length;

  const parts = [];
  if (newCount) parts.push(`${newCount} new`);
  if (restockCount) parts.push(`${restockCount} restock`);

  console.log(
    `[Notifier] Dispatching ${parts.join(' + ')} product(s) to: ${keys.join(', ')}`
  );

  const results = await Promise.allSettled(
    keys.map(async key => ({
      key,
      result: await CHANNELS[key].send(products),
    }))
  );

  const out = {};

  results.forEach((settled, index) => {
    const key = keys[index];

    if (settled.status === 'fulfilled') {
      out[key] = settled.value.result;
    } else {
      console.error(
        `[Notifier] ${key} threw unexpectedly: ${settled.reason?.message}`
      );

      out[key] = { error: settled.reason?.message };
    }
  });

  return out;
}

// ── Critical alert: Pokémon Center queue events ────────────────────────────────

async function notifyCritical(queueEvent) {
  console.log('[Notifier] CRITICAL: dispatching queue alert to configured channels.');

  const tasks = [];

  if (CHANNELS.discord.enabled()) {
    tasks.push(
      discord.sendQueueAlert(queueEvent)
        .then(r => ({ key: 'discord', result: r }))
        .catch(err => ({
          key: 'discord',
          result: { sent: false, error: err.message },
        }))
    );
  }

  if (CHANNELS.email.enabled()) {
    tasks.push(
      email.sendQueueAlertEmail(queueEvent)
        .then(r => ({ key: 'email', result: r }))
        .catch(err => ({
          key: 'email',
          result: { sent: false, error: err.message },
        }))
    );
  }

  const settled = await Promise.allSettled(tasks);
  const out = {};

  for (const s of settled) {
    if (s.status === 'fulfilled') {
      out[s.value.key] = s.value.result;
    }
  }

  return out;
}

// ── Costco public feed announcements ─────────────────────────────────────

async function notifyCostcoAlerts(products) {
  if (!Array.isArray(products) || products.length === 0) {
    return { sent: 0, failed: 0 };
  }

  console.log(
    `[Notifier] Sending ${products.length} Costco feed announcement(s).`
  );

  // sendDiscordNotification routes retailer: 'costco'
  // directly to DISCORD_WEBHOOK_COSTCO.
  return discord.sendDiscordNotification(products);
}

// ── Test products ─────────────────────────────────────────────────────────────

const TEST_PRODUCTS = [
  {
    id: 'target-999001',
    retailer: 'target',
    name: 'Pokemon TCG: Scarlet & Violet — Twilight Masquerade Elite Trainer Box',
    brand: 'The Pokemon Company',
    price: '$49.99',
    priceNumeric: 49.99,
    regularPrice: null,
    url: 'https://www.target.com/p/-/A-99001',
    inStock: true,
    stockStatus: 'in_stock',
    changeType: 'new',
    releaseDate: null,
    msrp: {
      msrp: 49.99,
      msrpFormatted: '$49.99',
      similarity: 0.92,
      exact: false,
    },
  },
  {
    id: 'walmart-999002',
    retailer: 'walmart',
    name: 'Pokemon TCG: Stellar Crown Booster Pack',
    brand: null,
    price: '$4.49',
    priceNumeric: 4.49,
    regularPrice: '$4.99',
    url: 'https://www.walmart.com/ip/999002',
    inStock: true,
    stockStatus: 'in_stock',
    changeType: 'restock',
    previousStockStatus: 'out_of_stock',
    releaseDate: null,
    msrp: {
      msrp: 4.99,
      msrpFormatted: '$4.99',
      similarity: 0.88,
      exact: false,
    },
  },
  {
    id: 'bestbuy-999003',
    retailer: 'bestbuy',
    name: 'Pokemon TCG: Prismatic Evolutions Super Premium Collection',
    brand: 'The Pokemon Company',
    price: '$119.99',
    priceNumeric: 119.99,
    regularPrice: null,
    url: 'https://www.bestbuy.com/site/-/999003.p',
    inStock: true,
    stockStatus: 'in_stock',
    changeType: 'restock',
    previousStockStatus: 'pre_order',
    releaseDate: '2026-03-28',
    msrp: null,
  },
];

// ── Test helper ───────────────────────────────────────────────────────────────

async function test(channels) {
  const keys = activeChannels(channels);

  if (!keys.length) {
    console.warn('[Notifier] No channels to test. Check NOTIFY_CHANNELS and credentials.');
    return {};
  }

  console.log(`[Notifier] Sending test notification to: ${keys.join(', ')}`);
  console.log('[Notifier] Test payload: 3 mock products (1 new, 2 restocks)');

  return notify(TEST_PRODUCTS, keys);
}

// ── CLI ───────────────────────────────────────────────────────────────────────

if (require.main === module) {
  const args = process.argv.slice(2);
  const doTest = args.includes('--test');

  const chanIdx = args.indexOf('--channel');
  const chanOverride = chanIdx !== -1
    ? [args[chanIdx + 1]].filter(Boolean)
    : undefined;

  if (doTest) {
    test(chanOverride)
      .then(results => {
        console.log('\n[Notifier] Test results:');

        for (const [key, result] of Object.entries(results)) {
          console.log(`  ${CHANNELS[key]?.label ?? key}: ${JSON.stringify(result)}`);
        }
      })
      .catch(err => {
        console.error('[Notifier] Fatal:', err.message);
        process.exit(1);
      });

    return;
  }

  // Default: print configuration summary
  console.log('\nNotifier configuration');
  console.log('─'.repeat(50));
  console.log(`NOTIFY_CHANNELS: ${config.notify.channels.join(', ') || '(none)'}`);
  console.log('');

  for (const [key, ch] of Object.entries(CHANNELS)) {
    const inChannels = config.notify.channels.includes(key);
    const configured = ch.enabled();

    const status = !inChannels
      ? '⚫ excluded from NOTIFY_CHANNELS'
      : !configured
        ? '🔴 missing credentials'
        : '🟢 ready';

    console.log(`  ${ch.label.padEnd(10)} ${status}`);
  }

  console.log('');
  console.log('Run with --test to send a test notification.');
  console.log('Run with --test --channel discord|email to test one channel.');
  console.log('');
}

module.exports = {
  notify,
  notifyCritical,
  notifyCostcoAlerts,
  test,
};
