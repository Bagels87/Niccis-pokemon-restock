
/**
 * Discord webhook notifier.
 *
 * Features:
 * - Individual Discord channels for each retailer.
 * - Optional copy of all retailer alerts to a general community channel.
 * - Reddit/community alerts routed separately.
 * - Product embeds grouped by retailer, up to 10 per message.
 * - Rate-limit handling and retries.
 * - MSRP comparisons and restock indicators.
 * - Pokemon Center queue alerts.
 */

const axios = require('axios');
const config = require('../config');

// ── Constants ────────────────────────────────────────────────────────────────

const MAX_RETRIES = 3;
const EMBEDS_PER_MSG = 10;

const RETAILER_COLORS = {
  target: 0xcc0000,
  walmart: 0x0071ce,
  bestbuy: 0xffe000,
  amazon: 0xff9900,
  gamestop: 0xe31837,
  barnesandnoble: 0x1d6b3d,
  pokemoncenter: 0xff0000,
  reddit: 0xff4500,
  community: 0x9b59b6,
};

const RETAILER_ICONS = {
  target: 'https://corporate.target.com/images/logo/Target_Bullseye_Logo.png',
  walmart: 'https://i5.walmartimages.com/dfw/4ff9c6c9-d8b6/k2-_7a3.image.75x75.jpg',
  bestbuy: 'https://pisces.bbystatic.com/image2/BestBuy_US/images/logos/BestBuy_Logo_2020.png',
  amazon: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Amazon_logo.svg/320px-Amazon_logo.svg.png',
  gamestop: 'https://www.gamestop.com/on/demandware.static/Sites-gamestop-us-Site/-/default/dwbf2ed3c5/images/gamestop-logo.png',
  barnesandnoble: 'https://www.barnesandnoble.com/favicon.ico',
  pokemoncenter: 'https://www.pokemoncenter.com/favicon.ico',
  reddit: 'https://www.redditstatic.com/desktop2x/img/favicon/favicon-96x96.png',
};

const RESTOCK_COLOR = 0x57f287;

const STOCK_LABEL = {
  in_stock: '✅ In Stock',
  out_of_stock: '❌ Out of Stock',
  pre_order: '🔜 Pre-Order',
};

// ── HTTP ─────────────────────────────────────────────────────────────────────

async function postWebhook(url, payload, attempt = 1) {
  if (!url) return false;

  try {
    await axios.post(url, payload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 15000,
    });

    return true;

  } catch (err) {
    const status = err.response?.status;

    if (status === 429) {
      const retryAfter = parseFloat(err.response.headers['retry-after'] ?? '2');
      const delayMs = Math.ceil(retryAfter * 1000) + 200;

      console.warn(
        `[Discord] Rate limited — waiting ${(delayMs / 1000).toFixed(1)}s (attempt ${attempt}/${MAX_RETRIES})`
      );

      if (attempt < MAX_RETRIES) {
        await sleep(delayMs);
        return postWebhook(url, payload, attempt + 1);
      }

      console.error('[Discord] Rate limit retries exhausted');
      return false;
    }

    if (status === 400) {
      console.error(
        `[Discord] 400 Bad Request: ${JSON.stringify(err.response?.data)}`
      );
      return false;
    }

    const retryable =
      !status ||
      status >= 500 ||
      err.code === 'ECONNRESET' ||
      err.code === 'ETIMEDOUT';

    if (retryable && attempt < MAX_RETRIES) {
      const delay = attempt * 2000;

      console.warn(
        `[Discord] Attempt ${attempt} failed (${err.message}) — retrying in ${delay / 1000}s`
      );

      await sleep(delay);
      return postWebhook(url, payload, attempt + 1);
    }

    console.error(`[Discord] Failed to send: ${err.message}`);
    return false;
  }
}

// ── Webhook routing ──────────────────────────────────────────────────────────

function getRetailerWebhook(retailer) {
  const webhooks = {
    target: config.discord.webhookTarget,
    walmart: config.discord.webhookWalmart,
    bestbuy: config.discord.webhookBestBuy,
    amazon: config.discord.webhookAmazon,
    gamestop: config.discord.webhookGameStop,
    barnesandnoble: config.discord.webhookBarnesAndNoble,
    pokemoncenter: config.discord.webhookPokemonCenter,
  };

  return (
    webhooks[retailer] ||
    config.discord.webhookUrl ||
    config.discord.communityWebhookUrl ||
    ''
  );
}

// ── Embed builders ───────────────────────────────────────────────────────────

function buildMsrpField(product) {
  if (!product.msrp) {
    return {
      name: 'MSRP',
      value: 'No match on Pokemon Center',
      inline: false,
    };
  }

  const { msrp, msrpFormatted } = product.msrp;
  const retailerNum = product.priceNumeric;

  let label = `MSRP: ${msrpFormatted}`;

  if (retailerNum != null && msrp > 0) {
    const diff = retailerNum - msrp;
    const pct = Math.round((diff / msrp) * 100);
    const sign = pct > 0 ? '+' : '';
    const color = pct > 0 ? '🔴' : pct < 0 ? '🟢' : '⚪';

    label += ` ${color} (${sign}${pct}%)`;
  }

  return { name: 'MSRP', value: label, inline: false };
}

function buildEmbed(product, retailer) {
  const isCommunity = product.changeType === 'community_alert';
  const isRestock = product.changeType === 'restock';

  const color = isRestock
    ? RESTOCK_COLOR
    : isCommunity
      ? (RETAILER_COLORS[retailer] ?? 0x9b59b6)
      : (RETAILER_COLORS[retailer] ?? 0x7289da);

  if (isCommunity) {
    const fields = [];

    if (product.retailers?.length) {
      fields.push({
        name: 'Retailer(s)',
        value: product.retailers.join(', '),
        inline: true,
      });
    } else if (product.retailerHint) {
      fields.push({
        name: 'Retailer',
        value: product.retailerHint,
        inline: true,
      });
    }

    if (product.price && product.price !== 'N/A') {
      fields.push({ name: 'Price', value: product.price, inline: true });
    }

    if (product.subreddit) {
      fields.push({
        name: 'Source',
        value: `r/${product.subreddit}`,
        inline: true,
      });
    }

    if (product.redditUrl && product.url !== product.redditUrl) {
      fields.push({
        name: 'Reddit Post',
        value: product.redditUrl,
        inline: false,
      });
    }

    return {
      title: truncate(`👥 ${product.name}`, 256),
      url: product.url ?? undefined,
      color,
      fields,
      thumbnail: RETAILER_ICONS[retailer]
        ? { url: RETAILER_ICONS[retailer] }
        : undefined,
      timestamp: new Date().toISOString(),
      footer: { text: 'Pokemon TCG Monitor · Community Alert' },
    };
  }

  const retailerName = config.retailers[retailer]?.name ?? retailer;

  const fields = [
    { name: 'Price', value: product.price ?? 'N/A', inline: true },
    {
      name: 'Status',
      value: STOCK_LABEL[product.stockStatus] ?? '✅ In Stock',
      inline: true,
    },
    { name: 'Retailer', value: retailerName, inline: true },
    buildMsrpField(product),
  ];

  if (isRestock && product.previousStockStatus) {
    fields.push({
      name: 'Was',
      value: STOCK_LABEL[product.previousStockStatus] ?? product.previousStockStatus,
      inline: true,
    });
  }

  if (product.releaseDate) {
    fields.push({
      name: 'Release Date',
      value: product.releaseDate,
      inline: true,
    });
  }

  const title = isRestock
    ? `🔄 RESTOCK: ${product.name}`
    : `🆕 ${product.name}`;

  return {
    title: truncate(title, 256),
    url: product.url ?? undefined,
    color,
    fields,
    thumbnail: RETAILER_ICONS[retailer]
      ? { url: RETAILER_ICONS[retailer] }
      : undefined,
    timestamp: new Date().toISOString(),
    footer: { text: 'Pokemon TCG Monitor' },
  };
}

// ── Main export ──────────────────────────────────────────────────────────────

async function sendDiscordNotification(products) {
  if (!products.length) return { sent: 0, failed: 0 };

  const communityWebhookUrl = config.discord.communityWebhookUrl;
  const COMMUNITY_RETAILERS = new Set(['reddit', 'community']);

  const retailerProducts = products.filter(
    p => !COMMUNITY_RETAILERS.has(p.retailer)
  );

  const communityProducts = products.filter(
    p => COMMUNITY_RETAILERS.has(p.retailer)
  );

  let sent = 0;
  let failed = 0;

  // Route Reddit/community alerts.
  if (communityProducts.length) {
    const target = communityWebhookUrl || config.discord.webhookUrl;

    if (target) {
      const result = await sendToWebhook(
        communityProducts,
        target,
        { isCommunity: true }
      );

      sent += result.sent;
      failed += result.failed;
    } else {
      console.warn('[Discord] No webhook configured for community alerts.');
      failed += communityProducts.length;
    }
  }

  // Group retailer products.
  const byRetailer = new Map();

  for (const product of retailerProducts) {
    const retailer = String(product.retailer || 'unknown').toLowerCase();

    if (!byRetailer.has(retailer)) {
      byRetailer.set(retailer, []);
    }

    byRetailer.get(retailer).push(product);
  }

  // Send each retailer group to its own webhook.
  for (const [retailer, group] of byRetailer) {
    const retailerWebhook = getRetailerWebhook(retailer);

    if (!retailerWebhook) {
      console.warn(`[Discord] No webhook configured for ${retailer}.`);
      failed += group.length;
      continue;
    }

    const result = await sendToWebhook(
      group,
      retailerWebhook,
      { isCommunity: false }
    );

    sent += result.sent;
    failed += result.failed;

    // Copy retailer alerts to the general channel.
    if (
      communityWebhookUrl &&
      communityWebhookUrl !== retailerWebhook
    ) {
      const copyResult = await sendToWebhook(
        group,
        communityWebhookUrl,
        { isCommunity: false }
      );

      if (copyResult.failed) {
        console.warn(
          `[Discord] ${copyResult.failed} general-channel copies failed for ${retailer}.`
        );
      }
    }
  }

  return { sent, failed };
}

// ── Send grouped products to a webhook ────────────────────────────────────────

async function sendToWebhook(products, webhookUrl, { isCommunity }) {
  const byRetailer = new Map();

  for (const product of products) {
    const retailer = product.retailer ?? 'unknown';

    if (!byRetailer.has(retailer)) {
      byRetailer.set(retailer, []);
    }

    byRetailer.get(retailer).push(product);
  }

  let sent = 0;
  let failed = 0;

  for (const [retailer, group] of byRetailer) {
    const retailerName = isCommunity
      ? (retailer === 'reddit' ? 'Reddit' : 'Community')
      : (config.retailers[retailer]?.name ?? retailer);

    const newCount = group.filter(p => p.changeType !== 'restock').length;
    const restockCount = group.filter(p => p.changeType === 'restock').length;

    const parts = [];

    if (newCount) parts.push(`🆕 **${newCount}** new`);
    if (restockCount) parts.push(`🔄 **${restockCount}** restocked`);

    const headline = isCommunity
      ? `👥 **${group.length}** community restock signal${group.length === 1 ? '' : 's'} from **${retailerName}**`
      : `🃏 ${parts.join(' + ')} Pokemon TCG product${group.length === 1 ? '' : 's'} at **${retailerName}**!`;

    const batches = chunk(group, EMBEDS_PER_MSG);

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      const embeds = batch.map(p => buildEmbed(p, retailer));

      const mention = config.discord.mention
        ? `${config.discord.mention} `
        : '';

      const payload = {
        username: 'Pokemon TCG Monitor',
        content: i === 0
          ? `${mention}${headline}`
          : `_(continued — page ${i + 1}/${batches.length})_`,
        embeds,
      };

      const ok = await postWebhook(webhookUrl, payload);

      if (ok) {
        console.log(
          `[Discord] Sent ${batch.length} embed(s) for ${retailerName} → ${isCommunity ? 'community channel' : 'webhook'} (batch ${i + 1}/${batches.length})`
        );

        sent += batch.length;
      } else {
        failed += batch.length;
      }

      if (i < batches.length - 1) {
        await sleep(1500);
      }
    }
  }

  return { sent, failed };
}

// ── Queue alert ───────────────────────────────────────────────────────────────

async function sendQueueAlert(queueEvent) {
  const webhookUrl =
    config.discord.webhookPokemonCenter ||
    config.discord.webhookUrl ||
    config.discord.communityWebhookUrl;

  if (!webhookUrl) {
    console.warn('[Discord] No webhook configured for Pokemon Center queue alerts.');
    return { sent: false, error: null };
  }

  const {
    queueUrl,
    position,
    waitTime,
    products: watchedProducts,
    detectedAt,
    detectionMethod,
  } = queueEvent;

  const fields = [];

  if (position != null) {
    fields.push({
      name: 'Queue Position',
      value: String(position),
      inline: true,
    });
  }

  if (waitTime) {
    fields.push({
      name: 'Est. Wait',
      value: waitTime,
      inline: true,
    });
  }

  fields.push({
    name: 'Detected via',
    value: detectionMethod ?? 'unknown',
    inline: true,
  });

  if (watchedProducts?.length) {
    fields.push({
      name: 'Likely Products',
      value: watchedProducts.slice(0, 5).join('\n'),
      inline: false,
    });
  }

  fields.push({
    name: 'Queue Link',
    value: queueUrl ? `[Join Queue](${queueUrl})` : 'Check pokemoncenter.com',
    inline: false,
  });

  const embed = {
    title: '🚨 POKEMON CENTER QUEUE IS LIVE',
    description: 'A restock queue has been detected. Act fast — these sell out in minutes.',
    color: 0xff0000,
    fields,
    timestamp: detectedAt ?? new Date().toISOString(),
    footer: { text: 'Pokemon TCG Monitor · Queue Alert' },
  };

  const mentionEveryone =
    config.retailers?.pokemoncenter?.mentionEveryone ?? false;

  const userMention = config.discord.mention
    ? `${config.discord.mention} `
    : '';

  const payload = {
    username: 'Pokemon TCG Monitor',
    content: mentionEveryone
      ? `${userMention}@here 🚨 **POKEMON CENTER QUEUE IS LIVE!**`
      : `${userMention}🚨 **POKEMON CENTER QUEUE IS LIVE!**`,
    embeds: [embed],
  };

  const ok = await postWebhook(webhookUrl, payload);

  // Also copy queue alerts to the general channel.
  if (
    ok &&
    config.discord.communityWebhookUrl &&
    config.discord.communityWebhookUrl !== webhookUrl
  ) {
    await postWebhook(config.discord.communityWebhookUrl, payload);
  }

  if (ok) {
    console.log('[Discord] Queue alert sent.');
    return { sent: true, error: null };
  }

  return { sent: false, error: 'postWebhook returned false' };
}

// ── Utilities ────────────────────────────────────────────────────────────────

function chunk(arr, size) {
  const out = [];

  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }

  return out;
}

function truncate(str, max) {
  str = String(str ?? '');
  return str.length > max ? str.slice(0, max - 1) + '…' : str;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = {
  sendDiscordNotification,
  sendQueueAlert,
  buildEmbed,
  buildMsrpField,
};
