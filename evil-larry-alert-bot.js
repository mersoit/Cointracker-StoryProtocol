// evil-larry-alert-bot.js
import dotenv from 'dotenv';
dotenv.config();

import fetch from 'node-fetch';
import TelegramBot from 'node-telegram-bot-api';

const EVIL_LARRY_TOKEN = '0x693c7AcF65e52C71bAFE555Bc22d69cB7f8a78a2';
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const bot = new TelegramBot(TELEGRAM_TOKEN, { polling: true });


// Whale Sell Tracker
const whaleSellHistory = {}; // { address: [timestamps of recent sells] }
const SELL_WINDOW_MINUTES = 15;
const SELL_ALERT_COUNT = 3;

// Whale Sliding Drop Tracker
const whaleBalanceHistory = {}; // { address: [{t,bal}] }
const BALANCE_HISTORY_MINUTES = 30;
const SLIDING_DROP_THRESHOLD = 0.05; // 5%

// Price thresholds
const GREEN_ZONE = 0.02;
const YELLOW_ZONE = 0.0165;
const RED_ZONE = 0.0145;

let lastAlertLevel = null;
let lastEvenDecimal = null;
let whaleCache = {};

async function fetchLarryPrice() {
  const url = `https://api.dexscreener.com/latest/dex/tokens/${EVIL_LARRY_TOKEN}`;
  try {
    const res = await fetch(url);
    const json = await res.json();
    const pairs = json.pairs || [];
    if (!pairs.length) {
      console.log('⚠️ No trading pairs found for Evil Larry.');
      return 0;
    }
    const price = parseFloat(pairs[0].priceUsd || 0);
    return price;
  } catch (e) {
    console.error('❌ Failed to fetch price:', e.message);
    return 0;
  }
}

function sendAlert(level, price) {
  if (lastAlertLevel === level) return;
  lastAlertLevel = level;
  let message = '';
  switch (level) {
    case 'green':
      message = `🟢 Evil Larry is above $${GREEN_ZONE} — currently $${price.toFixed(4)}`;
      break;
    case 'yellow':
      message = `⚠️ Evil Larry is dropping — currently $${price.toFixed(4)} (< $${YELLOW_ZONE})`;
      break;
    case 'red':
      message = `🔴 PANIC: Evil Larry is crashing — $${price.toFixed(4)} (< $${RED_ZONE})! Consider selling.`;
      break;
  }
  console.log(message);
  bot.sendMessage(TELEGRAM_CHAT_ID, message);
}

function checkEvenDecimal(price) {
  // Only alert on X.0180, X.0200, X.0220, etc
  const thousands = Math.floor(price * 10000);
  if (thousands % 20 === 0 && thousands !== lastEvenDecimal) {
    lastEvenDecimal = thousands;
    const message = `📈 Evil Larry hit even decimal checkpoint: $${price.toFixed(4)}`;
    console.log(message);
    bot.sendMessage(TELEGRAM_CHAT_ID, message);
  }
}

const TOP_WHALES = [
  '0x81336266Ba5F26B8AFf7d2b2A2305F52A39292b2',
  '0xf875e6E49819cE7c208B5D40A65Aab64D43f8B96',
  '0xAa90987549316e703165C89e43f8F6e9C9811f0F',
  '0xD14b0b87702c80D8F2E68181A71a0f85Ef279369',
  '0x96c077454367D997691A583a04cD2771D61eB3b9',
  '0x353A7985c4beDD8f5Fd780ddcAfD2f9aDD3beBD5',
  '0x939F901724669AD6afBBD5193DE1dE9F06A6722C',
  '0xe94E5033a03E25171a6d648375b4C1Fc98d89269',
  '0x5D2A7D7E98074d2Bf05283f8172d1A17578ed81A',
  '0x12Fc9a8c8B768513886bD038eC7857018e2700c1'
];

async function getEvilLarryBalanceStoryScan(address) {
  let pageUrl = `https://www.storyscan.io/api/v2/addresses/${address}/tokens?type=ERC-20`;
  let evilLarryBalance = null;
  let decimals = 18;
  let pageCount = 0;

  while (pageUrl && pageCount < 20) { // fail-safe
    pageCount++;
    const res = await fetch(pageUrl);
    const json = await res.json();

    if (!json.items || !Array.isArray(json.items)) break;
    for (const item of json.items) {
      const token = item.token || {};
      if (token.address && token.address.toLowerCase() === EVIL_LARRY_TOKEN.toLowerCase()) {
        decimals = Number(token.decimals) || 18;
        evilLarryBalance = item.value;
        break;
      }
    }
    if (evilLarryBalance) break;
    if (json.next_page_params) {
      const urlParams = new URLSearchParams(json.next_page_params);
      pageUrl = `https://www.storyscan.io/api/v2/addresses/${address}/tokens?${urlParams.toString()}&type=ERC-20`;
    } else {
      pageUrl = null;
    }
  }
  if (evilLarryBalance) {
    return parseFloat(evilLarryBalance) / 10 ** decimals;
  }
  return 0;
}

function now() { return Math.floor(Date.now() / 1000); } // seconds

function recordWhaleHistory(address, balance) {
  if (!whaleBalanceHistory[address]) whaleBalanceHistory[address] = [];
  whaleBalanceHistory[address].push({ t: now(), bal: balance });
  whaleBalanceHistory[address] = whaleBalanceHistory[address].filter(
    entry => now() - entry.t < BALANCE_HISTORY_MINUTES * 60
  );
}

function checkSlidingWindowDrop(address) {
  const history = whaleBalanceHistory[address];
  if (!history || history.length < 2) return;
  const oldest = history[0].bal;
  const latest = history[history.length - 1].bal;
  if (oldest > 0 && (oldest - latest) / oldest > SLIDING_DROP_THRESHOLD) {
    bot.sendMessage(
      TELEGRAM_CHAT_ID,
      `⚡ Whale ${address} dropped >5% Evil Larry in last ${BALANCE_HISTORY_MINUTES} min (from ${oldest.toFixed(2)} to ${latest.toFixed(2)})`
    );
    whaleBalanceHistory[address] = [];
  }
}

async function monitorWhales() {
  let bigSellers = 0;
  let repeatSellers = 0;

  for (const address of TOP_WHALES) {
    const newBalance = await getEvilLarryBalanceStoryScan(address);
    const oldBalance = whaleCache[address] ?? newBalance;
    const diff = oldBalance - newBalance;

    // 1. Track large sells as before
    if (newBalance != null && diff / (oldBalance || 1) > 0.05) bigSellers++;
    whaleCache[address] = newBalance;

    // 2. Track frequency of ANY sell
    if (!whaleSellHistory[address]) whaleSellHistory[address] = [];
    if (diff > 0) {
      whaleSellHistory[address].push(now());
    }
    whaleSellHistory[address] = whaleSellHistory[address].filter(t => now() - t < SELL_WINDOW_MINUTES * 60);

    if (whaleSellHistory[address].length >= SELL_ALERT_COUNT) {
      repeatSellers++;
      bot.sendMessage(TELEGRAM_CHAT_ID,
        `⚡ Whale ${address} sold ${whaleSellHistory[address].length} times in ${SELL_WINDOW_MINUTES} min!`);
      whaleSellHistory[address] = [];
    }

    // 3. Track sliding window balance drops
    recordWhaleHistory(address, newBalance);
    checkSlidingWindowDrop(address);

    await new Promise(res => setTimeout(res, 400)); // avoid API rate limit
  }

  // Group alerts for all whales
  if (bigSellers >= 2) {
    const level = bigSellers >= 4 ? '🔴 RED' : '⚠️ YELLOW';
    bot.sendMessage(TELEGRAM_CHAT_ID, `${level} ALERT: ${bigSellers} whales made large sells.`);
  }

  if (repeatSellers) {
    bot.sendMessage(TELEGRAM_CHAT_ID,
      `⚡ ${repeatSellers} whales made ${SELL_ALERT_COUNT} or more small sells in the last ${SELL_WINDOW_MINUTES} min!`);
  }
}

async function checkPrice() {
  const price = await fetchLarryPrice();
  if (!price) return;

  if (price >= GREEN_ZONE) {
    sendAlert('green', price);
  } else if (price >= YELLOW_ZONE) {
    sendAlert('yellow', price);
  } else if (price <= RED_ZONE) {
    sendAlert('red', price);
  }

  checkEvenDecimal(price);
  monitorWhales();
}
// /help command
bot.onText(/\/help/, (msg) => {
  bot.sendMessage(msg.chat.id, 
    `👋 Welcome to Evil Larry Alert Bot!\n\n` +
    `What I can do:\n` +
    `• 🔔 Send price and whale alerts automatically\n` +
    `• 🐋 Monitor top whale sell/buy activity\n\n` +
    `Commands you can try:\n` +
    `- /larry – Get the current Evil Larry price and top whale balances\n` +
    `- /help – Show this help menu\n`
  );
});

// /start command
const startMessage = `
Welcome to the Evil Larry Alert Bot!

This bot automatically tracks the price and whale activity of the Evil Larry token ($EVILLARRY) and sends real-time alerts to this chat. Here’s what it can do:

---

🔔 Price Alerts:
• Notifies when Evil Larry’s price enters key zones:
  - Green Zone: Above $0.02
  - Yellow Zone: Drops below $0.0165
  - Red Zone: Crashes below $0.0145
• Alerts when the price crosses even 3rd-decimal values (like $0.0180, $0.0200, etc.) as “checkpoints”.

---

🐋 Whale Monitoring:
• Tracks the top 10 largest holders (“whales”).
• Alerts if 2 or more whales sell more than 5% of their balance in a single check (Yellow/Red whale alert).
• Detects and alerts if any whale makes 3 or more sell actions within 15 minutes, even if each sell is small (anti-whale-dumping detection).
• Sends a summary when multiple whales are rapidly selling small amounts.

---

Bot Commands:
/start — Shows this help message.
/larry — Displays the current price and a list of top 10 whale addresses and their Evil Larry balances.

---

The bot checks prices and whales every 10 seconds. All alerts appear here instantly.

If you want to see the latest price or whales, just type /larry.
`;
bot.onText(/\/start/, (msg) => {
  bot.sendMessage(msg.chat.id,startMessage);
});


// /larry command
bot.onText(/\/larry/, async (msg) => {
  const price = await fetchLarryPrice();
  let text = `Evil Larry current price: $${price.toFixed(4)}\n\nTop 5 whales:`;

  // Show last cached balances for first 5 whales (fast)
  for (let i = 0; i < 5; i++) {
    const addr = TOP_WHALES[i];
    const bal = whaleCache[addr] ?? '(unknown)';
    text += `\n${addr.substring(0, 8)}...: ${bal !== '(unknown)' ? bal.toLocaleString(undefined, {maximumFractionDigits: 6}) : bal}`;
  }

  bot.sendMessage(msg.chat.id, text);
});

// 🔁 Check every 10 seconds
setInterval(checkPrice, 10000);
checkPrice();

