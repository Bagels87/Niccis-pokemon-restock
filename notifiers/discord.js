
const axios = require('axios');
const config = require('../config');

const MAX_RETRIES = 3;
const EMBEDS_PER_MSG = 10;

const COLORS = {
  target: 0xCC0000,
  walmart: 0x0071CE,
  bestbuy: 0x0046BE,
  amazon: 0xFF9900,
  gamestop: 0xE31837,
  barnesandnoble: 0x5B4636,
  pokemoncenter: 0xE3350D,
  reddit: 0xFF4500,
  community: 0x5865F2,
};

const ICONS = {
  target: '🎯',
  walmart: '🛒',
  bestbuy: '🔵',
  amazon: '📦',
  gamestop: '🎮',
  barnesandnoble: '📚',
  pokemoncenter: '⚡',
  reddit: '💬',
  community: '📢',
};

const RETAILER_NAMES = {
  target: 'Target',
  walmart: 'Walmart',
  bestbuy: 'Best Buy',
  amazon: 'Amazon',
  gamestop: 'GameStop',
  barnesandnoble: 'Barnes & Noble',
  pokemoncenter: 'Pokémon Center',
  reddit: 'Reddit',
};

function normalizeProductUrl(url, retailer) {
  if (!url || typeof url !== 'string') return undefined;

  const domains = {
    target: 'https://www.target.com',
    walmart: 'https://www.walmart.com',
    bestbuy: 'https://www.bestbuy.com',
    amazon: 'https://www.amazon.com',
    gamestop: 'https://www.gamestop.com',
    barnesandnoble: 'https://www.barnesandnoble.com',
    pokemoncenter: 'https://www.pokemoncenter.com',
  };

  try {
    const parsed = new URL(url, domains[retailer]);

    if (!['https:', 'http:'].includes(parsed.protocol)) {
      return undefined;
    }

    return parsed.href;
  } catch {
    return undefined;
  }
}

function safeString(value, fallback = 'N/A') {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }

  return String(value);
}

// Prevent prices such as "$37.99" from displaying as "$$37.99".
function formatPrice(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const cleaned = String(value).trim().replace(/^\$\s*/, '');

  return cleaned ? `$${cleaned}` : null;
}

function getNumericPrice(value) {
  const number = Number(String(value ?? '').replace(/[$,]/g, ''));

  return Number.isFinite(number) ? number : null;
}


function getMsrpComparison(product) {
  if (!product || !product.msrp) {
    return null;
  }

  const price = getNumericPrice(product.price);

  // MSRP is an object returned by findMsrp().
  const msrpValue =
    typeof product.msrp === 'object'
      ? product.msrp.msrp
      : product.msrp;

  const msrp = getNumericPrice(msrpValue);

  if (msrp === null || msrp <= 0 || price === null) {
    return null;
  }

  const difference = Math.abs(price - msrp);
  const percent = (difference / msrp) * 100;

  if (difference < 0.005) {
    return {
      text: '🟡 At MSRP',
      msrp,
      difference: 0,
    };
  }

  if (price > msrp) {
    return {
      text: `🔴 $${difference.toFixed(2)} over MSRP (+${percent.toFixed(0)}%)`,
      msrp,
      difference,
    };
  }

  return {
    text: `🟢 $${difference.toFixed(2)} under MSRP (-${percent.toFixed(0)}%)`,
    msrp,
    difference,
  };
}

  return {
    text: `🟢 $${difference.toFixed(2)} under MSRP`,
    msrp,
    difference,
  };
}


function buildMsrpField(product) {
  if (!product || product.msrp === undefined || product.msrp === null) {
    return {
      name: 'MSRP',
      value: '❔ Unknown — no catalog match',
      inline: true,
    };
  }

  // Support both the new MSRP object and older numeric MSRP values.
  const msrpValue =
    typeof product.msrp === 'object'
      ? product.msrp.msrp
      : product.msrp;

  const msrp = Number(String(msrpValue ?? '').replace(/[$,]/g, ''));

  if (!Number.isFinite(msrp) || msrp <= 0) {
    return {
      name: 'MSRP',
      value: '❔ Unknown — invalid MSRP data',
      inline: true,
    };
  }

  const price = Number(
    String(product.price ?? '').replace(/[$,]/g, '')
  );

  let comparison = '';

  if (!Number.isFinite(price)) {
    comparison = '\nPrice unavailable for comparison';
  } else if (Math.abs(price - msrp) < 0.005) {
    comparison = '\n🟡 At MSRP';
  } else if (price > msrp) {
    const difference = price - msrp;
    const percent = (difference / msrp) * 100;
    comparison = `\n🔴 $${difference.toFixed(2)} over MSRP (+${percent.toFixed(0)}%)`;
  } else {
    const difference = msrp - price;
    const percent = (difference / msrp) * 100;
    comparison = `\n🟢 $${difference.toFixed(2)} under MSRP (-${percent.toFixed(0)}%)`;
  }

  return {
    name: 'MSRP',
    value: `$${msrp.toFixed(2)}${comparison}`,
    inline: true,
  };
}


function buildEmbed(product, retailer) {
  const isCommunity = retailer === 'reddit';
  const retailerName = RETAILER_NAMES[retailer] || retailer || 'Pokémon TCG';
  const icon = ICONS[retailer] || '🃏';

  const fields = [];
  const formattedPrice = formatPrice(product.price);

  if (formattedPrice) {
    const comparison = getMsrpComparison(product);

    fields.push({
      name: 'Price',
      value: comparison
        ? `${formattedPrice}\n${comparison.text}`
        : formattedPrice,
      inline: true,
    });
  }

  const msrpField = buildMsrpField(product);

  if (msrpField) {
    fields.push(msrpField);
  }

  if (product.releaseDate) {
    fields.push({
      name: 'Release Date',
      value: safeString(product.releaseDate),
      inline: true,
    });
  }

  if (product.condition) {
    fields.push({
      name: 'Condition',
      value: safeString(product.condition),
      inline: true,
    });
  }

  const embed = {
    title: safeString(
      product.title || product.name,
      'Pokémon TCG Product'
    ).slice(0, 256),

    description: safeString(
      product.description,
      isCommunity ? 'Community alert' : 'New Pokémon TCG listing detected.'
    ).slice(0, 4096),

    color: COLORS[retailer] || COLORS.community,

    url: normalizeProductUrl(product.url, retailer),

    fields: fields.slice(0, 25),

    timestamp: new Date().toISOString(),

    footer: {
      text: isCommunity
        ? 'Pokémon TCG Community Alert'
        : `${icon} ${retailerName} Restock Monitor`,
    },
  };

  // Small product thumbnail (not a large embed image).
  if (product.image || product.thumbnail) {
    const imageUrl = product.image || product.thumbnail;

    try {
      const parsedImageUrl = new URL(imageUrl);

      if (['https:', 'http:'].includes(parsedImageUrl.protocol)) {
        embed.thumbnail = { url: parsedImageUrl.href };
      }
    } catch {
      // Ignore invalid image URLs.
    }
  }

  return embed;
}


function getRetailerWebhook(retailer) {
  const discord = config.discord || {};

  const webhookMap = {
    target: discord.webhookTarget,
    walmart: discord.webhookWalmart,
    bestbuy: discord.webhookBestBuy,
    amazon: discord.webhookAmazon,
    gamestop: discord.webhookGameStop,
    barnesandnoble: discord.webhookBarnesAndNoble,
    pokemoncenter: discord.webhookPokemonCenter,
  };

  return (
    webhookMap[retailer] ||
    discord.webhookUrl ||
    discord.communityWebhookUrl ||
    ''
  );
}

async function postWebhook(url, payload, attempt = 1) {
  if (!url) {
    console.error('[Discord] No webhook URL configured.');
    return false;
  }

  try {
    await axios.post(url, payload, {
      headers: {
        'Content-Type': 'application/json',
      },
      timeout: 15000,
    });

    return true;
  } catch (error) {
    const status = error.response?.status;
    const responseData = error.response?.data;

    console.error(
      `[Discord] Webhook error (attempt ${attempt}/${MAX_RETRIES}):`,
      status || error.message
    );

    if (responseData) {
      console.error(
        '[Discord] Response:',
        JSON.stringify(responseData)
      );
    }

    if (status === 429 && attempt < MAX_RETRIES) {
      const retryAfter =
        Number(error.response?.headers?.['retry-after']) ||
        Number(responseData?.retry_after) ||
        2;

      const delay = Math.max(1, retryAfter) * 1000;

      console.log(`[Discord] Rate limited. Retrying in ${delay}ms.`);

      await new Promise(resolve => setTimeout(resolve, delay));

      return postWebhook(url, payload, attempt + 1);
    }

    if ((!status || status >= 500) && attempt < MAX_RETRIES) {
      const delay = attempt * 2000;

      console.log(`[Discord] Retrying in ${delay}ms.`);

      await new Promise(resolve => setTimeout(resolve, delay));

      return postWebhook(url, payload, attempt + 1);
    }

    return false;
  }
}

async function sendToWebhook(url, products, retailer) {
  if (!url || !products.length) {
    return { sent: 0, failed: 0 };
  }

  let sent = 0;
  let failed = 0;

  for (let i = 0; i < products.length; i += EMBEDS_PER_MSG) {
    const batch = products.slice(i, i + EMBEDS_PER_MSG);

    const embeds = batch.map(product =>
      buildEmbed(product, retailer)
    );

    const success = await postWebhook(url, { embeds });

    if (success) {
      sent += batch.length;
    } else {
      failed += batch.length;
    }
  }

  return { sent, failed };
}

async function sendDiscordNotification(products) {
  if (!Array.isArray(products) || products.length === 0) {
    return { sent: 0, failed: 0 };
  }

  const discord = config.discord || {};

  const retailerGroups = {};
  const communityProducts = [];

  for (const product of products) {
    const retailer = String(
      product.retailer || product.source || 'community'
    ).toLowerCase();

    if (retailer === 'reddit' || product.type === 'community') {
      communityProducts.push(product);
      continue;
    }

    if (!retailerGroups[retailer]) {
      retailerGroups[retailer] = [];
    }

    retailerGroups[retailer].push(product);
  }

  let totalSent = 0;
  let totalFailed = 0;

  // Send retailer alerts to their individual channels.
  for (const [retailer, retailerProducts] of Object.entries(retailerGroups)) {
    const webhook = getRetailerWebhook(retailer);

    if (!webhook) {
      console.warn(`[Discord] No webhook configured for ${retailer}.`);
      totalFailed += retailerProducts.length;
      continue;
    }

    console.log(
      `[Discord] Sending ${retailerProducts.length} product(s) to ${retailer}.`
    );

    const result = await sendToWebhook(
      webhook,
      retailerProducts,
      retailer
    );

    totalSent += result.sent;
    totalFailed += result.failed;

    // Copy retailer alerts to the community channel.
    const communityWebhook = discord.communityWebhookUrl;

    if (communityWebhook && communityWebhook !== webhook) {
      const communityResult = await sendToWebhook(
        communityWebhook,
        retailerProducts,
        'community'
      );

      if (communityResult.failed > 0) {
        console.warn(
          `[Discord] ${communityResult.failed} community copy/copies failed.`
        );
      }
    }
  }

  // Send Reddit/community alerts separately.
  if (communityProducts.length > 0) {
    const communityWebhook =
      discord.communityWebhookUrl ||
      discord.webhookUrl;

    if (communityWebhook) {
      const result = await sendToWebhook(
        communityWebhook,
        communityProducts,
        'reddit'
      );

      totalSent += result.sent;
      totalFailed += result.failed;
    } else {
      console.warn('[Discord] No community webhook configured.');
      totalFailed += communityProducts.length;
    }
  }

  console.log(
    `[Discord] Finished: ${totalSent} sent, ${totalFailed} failed.`
  );

  return {
    sent: totalSent,
    failed: totalFailed,
  };
}

async function sendQueueAlert(event) {
  const discord = config.discord || {};

  const webhook =
    discord.webhookPokemonCenter ||
    discord.webhookUrl ||
    discord.communityWebhookUrl;

  if (!webhook) {
    console.error('[Discord] No webhook configured for queue alert.');
    return false;
  }

  const embed = {
    title: '⚡ Pokémon Center Queue Alert',
    description: safeString(
      event.message || event.description,
      'A Pokémon Center queue event was detected.'
    ).slice(0, 4096),
    color: COLORS.pokemoncenter,
    timestamp: new Date().toISOString(),
    footer: {
      text: 'Pokémon TCG Restock Monitor',
    },
  };

  const success = await postWebhook(webhook, {
    embeds: [embed],
  });

  if (
    success &&
    discord.communityWebhookUrl &&
    discord.communityWebhookUrl !== webhook
  ) {
    await postWebhook(discord.communityWebhookUrl, {
      embeds: [embed],
    });
  }

  return success;
}

module.exports = {
  sendDiscordNotification,
  sendQueueAlert,
  buildEmbed,
  buildMsrpField,
};
